// Crash/restart proof for the existing local SQLite journals; no network,
// terminal, payment provider, customer data or real financial action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openPilotLedger } from '../scripts/hyp/persistentLedger.mjs';
import { createShiftLedger } from './shift-ledger.mjs';

const orderId = 'synthetic-offline-order';
const card = {orderId, registerId:'demo-north', attemptId:'synthetic-card-1',
  totalAgorot:47970, amountAgorot:37970, method:'card'};
const cash = {...card,attemptId:'synthetic-cash-1',amountAgorot:10000,method:'cash'};
const refund = {...card,attemptId:'synthetic-refund-1',kind:'refund',
  originalId:card.attemptId,amountAgorot:14990};
const open = {action:'open',opening:5000};
const sale = {action:'sale',orderId:'order_synthetic_offline',cashAgorot:10000,cardAgorot:37970};
const returned = {action:'refund',id:'synthetic-return-1',orderId:sale.orderId,
  cashAgorot:0,cardAgorot:14990,approverId:'manager-north',reason:'בדיקת דמו'};
const z = {action:'Z',counted:15000};
const documents = [
  {id:'synthetic/sale',totalAgorot:47970},
  {id:'synthetic/return',totalAgorot:14990},
];

function withPayment(file, fn) {
  const ledger = openPilotLedger(file);
  try { return fn(ledger); } finally { ledger.close(); }
}
function withShift(file, fn) {
  const ledger = createShiftLedger(file);
  try { return fn(ledger); } finally { ledger.close(); }
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'you-pos-crash-fixture-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'local.db');
}

async function killAt(file, phase) {
  // The child acknowledges a precisely located SQLite boundary, then waits.
  // SIGKILL means no application teardown, close(), or recovery routine runs.
  const child = fork(new URL(import.meta.url), ['crash-worker',file,phase], {
    execArgv:['--experimental-strip-types'],
    stdio:['ignore','ignore','pipe','ipc'],
  });
  let diagnostic = '';
  child.stderr.on('data', bytes => { diagnostic = (diagnostic + bytes).slice(-4096); });
  const exited = once(child,'exit');
  const ready = once(child,'message');
  const timer = setTimeout(()=>child.kill('SIGKILL'),10000);
  try {
    const [message] = await Promise.race([
      ready,
      exited.then(()=>{throw Error('Crash worker exited before boundary: '+diagnostic);}),
    ]);
    assert.deepEqual(message,{phase,ready:true});
    assert.equal(child.kill('SIGKILL'),true);
    const [code,signal] = await exited;
    assert.equal(code,null);
    assert.equal(signal,'SIGKILL');
  } finally {
    clearTimeout(timer);
    if (child.exitCode===null && child.signalCode===null) {
      child.kill('SIGKILL');
      await exited;
    }
  }
}

if (process.argv[2] === 'crash-worker') {
  const [, , , file, phase] = process.argv;
  let keepOpen;
  switch (phase) {
    case 'payment-claimed': {
      const ledger = keepOpen = openPilotLedger(file);
      assert.ok(ledger.begin(cash).acquired);
      ledger.resolve(orderId,cash.attemptId,'approved');
      assert.ok(ledger.begin(card).acquired);
      break;
    }
    case 'payment-unknown': {
      const ledger = keepOpen = openPilotLedger(file);
      assert.equal(ledger.resolve(orderId,card.attemptId,'unknown').status,'unknown');
      break;
    }
    case 'payment-confirmed': {
      const ledger = keepOpen = openPilotLedger(file);
      // This is explicit synthetic evidence, not a real authorization or retry.
      assert.equal(ledger.resolve(orderId,card.attemptId,'approved').status,'paid');
      break;
    }
    case 'refund-claimed': {
      const ledger = keepOpen = openPilotLedger(file);
      assert.ok(ledger.begin(refund).acquired);
      assert.equal(ledger.resolve(orderId,refund.attemptId,'unknown').status,'unknown');
      break;
    }
    case 'shift-committed': {
      const ledger = keepOpen = createShiftLedger(file);
      ledger.run(open);
      ledger.run(sale);
      ledger.run(returned);
      ledger.persistDocuments(documents);
      assert.equal(ledger.run(z).state,'closed');
      break;
    }
    case 'shift-uncommitted': {
      const db = keepOpen = new DatabaseSync(file);
      db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
      // Test-only interrupted writes to the disposable fixture, not a command API.
      db.prepare('INSERT INTO north_documents_v1(id,payload) VALUES(?,?)')
        .run('synthetic/not-committed','{}');
      db.prepare("UPDATE north_shift_v1 SET final_report='{}' WHERE event_key='Z'").run();
      break; // deliberately no COMMIT
    }
    default: throw Error('Unknown crash phase');
  }
  process.send({phase,ready:true});
  setInterval(()=>{assert.ok(keepOpen);},1000);
} else {
  test('abrupt termination with a card claim or unknown outcome blocks every new attempt after restart',async t=>{
    const file = fixture(t);
    await killAt(file,'payment-claimed');
    withPayment(file,ledger=>{
      const state=ledger.snapshot(orderId);
      assert.equal(state.status,'pending');
      assert.equal(state.blockedBy,card.attemptId);
      assert.equal(state.paidAgorot,10000); // only confirmed synthetic cash
      assert.equal(ledger.begin(card).acquired,false); // original replay is read-only
      assert.throws(()=>ledger.begin({...card,attemptId:'synthetic-new'}),/ממתינה לבירור/);
      assert.throws(()=>ledger.begin({...card,attemptId:'synthetic-fallback',method:'cash'}),/ממתינה לבירור/);
    });
    await killAt(file,'payment-unknown');
    withPayment(file,ledger=>{
      const state=ledger.snapshot(orderId);
      assert.equal(state.status,'unknown');
      assert.equal(state.paidAgorot,10000);
      assert.equal(state.blockedBy,card.attemptId);
      assert.equal(ledger.begin(card).acquired,false);
      assert.throws(()=>ledger.begin({...card,attemptId:'synthetic-new'}),/ממתינה לבירור/);
      assert.throws(()=>ledger.resolve(orderId,'synthetic-wrong-reference','approved'));
    });
    await killAt(file,'payment-confirmed');
    withPayment(file,ledger=>{
      assert.equal(ledger.begin(card).acquired,false);
      const state=ledger.resolve(orderId,card.attemptId,'approved');
      assert.equal(state.status,'paid');
      assert.equal(state.paidAgorot,47970);
      assert.equal(state.tenders.length,2);
      assert.throws(()=>ledger.begin({...card,attemptId:'synthetic-new'}),/יתרה/);
    });
    await killAt(file,'refund-claimed');
    withPayment(file,ledger=>{
      const state=ledger.snapshot(orderId);
      assert.equal(state.status,'unknown');
      assert.equal(state.blockedBy,refund.attemptId);
      assert.equal(state.refundedAgorot,0);
      assert.equal(ledger.begin(refund).acquired,false);
      assert.throws(()=>ledger.begin({...refund,attemptId:'synthetic-new-refund'}),/ממתינה לבירור/);
      const confirmed=ledger.resolve(orderId,refund.attemptId,'approved');
      assert.equal(confirmed.refundedAgorot,14990);
      assert.deepEqual(ledger.resolve(orderId,refund.attemptId,'approved'),confirmed);
    });
    withPayment(file,ledger=>{
      assert.equal(ledger.snapshot(orderId).refundedAgorot,14990);
      assert.equal(ledger.begin(refund).acquired,false);
    });
  });

  test('committed shift, audit and documents survive sudden termination; unfinished writes roll back',async t=>{
    const file=fixture(t);
    await killAt(file,'shift-committed');
    const original=withShift(file,ledger=>{
      const state=ledger.view();
      assert.equal(state.state,'closed');
      assert.equal(state.report.kind,'Z');
      assert.equal(state.report.netSales,32980);
      assert.equal(state.report.expectedCash,15000);
      assert.equal(state.report.variance,0);
      assert.equal(state.audit.filter(row=>row.kind==='sale').length,1);
      assert.equal(state.audit.filter(row=>row.kind==='refund').length,1);
      assert.equal(state.audit.filter(row=>row.kind==='Z').length,1);
      assert.deepEqual(ledger.run(sale),state);
      assert.deepEqual(ledger.run(returned),state);
      assert.deepEqual(ledger.run(z),state);
      ledger.persistDocuments(documents);
      return state;
    });

    await killAt(file,'shift-uncommitted');
    withShift(file,ledger=>{
      assert.deepEqual(ledger.view(),original);
      ledger.persistDocuments(documents); // an extra/changed row would fail closed
    });
    const db=new DatabaseSync(file);
    try {
      assert.deepEqual(db.prepare('SELECT payload FROM north_documents_v1 ORDER BY rowid').all()
        .map(row=>JSON.parse(row.payload)),documents);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally { db.close(); }
  });
}
