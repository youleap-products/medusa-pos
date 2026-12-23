'use strict';

// Synthetic offline cashier engine. No provider calls or real fiscal issuance.
// The injected database MUST be opened by the main process; the packaged demo
// uses the encrypted adapter. Tests may use a disposable SQLite fixture.
const {createHash, randomUUID}=require('node:crypto');

function err(code){throw new Error(code);}
const safe=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(v);
const barcode=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,80}$/.test(v);
const label=v=>typeof v==='string'&&v.length>=1&&v.length<=120&&!/[\x00-\x1f\x7f]/.test(v);
const exact=(v,required,optional=[])=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
  required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
function canonicalJSON(value){
  if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
  if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonicalJSON).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalJSON(value[k])).join(',')+'}';
  throw Error('INVALID_JSON');
}
function canonicalDigest(value){return createHash('sha256').update(canonicalJSON(value)).digest('hex');}
const identities=['tenantId','deviceId','branchId','installationEpoch'];
function normalSnapshot(v){
  if(!exact(v,[...identities,'version','cursor','validUntil','policy','variants','grant'],['baseCursor','coveredMovementIds'])||
    !identities.every(k=>id(v[k]))||!id(v.version)||!id(v.cursor)||!safe(v.validUntil,1)||
    !exact(v.policy,['cashEnabled','documentMode','validUntil'])||typeof v.policy.cashEnabled!=='boolean'||
    v.policy.documentMode!=='synthetic'||!safe(v.policy.validUntil,1)||
    !exact(v.grant,['operatorId','role','grantId','validUntil'])||!id(v.grant.operatorId)||
    v.grant.role!=='cashier'||!id(v.grant.grantId)||!safe(v.grant.validUntil,1)||
    !Array.isArray(v.variants)||v.variants.length>100000||
    (Object.hasOwn(v,'baseCursor')&&v.baseCursor!==null&&!id(v.baseCursor)))err('INVALID_SNAPSHOT');
  const seen=new Set();
  const variants=v.variants.map(x=>{
    if(!exact(x,['id','barcode','name','unitAgorot','quota'])||!id(x.id)||seen.has(x.id)||
      !barcode(x.barcode)||!label(x.name)||!safe(x.unitAgorot,1)||!safe(x.quota))err('INVALID_VARIANT');
    seen.add(x.id);
    return {id:x.id,barcode:x.barcode,name:x.name,unitAgorot:x.unitAgorot,quota:x.quota};
  });
  const coveredMovementIds=v.coveredMovementIds??[];
  if(!Array.isArray(coveredMovementIds)||coveredMovementIds.length>100000||
    !coveredMovementIds.every(id)||new Set(coveredMovementIds).size!==coveredMovementIds.length)err('INVALID_COVERAGE');
  return {identity:Object.fromEntries(identities.map(k=>[k,v[k]])),version:v.version,cursor:v.cursor,
    validUntil:v.validUntil,policy:v.policy,grant:v.grant,variants,coveredMovementIds};
}

const schema=`
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS offline_meta(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  identity TEXT NOT NULL,snapshot_version TEXT NOT NULL,cursor TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL,valid_until INTEGER NOT NULL,policy TEXT NOT NULL,
  grant TEXT NOT NULL,last_seen_at INTEGER NOT NULL,last_sync_at INTEGER,
  next_sequence INTEGER NOT NULL CHECK(next_sequence>0),
  failed_unlocks INTEGER NOT NULL DEFAULT 0,blocked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS offline_variant(
  id TEXT PRIMARY KEY,barcode TEXT NOT NULL,name TEXT NOT NULL,
  unit_agorot INTEGER NOT NULL CHECK(unit_agorot>0),quota INTEGER NOT NULL CHECK(quota>=0)
);
CREATE INDEX IF NOT EXISTS offline_barcode ON offline_variant(barcode);
CREATE TABLE IF NOT EXISTS offline_shift(
  id TEXT PRIMARY KEY,operator_id TEXT NOT NULL,opened_at INTEGER NOT NULL,
  opening_agorot INTEGER NOT NULL CHECK(opening_agorot>=0),closed_at INTEGER,
  counted_agorot INTEGER,variance_agorot INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS offline_one_shift ON offline_shift((1)) WHERE closed_at IS NULL;
CREATE TABLE IF NOT EXISTS offline_cart(
  id TEXT PRIMARY KEY,shift_id TEXT NOT NULL REFERENCES offline_shift(id),operator_id TEXT NOT NULL,
  version INTEGER NOT NULL,snapshot_version TEXT NOT NULL,price_valid_until INTEGER NOT NULL,
  sold INTEGER NOT NULL DEFAULT 0 CHECK(sold IN(0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS offline_one_cart ON offline_cart((1)) WHERE sold=0;
CREATE TABLE IF NOT EXISTS offline_line(
  cart_id TEXT NOT NULL REFERENCES offline_cart(id),variant_id TEXT NOT NULL,
  name TEXT NOT NULL,barcode TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_agorot INTEGER NOT NULL CHECK(unit_agorot>0),
  PRIMARY KEY(cart_id,variant_id)
);
CREATE TABLE IF NOT EXISTS offline_cash_attempt(
  id TEXT PRIMARY KEY,cart_id TEXT UNIQUE NOT NULL REFERENCES offline_cart(id),
  cart_version INTEGER NOT NULL,received_agorot INTEGER NOT NULL,total_agorot INTEGER NOT NULL,
  prepared_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN('prepared','settled'))
);
CREATE UNIQUE INDEX IF NOT EXISTS offline_one_prepared_cash ON offline_cash_attempt((1)) WHERE state='prepared';
CREATE TABLE IF NOT EXISTS offline_sale(
  id TEXT PRIMARY KEY,cart_id TEXT UNIQUE NOT NULL REFERENCES offline_cart(id),
  shift_id TEXT NOT NULL REFERENCES offline_shift(id),operator_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,total_agorot INTEGER NOT NULL,receipt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS offline_shift_entry(
  sale_id TEXT PRIMARY KEY REFERENCES offline_sale(id),shift_id TEXT NOT NULL REFERENCES offline_shift(id),
  cash_agorot INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS offline_tender(
  id TEXT PRIMARY KEY,sale_id TEXT UNIQUE NOT NULL REFERENCES offline_sale(id),payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS offline_document(
  id TEXT PRIMARY KEY,sale_id TEXT UNIQUE NOT NULL REFERENCES offline_sale(id),payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS offline_stock_movement(
  id TEXT PRIMARY KEY,sale_id TEXT NOT NULL REFERENCES offline_sale(id),variant_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity>0),covered INTEGER NOT NULL DEFAULT 0 CHECK(covered IN(0,1)),
  UNIQUE(sale_id,variant_id)
);
CREATE INDEX IF NOT EXISTS offline_stock_variant ON offline_stock_movement(variant_id,covered);
CREATE TABLE IF NOT EXISTS offline_outbox(
  event_id TEXT PRIMARY KEY,sale_id TEXT UNIQUE NOT NULL REFERENCES offline_sale(id),
  sequence INTEGER UNIQUE NOT NULL,digest TEXT NOT NULL,envelope TEXT NOT NULL,occurred_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN('pending','review','synced')),result TEXT
);
CREATE INDEX IF NOT EXISTS offline_pending ON offline_outbox(status,sequence);
-- One remote order per local sale in this single-tenant installation.
CREATE UNIQUE INDEX IF NOT EXISTS offline_remote_order_unique
  ON offline_outbox(json_extract(result,'$.orderId')) WHERE status='synced';
CREATE TABLE IF NOT EXISTS offline_audit(
  id TEXT PRIMARY KEY,kind TEXT NOT NULL,occurred_at INTEGER NOT NULL,operator_id TEXT NOT NULL,
  ref TEXT NOT NULL
);
`;

function createEngine(db,{now=Date.now,randomId=randomUUID}={}){
  let tail=Promise.resolve(),closed=false,initialized=false,unlocked=null;
  function serial(fn){
    if(closed)return Promise.reject(Error('ENGINE_CLOSED'));
    const result=tail.then(fn);
    tail=result.catch(()=>{});
    return result;
  }
  async function tx(fn){
    await db.exec('BEGIN IMMEDIATE');
    try{
      const v=await fn();
      await db.exec('COMMIT');
      return v;
    }catch(e){
      try{await db.exec('ROLLBACK');}catch{ /* preserve original, adapter fails closed */ }
      throw e;
    }
  }
  function at(){const t=now();if(!safe(t,1))err('CLOCK_INVALID');return t;}
  function newId(){const v=randomId();if(!id(v)||v.length>80)err('INVALID_GENERATED_ID');return v;}
  async function meta(){return db.get('SELECT * FROM offline_meta WHERE singleton=1');}
  function grant(m){return JSON.parse(m.grant);}
  function blocked(m,t){
    if(!m)return 'NOT_PROVISIONED';
    if(t<m.last_seen_at)return 'CLOCK_ROLLBACK';
    const g=grant(m);
    if(!unlocked||unlocked.grantId!==g.grantId||unlocked.operatorId!==g.operatorId)return 'LOCKED';
    if(t>=g.validUntil)return 'GRANT_EXPIRED';
    return null;
  }
  function policyBlocked(m,t){
    const p=JSON.parse(m.policy);
    if(t>=p.validUntil)return 'POLICY_EXPIRED';
    if(!p.cashEnabled||p.documentMode!=='synthetic')return 'CASH_DISABLED';
    return null;
  }
  async function touch(t){await db.run('UPDATE offline_meta SET last_seen_at=MAX(last_seen_at,?) WHERE singleton=1',[t]);}
  async function authorize({selling=false}={}){
    const m=await meta(),t=at(),why=blocked(m,t);
    if(why)err(why);
    if(selling){
      const whyPolicy=policyBlocked(m,t);
      if(whyPolicy)err(whyPolicy);
      if(t>=m.valid_until)err('PRICE_EXPIRED');
    }
    await touch(t);
    return {m,t,g:grant(m)};
  }
  const openShiftRow=()=>db.get('SELECT * FROM offline_shift WHERE closed_at IS NULL');
  const openCartRow=()=>db.get('SELECT * FROM offline_cart WHERE sold=0');
  const pendingCashRow=()=>db.get("SELECT * FROM offline_cash_attempt WHERE state='prepared'");
  async function rejectPrepared(){if(await pendingCashRow())err('CASH_RECONCILIATION_REQUIRED');}
  function validTenderInput(input){
    if(!exact(input,['cartId','cartVersion','cashAgorot'])||!id(input.cartId)||!safe(input.cartVersion,1)||!safe(input.cashAgorot))
      err('INVALID_TENDER');
  }
  const matchesAttempt=(attempt,input)=>attempt.cart_id===input.cartId&&attempt.cart_version===input.cartVersion&&
    attempt.received_agorot===input.cashAgorot;
  async function activeCart(g){
    const shift=await openShiftRow(),cart=await openCartRow();
    if(!shift||!cart||shift.id!==cart.shift_id)err('NO_OPEN_SHIFT');
    if(shift.operator_id!==g.operatorId||cart.operator_id!==g.operatorId)err('OPERATOR_CONFLICT');
    return {shift,cart};
  }
  async function createCart(shift,g,m){
    const id=newId();
    await db.run('INSERT INTO offline_cart(id,shift_id,operator_id,version,snapshot_version,price_valid_until) VALUES(?,?,?,?,?,?)',
      [id,shift.id,g.operatorId,1,m.snapshot_version,m.valid_until]);
    return id;
  }
  async function audit(kind,t,operatorId,ref){
    await db.run('INSERT INTO offline_audit VALUES(?,?,?,?,?)',[newId(),kind,t,operatorId,ref]);
  }
  async function lineState(cart){
    const rows=await db.all('SELECT * FROM offline_line WHERE cart_id=? ORDER BY variant_id',[cart.id]);
    let totalAgorot=0;
    const lines=rows.map(r=>{
      const lineAgorot=r.quantity*r.unit_agorot;
      totalAgorot+=lineAgorot;
      if(!safe(lineAgorot,1)||!safe(totalAgorot,1))err('AMOUNT_OVERFLOW');
      return {variantId:r.variant_id,name:r.name,barcode:r.barcode,quantity:r.quantity,
        unitAgorot:r.unit_agorot,lineAgorot};
    });
    return {id:cart.id,version:cart.version,lines,totalAgorot};
  }
  async function available(variant){
    const row=await db.get('SELECT COALESCE(SUM(quantity),0) AS qty FROM offline_stock_movement WHERE variant_id=? AND covered=0',[variant.id]);
    if(!safe(row.qty))err('STOCK_OVERFLOW');
    return Math.max(0,variant.quota-row.qty);
  }
  async function shiftState(shift){
    if(!shift)return null;
    const cash=await db.get('SELECT COALESCE(SUM(cash_agorot),0) AS amount FROM offline_shift_entry WHERE shift_id=?',[shift.id]);
    const pending=await db.get(`SELECT COUNT(*) AS count FROM offline_outbox o JOIN offline_sale s ON s.id=o.sale_id
      WHERE s.shift_id=? AND o.status!='synced'`,[shift.id]);
    const expected=shift.opening_agorot+cash.amount;
    if(!safe(cash.amount)||!safe(expected))err('AMOUNT_OVERFLOW');
    return {id:shift.id,openingAgorot:shift.opening_agorot,cashSalesAgorot:cash.amount,expectedCashAgorot:expected,
      closedAt:shift.closed_at??null,countedAgorot:shift.counted_agorot??null,varianceAgorot:shift.variance_agorot??null,
      pendingCount:pending.count};
  }
  async function view(){
    const m=await meta(),t=at();
    if(!m)return {provisioned:false,unlocked:false,identity:null,snapshotVersion:null,cursor:null,validUntil:null,shift:null,
      cart:null,catalog:[],pendingCash:null,pendingCount:0,reviewCount:0,oldestPendingAt:null,lastSyncAt:null,latestReceipt:null,blockedReason:'NOT_PROVISIONED'};
    const why=blocked(m,t);
    if(t>=m.last_seen_at)await touch(t);
    const pend=await db.get("SELECT COUNT(*) AS count,MIN(occurred_at) AS oldest FROM offline_outbox WHERE status!='synced'");
    const review=await db.get("SELECT COUNT(*) AS count FROM offline_outbox WHERE status='review'");
    const base={provisioned:true,unlocked:!why,identity:JSON.parse(m.identity),snapshotVersion:m.snapshot_version,cursor:m.cursor,
      validUntil:m.valid_until,pendingCount:pend.count,reviewCount:review.count,oldestPendingAt:pend.oldest??null,
      lastSyncAt:m.last_sync_at??null,shift:null,cart:null,catalog:[],pendingCash:null,latestReceipt:null,blockedReason:why};
    if(why)return base;
    const g=grant(m);
    const shift=await db.get('SELECT * FROM offline_shift WHERE operator_id=? ORDER BY rowid DESC LIMIT 1',[g.operatorId]);
    const cart=await openCartRow();
    const receipt=await db.get('SELECT receipt FROM offline_sale WHERE operator_id=? ORDER BY rowid DESC LIMIT 1',[g.operatorId]);
    const catalogs=await db.all(`SELECT v.id,v.barcode,v.name,v.unit_agorot,MAX(0,v.quota-COALESCE(m.qty,0)) AS available
      FROM offline_variant v LEFT JOIN (SELECT variant_id,SUM(quantity) AS qty FROM offline_stock_movement WHERE covered=0 GROUP BY variant_id) m ON m.variant_id=v.id
      ORDER BY v.id LIMIT 200`);
    const current=cart&&cart.operator_id===g.operatorId?await lineState(cart):null;
    const attempt=await pendingCashRow();
    const pendingCash=attempt&&current?.id===attempt.cart_id?{id:attempt.id,cartId:attempt.cart_id,
      cartVersion:attempt.cart_version,cashAgorot:attempt.received_agorot,preparedAt:attempt.prepared_at}:null;
    const stop=(attempt?'CASH_RECONCILIATION_REQUIRED':null)||policyBlocked(m,t)||(t>=m.valid_until?'PRICE_EXPIRED':null)||
      (cart&&current?.lines.length&&t>=cart.price_valid_until?'CART_PRICE_EXPIRED':null)||
      (cart&&cart.operator_id!==g.operatorId?'OPERATOR_CONFLICT':null);
    return {...base,shift:await shiftState(shift),cart:current,pendingCash,catalog:catalogs.map(v=>({id:v.id,barcode:v.barcode,
      name:v.name,unitAgorot:v.unit_agorot,quota:v.available})),latestReceipt:receipt?JSON.parse(receipt.receipt):null,
      blockedReason:stop||null};
  }
  async function putVariants(variants){
    await db.run('DELETE FROM offline_variant');
    for(const v of variants)await db.run('INSERT INTO offline_variant VALUES(?,?,?,?,?)',[v.id,v.barcode,v.name,v.unitAgorot,v.quota]);
  }
  async function install(snapshot,isInitial){
    const v=normalSnapshot(snapshot),t=at(),m=await meta(),digest=canonicalDigest(v);
    if(t>=v.validUntil||t>=v.policy.validUntil||t>=v.grant.validUntil)err('SNAPSHOT_EXPIRED');
    if(isInitial){
      if(m)err('ALREADY_PROVISIONED');
      if(v.coveredMovementIds.length)err('INVALID_COVERAGE');
      await db.run(`INSERT INTO offline_meta(singleton,identity,snapshot_version,cursor,snapshot_digest,valid_until,policy,grant,last_seen_at,next_sequence)
        VALUES(1,?,?,?,?,?,?,?,?,1)`,[canonicalJSON(v.identity),v.version,v.cursor,digest,v.validUntil,canonicalJSON(v.policy),canonicalJSON(v.grant),t]);
    }else{
      if(!m)err('NOT_PROVISIONED');
      if(m.identity!==canonicalJSON(v.identity))err('IDENTITY_MISMATCH');
      if(t<m.last_seen_at)err('CLOCK_ROLLBACK');
      if(m.cursor===v.cursor){
        if(m.snapshot_digest!==digest)err('CURSOR_CONFLICT');
        return view();
      }
      if(snapshot.baseCursor!==m.cursor)err('STALE_SNAPSHOT');
      // Refresh cannot strand an existing shift, basket or uncertain cash
      // handover by replacing its operator. Same-operator grant renewal is safe.
      if(v.grant.operatorId!==grant(m).operatorId&&
        ((await openShiftRow())||(await openCartRow())||(await pendingCashRow())))err('OPERATOR_CONFLICT');
      if(v.version===m.snapshot_version) {
        // A stock baseline may change under the same price version, but price,
        // barcode and promotion semantics must stay immutable for that version.
        const old=await db.all('SELECT id,barcode,name,unit_agorot FROM offline_variant ORDER BY id');
        const next=v.variants.map(x=>({id:x.id,barcode:x.barcode,name:x.name,unit_agorot:x.unitAgorot})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
        if(canonicalJSON(old)!==canonicalJSON(next))err('PRICE_VERSION_CONFLICT');
      }
      for(const movementId of v.coveredMovementIds){
        const movement=await db.get(`SELECT m.covered,o.status FROM offline_stock_movement m
          JOIN offline_outbox o ON o.sale_id=m.sale_id WHERE m.id=?`,[movementId]);
        if(!movement||movement.status!=='synced')err('UNCONFIRMED_COVERAGE');
        await db.run('UPDATE offline_stock_movement SET covered=1 WHERE id=?',[movementId]);
      }
      await db.run(`UPDATE offline_meta SET snapshot_version=?,cursor=?,snapshot_digest=?,valid_until=?,policy=?,grant=?,
        last_seen_at=?,last_sync_at=? WHERE singleton=1`,[v.version,v.cursor,digest,v.validUntil,canonicalJSON(v.policy),
        canonicalJSON(v.grant),t,t]);
    }
    await putVariants(v.variants);
    return view();
  }
  function serialTx(fn){
    return serial(async()=>{
      if(!initialized)err('ENGINE_NOT_INITIALIZED');
      // Record observed time before the business transaction. A rejected
      // expired operation must not allow a subsequent clock rollback to
      // resurrect the expired grant or price. This is an independent safe
      // metadata update; no tender, inventory or sale is written here.
      const t=at();
      await db.run('UPDATE offline_meta SET last_seen_at=? WHERE singleton=1 AND last_seen_at<?',[t,t]);
      return tx(fn);
    });
  }
  async function reconcile(eventId,digest,result){
    const row=await db.get('SELECT * FROM offline_outbox WHERE event_id=?',[eventId]);
    if(!row||row.digest!==digest)err('ACK_MISMATCH');
    const envelope=JSON.parse(row.envelope),payload=envelope.payload;
    if(!result||result.eventId!==eventId||result.digest!==digest||result.localSaleId!==envelope.localSaleId)err('ACK_MISMATCH');
    if(result.status==='review'){
      if(row.status==='synced')err('ALREADY_SYNCED');
      if(!exact(result,['status','eventId','digest','localSaleId','reasonCode'])||typeof result.reasonCode!=='string'||! /^[A-Z][A-Z0-9_]{0,63}$/.test(result.reasonCode))err('INVALID_REVIEW');
      if(row.status==='review'&&row.result!==canonicalJSON(result))err('REVIEW_CONFLICT');
      await db.run("UPDATE offline_outbox SET status='review',result=? WHERE event_id=?",[canonicalJSON(result),eventId]);
      return {status:'review'};
    }
    if(!exact(result,['status','eventId','digest','localSaleId','orderId','tenderId','documentId','stockMovements'])||
      result.status!=='synced'||!id(result.orderId)||result.tenderId!==payload.tender.id||
      result.documentId!==payload.document.id||canonicalJSON(result.stockMovements)!==canonicalJSON(payload.stockMovements))
      err('ACK_EFFECT_MISMATCH');
    if(row.status==='review')err('REVIEW_REQUIRED');
    if(row.status==='synced'){
      if(row.result!==canonicalJSON(result))err('ACK_CONFLICT');
      return {status:'synced'};
    }
    // A different local sale must not alias an already reconciled remote
    // order, even if all other acknowledgement fields match its envelope.
    const owner=await db.get("SELECT event_id FROM offline_outbox WHERE status='synced' AND json_extract(result,'$.orderId')=?",[result.orderId]);
    if(owner&&owner.event_id!==eventId)err('ACK_ORDER_CONFLICT');
    const t=at(),m=await meta();
    if(t<m.last_seen_at)err('CLOCK_ROLLBACK');
    await db.run("UPDATE offline_outbox SET status='synced',result=? WHERE event_id=?",[canonicalJSON(result),eventId]);
    await db.run('UPDATE offline_meta SET last_seen_at=?,last_sync_at=? WHERE singleton=1',[t,t]);
    return {status:'synced'};
  }

  return {
    init(){return serial(async()=>{if(initialized)return;await db.exec(schema);initialized=true;});},
    provision(snapshot){return serialTx(()=>install(snapshot,true));},
    applySnapshot(snapshot,previousCursor){
      return serialTx(()=>{
        if(previousCursor!==undefined){
          if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot))err('INVALID_SNAPSHOT');
          if(Object.hasOwn(snapshot,'baseCursor')&&snapshot.baseCursor!==previousCursor)err('STALE_SNAPSHOT');
          snapshot={...snapshot,baseCursor:previousCursor};
        }
        return install(snapshot,false);
      });
    },
    state(){return serialTx(view);},
    syncCursor(){return serialTx(async()=> (await meta())?.cursor??null);},
    unlock(grantId){
      return serial(async()=>{
        if(!initialized)err('ENGINE_NOT_INITIALIZED');
        unlocked=null;
        const result=await tx(async()=>{
          const m=await meta(),t=at();
          if(!m)return {error:'NOT_PROVISIONED'};
          if(t<m.last_seen_at)return {error:'CLOCK_ROLLBACK'};
          await touch(t);
          const g=grant(m);
          if(t<m.blocked_until)return {error:'UNLOCK_RATE_LIMIT'};
          if(t>=g.validUntil)return {error:'GRANT_EXPIRED'};
          if(typeof grantId!=='string'||grantId!==g.grantId){
            const failures=m.failed_unlocks+1;
            await db.run('UPDATE offline_meta SET failed_unlocks=?,blocked_until=? WHERE singleton=1',
              [failures>=5?0:failures,failures>=5?t+30000:0]);
            return {error:'UNLOCK_DENIED'};
          }
          await db.run('UPDATE offline_meta SET failed_unlocks=0,blocked_until=0 WHERE singleton=1');
          unlocked={grantId:g.grantId,operatorId:g.operatorId};
          return {state:await view()};
        }).catch(error=>{unlocked=null;throw error;});
        if(result.error)err(result.error);
        return result.state;
      });
    },
    openShift(openingAgorot){return serialTx(async()=>{
      const {m,t,g}=await authorize();
      if(!safe(openingAgorot))err('INVALID_MONEY');
      if(await openShiftRow())err('SHIFT_ALREADY_OPEN');
      const shift={id:newId()};
      await db.run('INSERT INTO offline_shift(id,operator_id,opened_at,opening_agorot) VALUES(?,?,?,?)',[shift.id,g.operatorId,t,openingAgorot]);
      await createCart(shift,g,m);
      await audit('shift-open',t,g.operatorId,shift.id);
      return view();
    });},
    scan(code,variantId){return serialTx(async()=>{
      const {m,t,g}=await authorize({selling:true});
      await rejectPrepared();
      if(!barcode(code)||(variantId!==undefined&&!id(variantId)))err('INVALID_BARCODE');
      const {cart}=await activeCart(g);
      const existing=await lineState(cart);
      if(existing.lines.length){
        if(t>=cart.price_valid_until)err('CART_PRICE_EXPIRED');
        if(cart.snapshot_version!==m.snapshot_version)err('SNAPSHOT_CHANGED');
      }else{
        await db.run('UPDATE offline_cart SET snapshot_version=?,price_valid_until=? WHERE id=?',[m.snapshot_version,m.valid_until,cart.id]);
      }
      const matches=variantId===undefined?
        await db.all('SELECT * FROM offline_variant WHERE barcode=? LIMIT 2',[code]):
        await db.all('SELECT * FROM offline_variant WHERE barcode=? AND id=?',[code,variantId]);
      if(!matches.length)err('BARCODE_NOT_FOUND');
      if(matches.length>1)err('AMBIGUOUS_BARCODE');
      const v=matches[0],prior=existing.lines.find(l=>l.variantId===v.id),quantity=(prior?.quantity??0)+1;
      if(quantity>await available(v))err('QUOTA_EXCEEDED');
      if(!safe(existing.totalAgorot+v.unit_agorot,1))err('AMOUNT_OVERFLOW');
      if(prior)await db.run('UPDATE offline_line SET quantity=? WHERE cart_id=? AND variant_id=?',[quantity,cart.id,v.id]);
      else await db.run('INSERT INTO offline_line VALUES(?,?,?,?,?,?)',[cart.id,v.id,v.name,v.barcode,quantity,v.unit_agorot]);
      await db.run('UPDATE offline_cart SET version=version+1 WHERE id=?',[cart.id]);
      return view();
    });},
    remove(variantId){return serialTx(async()=>{
      const {g}=await authorize();
      await rejectPrepared();
      const {cart}=await activeCart(g);
      if(!id(variantId))err('INVALID_VARIANT');
      const line=await db.get('SELECT quantity FROM offline_line WHERE cart_id=? AND variant_id=?',[cart.id,variantId]);
      if(!line)err('LINE_NOT_FOUND');
      if(line.quantity===1)await db.run('DELETE FROM offline_line WHERE cart_id=? AND variant_id=?',[cart.id,variantId]);
      else await db.run('UPDATE offline_line SET quantity=quantity-1 WHERE cart_id=? AND variant_id=?',[cart.id,variantId]);
      await db.run('UPDATE offline_cart SET version=version+1 WHERE id=?',[cart.id]);
      return view();
    });},
    prepareCash(input){return serialTx(async()=>{
      const {m,t,g}=await authorize();
      validTenderInput(input);
      const pending=await pendingCashRow();
      if(pending){
        if(!matchesAttempt(pending,input))err('CASH_RECONCILIATION_REQUIRED');
        // Re-opening the confirmation is safe and does not prepare money twice.
        await activeCart(g);
        return view();
      }
      if(await db.get('SELECT id FROM offline_sale WHERE cart_id=?',[input.cartId]))err('STALE_CART');
      const why=policyBlocked(m,t);
      if(why)err(why);
      if(t>=m.valid_until)err('PRICE_EXPIRED');
      const {cart,shift}=await activeCart(g);
      if(cart.id!==input.cartId||cart.version!==input.cartVersion)err('STALE_CART');
      const current=await lineState(cart);
      if(!current.lines.length)err('EMPTY_CART');
      if(t>=cart.price_valid_until)err('CART_PRICE_EXPIRED');
      if(input.cashAgorot<current.totalAgorot)err('INSUFFICIENT_CASH');
      const shiftSummary=await shiftState(shift);
      if(!safe(shiftSummary.expectedCashAgorot+current.totalAgorot))err('AMOUNT_OVERFLOW');
      for(const line of current.lines){
        const v=await db.get('SELECT * FROM offline_variant WHERE id=?',[line.variantId]);
        if(!v)err('VARIANT_REMOVED');
        if(line.quantity>await available(v))err('QUOTA_EXCEEDED');
      }
      // Reserve the synthetic cash attempt and stable sale/tender identity before
      // an operator can confirm the handover. A crash leaves this row pending.
      const saleId=newId();
      await db.run("INSERT INTO offline_cash_attempt VALUES(?,?,?,?,?,?,'prepared')",
        [saleId,cart.id,cart.version,input.cashAgorot,current.totalAgorot,t]);
      await audit('prepare-synthetic-cash',t,g.operatorId,saleId);
      return view();
    });},
    commitCash(input){return serialTx(async()=>{
      // Replay remains a receipt lookup even after a price/policy refresh.
      const {m,t,g}=await authorize();
      validTenderInput(input);
      const already=await db.get('SELECT receipt,operator_id FROM offline_sale WHERE cart_id=?',[input.cartId]);
      if(already){
        const receipt=JSON.parse(already.receipt);
        if(already.operator_id!==g.operatorId||receipt.cartVersion!==input.cartVersion||
          receipt.tender.receivedAgorot!==input.cashAgorot)err('SALE_REPLAY_CONFLICT');
        return {receipt,state:await view()};
      }
      const attempt=await pendingCashRow();
      if(!attempt)err('CASH_NOT_PREPARED');
      if(!matchesAttempt(attempt,input))err('CASH_RECONCILIATION_REQUIRED');
      const {cart,shift}=await activeCart(g);
      if(cart.id!==attempt.cart_id||cart.version!==attempt.cart_version)err('CASH_RECONCILIATION_REQUIRED');
      const current=await lineState(cart);
      if(!current.lines.length||current.totalAgorot!==attempt.total_agorot)err('CASH_RECONCILIATION_REQUIRED');
      // No automatic re-price or stock reauthorization after a prepared handover.
      // Only an explicit synthetic confirmation of the original amount can settle.
      // A later, smaller baseline cannot erase a known paid sale.
      const shiftSummary=await shiftState(shift);
      if(!safe(shiftSummary.expectedCashAgorot+current.totalAgorot))err('AMOUNT_OVERFLOW');
      const saleId=attempt.id,eventId=saleId+':sale',sequence=m.next_sequence;
      if(!safe(sequence,1)||!safe(sequence+1,1))err('SEQUENCE_OVERFLOW');
      const tender={id:saleId+':cash',method:'cash',amountAgorot:current.totalAgorot,receivedAgorot:input.cashAgorot,
        changeAgorot:input.cashAgorot-current.totalAgorot};
      const document={id:saleId+':document',kind:'synthetic',status:'saved'};
      const stockMovements=current.lines.map((l,i)=>({id:saleId+':stock:'+i,variantId:l.variantId,quantity:l.quantity}));
      const receipt={localSaleId:saleId,cartId:cart.id,cartVersion:cart.version,operatorId:g.operatorId,shiftId:shift.id,
        snapshotVersion:cart.snapshot_version,currency:'ILS',lines:current.lines,totalAgorot:current.totalAgorot,tender,
        document,stockMovements,occurredAt:t};
      const digest=canonicalDigest(receipt);
      const envelope={schemaVersion:1,eventId,localSaleId:saleId,sequence,digest,...JSON.parse(m.identity),occurredAt:t,
        type:'sale',payload:receipt};
      await db.run('INSERT INTO offline_sale VALUES(?,?,?,?,?,?,?)',
        [saleId,cart.id,shift.id,g.operatorId,t,current.totalAgorot,canonicalJSON(receipt)]);
      await db.run('INSERT INTO offline_shift_entry VALUES(?,?,?)',[saleId,shift.id,current.totalAgorot]);
      await db.run('INSERT INTO offline_tender VALUES(?,?,?)',[tender.id,saleId,canonicalJSON(tender)]);
      await db.run('INSERT INTO offline_document VALUES(?,?,?)',[document.id,saleId,canonicalJSON(document)]);
      for(const mv of stockMovements)await db.run('INSERT INTO offline_stock_movement(id,sale_id,variant_id,quantity) VALUES(?,?,?,?)',
        [mv.id,saleId,mv.variantId,mv.quantity]);
      await db.run('INSERT INTO offline_outbox(event_id,sale_id,sequence,digest,envelope,occurred_at,status) VALUES(?,?,?,?,?,?,?)',
        [eventId,saleId,sequence,digest,canonicalJSON(envelope),t,'pending']);
      await audit('sale-synthetic-cash',t,g.operatorId,saleId);
      await db.run("UPDATE offline_cash_attempt SET state='settled' WHERE id=?",[attempt.id]);
      await db.run('UPDATE offline_cart SET sold=1 WHERE id=?',[cart.id]);
      await db.run('UPDATE offline_meta SET next_sequence=? WHERE singleton=1',[sequence+1]);
      await createCart(shift,g,m);
      return {receipt,state:await view()};
    });},
    closeShift(countedAgorot){return serialTx(async()=>{
      const {t,g}=await authorize();
      if(!safe(countedAgorot))err('INVALID_MONEY');
      await rejectPrepared();
      const {cart,shift}=await activeCart(g);
      if((await lineState(cart)).lines.length)err('CART_NOT_EMPTY');
      const summary=await shiftState(shift),varianceAgorot=countedAgorot-summary.expectedCashAgorot;
      if(!Number.isSafeInteger(varianceAgorot))err('AMOUNT_OVERFLOW');
      // Mark an empty cart terminally closed. Never call this a fiscal Z.
      await db.run('UPDATE offline_cart SET sold=1 WHERE id=?',[cart.id]);
      await db.run('UPDATE offline_shift SET closed_at=?,counted_agorot=?,variance_agorot=? WHERE id=?',
        [t,countedAgorot,varianceAgorot,shift.id]);
      await audit('shift-close-synthetic',t,g.operatorId,shift.id);
      return view();
    });},
    pendingEvents(limit=50){return serialTx(async()=>{
      if(!safe(limit,1)||limit>100)err('INVALID_BATCH_LIMIT');
      return (await db.all("SELECT envelope FROM offline_outbox WHERE status='pending' ORDER BY sequence LIMIT ?",[limit])).map(x=>JSON.parse(x.envelope));
    });},
    acknowledge(eventId,digest,result){return serialTx(()=>reconcile(eventId,digest,result));},
    quarantine(eventId,digest,reasonCode){return serialTx(async()=>{
      const row=await db.get('SELECT sale_id FROM offline_outbox WHERE event_id=?',[eventId]);
      if(!row)err('ACK_MISMATCH');
      return reconcile(eventId,digest,{status:'review',eventId,digest,localSaleId:row.sale_id,reasonCode});
    });},
    close(){
      if(closed)return tail;
      const result=serial(()=>db.close());
      closed=true;
      return result;
    }
  };
}
module.exports={createEngine,canonicalDigest,canonicalJSON};
