'use strict';

// Narrow adapter boundary for already-tendered synthetic local sales.
// This worker performs no charge/refund/document issuance and owns no credentials.
// The caller MUST provide an authenticated, scope-bound transport backed by an
// idempotent receiver. No real Medusa import route is presumed to exist.
const {canonicalDigest:digestOf,canonicalJSON}=require('./engine.cjs');
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const error = (label) => Object.assign(Error(label), {code:label});

// Fail closed before dispatch if the persistent local envelope is malformed.
// These checks do not authorize the event; receiver-side credentials + validation
// must independently verify its scope, immutable amounts, references and effects.
function validEnvelope(value) {
  try {
    return !!value && value.schemaVersion === 1 && value.type === 'sale' &&
      ['eventId','localSaleId','installationEpoch','tenantId','deviceId','branchId'].every(key=>identifier(value[key])) &&
      integer(value.sequence) && value.sequence > 0 && integer(value.occurredAt) &&
      value.payload && value.payload.localSaleId === value.localSaleId &&
      digest(value.digest) && value.digest === digestOf(value.payload);
  } catch { return false; }
}

function classify(err) {
  if ([401,403].includes(err?.status) || [401,403].includes(err?.statusCode) ||
      ['AUTH_REQUIRED','AUTH_FORBIDDEN','AUTHORIZATION_FAILED'].includes(err?.code)) return 'AUTH_REQUIRED';
  if (err?.code === 'CURSOR_EXPIRED') return 'CURSOR_EXPIRED';
  if (err?.code === 'SYNC_TIMEOUT') return 'SYNC_TIMEOUT';
  if (err?.code === 'SYNC_OFFLINE') return 'SYNC_OFFLINE';
  return 'SYNC_UNAVAILABLE'; // do not retain provider body, stack, credentials or URLs
}

function validAck(event, response) {
  return !!response && response.eventId === event.eventId &&
    response.digest === event.digest && response.localSaleId === event.localSaleId;
}

function timedCall(invoke, timeoutMs, register) {
  const controller = new AbortController();
  register(controller);
  let timer;
  let abortListener;
  const timeout = new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      reject(error('SYNC_TIMEOUT'));
      controller.abort();
    },timeoutMs);
  });
  const interruption = new Promise((_,reject)=>{
    abortListener=()=>reject(error('SYNC_OFFLINE'));
    controller.signal.addEventListener('abort',abortListener,{once:true});
  });
  // A receiver can commit even after abort: every reattempt MUST use the original event.
  const operation = Promise.resolve().then(()=>invoke({signal:controller.signal}));
  return Promise.race([operation,timeout,interruption]).finally(()=>{
    clearTimeout(timer);
    controller.signal.removeEventListener('abort',abortListener);
    register(null);
  });
}

function createSyncWorker({
  engine, transport, now = Date.now, random = Math.random,
  pollMs = 15000, timeoutMs = 10000, batchLimit = 25,
  backoffMs = 1000, maxBackoffMs = 60000,
} = {}) {
  if (!engine || !transport || typeof engine.pendingEvents !== 'function' ||
      typeof engine.acknowledge !== 'function' || typeof engine.quarantine !== 'function' ||
      typeof transport.upload !== 'function' ||
      typeof now !== 'function' || typeof random !== 'function' ||
      ![pollMs,timeoutMs,batchLimit,backoffMs,maxBackoffMs].every(n=>Number.isSafeInteger(n)&&n>0) ||
      batchLimit>100 || maxBackoffMs>60000 || backoffMs>maxBackoffMs) throw Error('INVALID_SYNC_CONFIGURATION');
  const canPull = typeof transport.pull === 'function';
  if (canPull && (typeof engine.syncCursor !== 'function' || typeof engine.applySnapshot !== 'function'))
    throw Error('SNAPSHOT_ENGINE_REQUIRED');

  let running = false, online = true, authorizationPaused = false, phase = 'idle';
  let timer = null, active = null, controller = null, epoch = 0, wakeRequested = false;
  let lastSuccessfulSyncAt = null, lastError = null, pendingCount = 0, oldestPendingAt = null;
  let pendingCountIsLowerBound = false, quarantinedThisRun=0;
  let retryAt = 0, failures = 0, pollAt=0;

  const status = ()=>({
    running, online, authorizationPaused, phase,
    lastSuccessfulSyncAt, lastError, pendingCount, oldestPendingAt,
    pendingCountIsLowerBound, retryAt:retryAt||null, quarantinedThisRun,
  });

  function schedule(delay) {
    if (!running || !online || authorizationPaused) return;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      timer=null;
      void runOnce();
    },Math.max(0,delay));
    timer.unref?.();
  }

  function wake() {
    // Commit during an in-flight poll must not lose the notification.
    if (active) wakeRequested=true;
    else if (running && online && !authorizationPaused) schedule(Math.max(0,retryAt-now()));
  }

  function setOnline(value) {
    if (typeof value!=='boolean') throw Error('INVALID_CONNECTIVITY_STATE');
    if (value===online) return status();
    online=value;
    epoch++;
    if (!value) {
      clearTimeout(timer);timer=null;
      controller?.abort();
      phase='offline';
    } else {
      failures=0;retryAt=0;pollAt=0;
      phase=authorizationPaused?'authorization_paused':'idle';
      wake();
    }
    return status();
  }

  function resumeAuthorization() {
    // Caller explicitly installs renewed credentials in its own transport first.
    // Network reconnect alone never clears an auth/revocation pause.
    authorizationPaused=false; failures=0;retryAt=0;pollAt=0;
    phase=online?'idle':'offline';lastError=null;
    wake();return status();
  }

  async function call(fn, operationEpoch) {
    if (!online || epoch!==operationEpoch) throw error('SYNC_OFFLINE');
    return timedCall(fn,timeoutMs,c=>{controller=c;});
  }

  function succeeded() {
    failures=0;retryAt=0;lastError=null;lastSuccessfulSyncAt=now();
  }

  function failed(err, operationEpoch) {
    if (!online || epoch!==operationEpoch) {phase=online?'idle':'offline';return;}
    const kind=classify(err);
    lastError=kind;
    if (kind==='AUTH_REQUIRED') {
      authorizationPaused=true;retryAt=0;phase='authorization_paused';return;
    }
    failures=Math.min(failures+1,20);
    const ceiling=Math.min(maxBackoffMs,backoffMs*(2**(failures-1)));
    const sample=Number(random());
    // 50–100% jitter, bounded at 60 seconds, no retry storm or silent retry of money movement.
    const jitter=Number.isFinite(sample)?Math.max(0,Math.min(1,sample)):0.5;
    retryAt=now()+Math.max(1,Math.floor(ceiling*(0.5+0.5*jitter)));
    phase='waiting_retry';
  }

  function notePending(events) {
    if (!Array.isArray(events) || events.length>batchLimit) throw error('LOCAL_QUEUE_INVALID');
    pendingCount=events.length;
    pendingCountIsLowerBound=events.length===batchLimit;
    oldestPendingAt=events.reduce((old,ev)=>integer(ev?.occurredAt)?(old===null?ev.occurredAt:Math.min(old,ev.occurredAt)):old,null);
  }

  async function pull(operationEpoch) {
    phase='refreshing';
    const cursor=await engine.syncCursor();
    if (cursor!==null && (typeof cursor!=='string'||!cursor.length||cursor.length>512))
      throw error('LOCAL_CURSOR_INVALID');
    let response;
    try {
      response=await call(options=>transport.pull(cursor,{...options,full:cursor===null}),operationEpoch);
    } catch(err) {
      if (classify(err)!=='CURSOR_EXPIRED' || cursor===null) throw err;
      response={status:'cursor_expired'};
    }
    let requiredFull=cursor===null;
    if (response?.status==='cursor_expired' && cursor!==null) {
      // Request an authenticated full snapshot; don't delete the local cursor or
      // open/pending sales. The engine applies snapshot + new cursor atomically.
      requiredFull=true;
      response=await call(options=>transport.pull(null,{...options,full:true}),operationEpoch);
    }
    if (response?.status==='unchanged') {
      if (requiredFull) throw error('SNAPSHOT_REQUIRED');
    } else if (response?.status==='snapshot' && response.snapshot && typeof response.snapshot==='object') {
      if (!online || epoch!==operationEpoch) throw error('SYNC_OFFLINE');
      // Includes the prior local cursor even after remote expiry. Engine rejects
      // stale scope, invalid freshness and unsafe inventory coverage.
      await engine.applySnapshot(response.snapshot,cursor);
    } else {
      if (response?.status==='unauthorized') throw error('AUTH_REQUIRED');
      throw error('SNAPSHOT_RESPONSE_INVALID');
    }
    pollAt=now()+pollMs;succeeded();
  }

  async function synchronize(operationEpoch) {
    const events=await engine.pendingEvents(batchLimit);
    notePending(events);
    quarantinedThisRun=0;
    // Engine persists unique IDs and ascending sequence; do not allow an
    // invalid/mutated queue to dispatch, nor retry payment as a new event.
    let previous=0;
    for (const event of events) {
      if (!online||epoch!==operationEpoch) break;
      if (!validEnvelope(event) || event.sequence<=previous) throw error('LOCAL_ENVELOPE_INVALID');
      previous=event.sequence;
      phase='uploading';
      const reply=await call(options=>transport.upload(event,options),operationEpoch);
      if (!online||epoch!==operationEpoch) break;
      if (reply?.status==='unauthorized') throw error('AUTH_REQUIRED');
      if (!validAck(event,reply)) {
        // Not proof of receipt: keep the original pending identity; retry only
        // this identical envelope later. Never accept a different sale's ack.
        throw error('ACK_CORRELATION_INVALID');
      }
      if (reply.status==='synced') {
        // The engine verifies one order, expected tender, document and movement
        // identities/quantities before removing from the pending queue.
        await engine.acknowledge(event.eventId,event.digest,reply);
      } else if (reply.status==='review' && code(reply.reasonCode??reply.reason)) {
        await engine.quarantine(event.eventId,event.digest,reply.reasonCode??reply.reason);
        quarantinedThisRun++;
      } else if (reply.status==='pending') {
        // Receiver progress is not completion. Preserve the identical event and
        // resume it later; no automatic charge/fulfillment from this worker.
        throw error('SYNC_PENDING');
      } else throw error('SYNC_RESPONSE_INVALID');
      succeeded();
    }
    notePending(await engine.pendingEvents(batchLimit));
    // Upload/reconcile before pulling. The remote stock baseline might already
    // cover a sale whose ACK was lost before reaching this device. If a pull
    // applies that coverage while its original event is still pending locally,
    // the engine correctly rejects it and a pull-first worker can deadlock.
    // Finish bounded batches first; never discard the cursor or relax coverage.
    if (canPull && online && epoch===operationEpoch && pendingCount===0 && now()>=pollAt)
      await pull(operationEpoch);
    phase=online?'idle':'offline';
    return status();
  }

  function runOnce() {
    if (active) return active;
    if (!online || authorizationPaused || retryAt>now()) return Promise.resolve(status());
    const opEpoch=epoch;
    wakeRequested=false;
    active=Promise.resolve().then(()=>synchronize(opEpoch)).catch(err=>{
      failed(err,opEpoch);
      return status();
    }).finally(()=>{
      active=null;controller=null;
      if (running && online && !authorizationPaused) {
        const delay=retryAt>now()?retryAt-now():(wakeRequested||pendingCount>0?0:Math.max(1,canPull?pollAt-now():pollMs));
        schedule(delay);
      }
    });
    return active;
  }

  function start() {
    if (!running) {running=true;pollAt=0;wake();}
    return status();
  }
  async function stop() {
    running=false;epoch++;
    clearTimeout(timer);timer=null;
    controller?.abort();
    await active;
    phase='stopped';return status();
  }
  return {start,stop,wake,setOnline,resumeAuthorization,runOnce,status};
}

module.exports={createSyncWorker,digestOf,canonicalJSON,validEnvelope};
