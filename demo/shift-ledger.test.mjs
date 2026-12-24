import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createShiftLedger } from './shift-ledger.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'north-shift-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'shift.db');
}

const open = {action:'open',opening:5000};
const sale = {action:'sale',orderId:'order_demo',cashAgorot:10000,cardAgorot:37970};
const add = {action:'in',id:'move-1',amount:800,reason:'עודף',approverId:'manager-north'};
const take = {...add,action:'out',id:'move-2',amount:300,reason:'הפקדה'};
const final = {action:'Z',counted:15400,reason:'הפרש בספירת עודף'};

test('north shift reconstructs sales, approvals, X and one variance Z across restarts',t=>{
  const file = fixture(t);
  let ledger = createShiftLedger(file);
  assert.deepEqual(ledger.view(),{state:'new',report:null,audit:[]});
  assert.throws(()=>ledger.run(sale));
  assert.equal(ledger.run(open).report.expectedCash,5000);
  const paid = ledger.run(sale);
  assert.equal(paid.report.expectedCash,15000);
  assert.equal(paid.report.netSales,47970);
  assert.equal(paid.report.cardSales,37970);
  assert.equal(paid.report.transactionCount,1);
  assert.equal(paid.audit[1].id,sale.orderId);
  ledger.run(add);
  const moved = ledger.run(take);
  assert.deepEqual(ledger.view(),moved);
  assert.deepEqual(moved.audit.map(row=>row.kind),['open','sale','approve','in','approve','out']);
  for (const row of moved.audit.slice(2)) {
    assert.equal(row.approverId,'manager-north');
    assert.equal(row.operatorId,'cashier-north');
    assert.equal(row.branchId,'north');
    assert.equal(row.reason,row.id===add.id ? add.reason : take.reason);
  }
  ledger.close();
  ledger = createShiftLedger(file);
  assert.deepEqual(ledger.view(),moved);
  const x = ledger.run({action:'X'});
  assert.equal(x.report.kind,'X');
  assert.equal(x.report.expectedCash,15500);
  assert.equal(x.audit.at(-1).kind,'X');
  assert.deepEqual(ledger.run({action:'X'}),x);
  assert.throws(()=>ledger.run({...final,reason:'  '}));
  assert.deepEqual(ledger.view(),x);
  const z = ledger.run(final);
  assert.equal(z.state,'closed');
  assert.equal(z.report.kind,'Z');
  assert.equal(z.report.variance,-100);
  assert.equal(z.report.reason,final.reason);
  ledger.close();

  const restored = createShiftLedger(file);
  t.after(()=>restored.close());
  assert.deepEqual(restored.view(),z);
  for (const retry of [final,sale,add,take,open]) assert.deepEqual(restored.run(retry),z);
  for (const edit of [{...final,counted:15500},{...final,reason:'changed'},
    {...sale,orderId:'order_new'},{...add,id:'another'},{action:'X'}])
    assert.throws(()=>restored.run(edit));
  assert.deepEqual(restored.view(),z);
  assert.equal(z.audit.filter(e=>e.kind==='Z').length,1);
});

test('invalid, overdrawn or unapproved movements roll back the entire command including the grant',t=>{
  const ledger = createShiftLedger(fixture(t));
  t.after(()=>ledger.close());
  const opened = ledger.run(open);
  for (const input of [null,[],{}, {...open,opening:1}, {...sale,cashAgorot:-1},
    {...take,amount:5001},{...take,amount:0},{...add,approverId:'cashier-north'},
    {...add,approverId:'manager-south'}, {...add,branchId:'south'}, {...add,reason:' '},
    {...add,id:'bad id'}, {...add,reason:'x'.repeat(241)}, {...add,amount:1.5},
    {...sale,cardAgorot:'37970'},{...sale,orderId:'oops'}, {...final,counted:NaN}]) {
    assert.throws(()=>ledger.run(input));
    assert.deepEqual(ledger.view(),opened);
  }
  assert.equal(ledger.run({action:'Z',counted:5000}).report.variance,0);
});

test('two handles agree on retry conflicts and cannot close the same shift twice',t=>{
  const file = fixture(t);
  const a = createShiftLedger(file);
  const b = createShiftLedger(file);
  t.after(()=>{a.close(); b.close();});
  a.run(open);
  b.run(sale);
  const saved = a.run(add);
  assert.deepEqual(b.run(add),saved);
  assert.deepEqual(a.run(sale),saved);
  for (const edit of [{...sale,cashAgorot:9999,cardAgorot:37971},{...add,reason:'changed'},
    {...add,action:'out'},{...add,amount:801}]) assert.throws(()=>b.run(edit),/SHIFT_RETRY_CONFLICT/);
  const closed = b.run({action:'Z',counted:15800});
  assert.deepEqual(a.run({action:'Z',counted:15800,reason:''}),closed);
  assert.equal(closed.audit.filter(e=>e.kind==='approve').length,1);
  assert.throws(()=>a.run(final),/SHIFT_RETRY_CONFLICT/);
  assert.deepEqual(b.view(),closed);
});

test('reads remain read-only and a damaged closing report fails closed',t=>{
  const file = fixture(t);
  const ledger = createShiftLedger(file);
  const db = new DatabaseSync(file);
  t.after(()=>{db.close();ledger.close();});
  const initial = ledger.run(open);
  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(ledger.view(),initial);
  db.exec('ROLLBACK');
  ledger.run({action:'Z',counted:5000});
  db.exec("UPDATE north_shift_v1 SET final_report='{}' WHERE event_key='Z'");
  assert.throws(()=>ledger.view(),/SHIFT_HISTORY_MISMATCH/);
});

const refund = {action:'refund',id:'move-1',orderId:sale.orderId,cashAgorot:4000,cardAgorot:10990,
  approverId:'manager-north',reason:'החזרת פריט תקין'};

test('refund and movement IDs remain independent, and replay keeps one approved refund through Z and restart',t=>{
  const file = fixture(t);
  const first = createShiftLedger(file);
  first.run(open);
  first.run(sale);
  first.run(add);
  const partial = first.run(refund);
  assert.equal(partial.report.transactionCount,1);
  assert.equal(partial.report.netSales,32980);
  assert.equal(partial.report.expectedCash,11800);
  assert.equal(partial.report.cashRefunds,4000);
  assert.equal(partial.report.cardRefunds,10990);
  assert.deepEqual(partial.audit.slice(-2).map(e=>[e.kind,e.id,e.amount,e.approverId,e.reason]),[
    ['approve','refund/move-1',14990,refund.approverId,refund.reason],
    ['refund','refund/move-1',14990,refund.approverId,refund.reason],
  ]);
  assert.equal(partial.audit.at(-1).saleId,sale.orderId);
  first.close();
  const second = createShiftLedger(file);
  assert.deepEqual(second.view(),partial);
  assert.deepEqual(second.run(refund),partial);
  assert.deepEqual(second.run(add),partial);
  for (const edit of [{orderId:'order_other'},{cashAgorot:3999,cardAgorot:10991},{reason:'changed'}])
    assert.throws(()=>second.run({...refund,...edit}),/SHIFT_RETRY_CONFLICT/);
  const remaining = {...refund,id:'return-2',cashAgorot:6000,cardAgorot:26980,reason:'החזרת פריט פגום'};
  second.run(remaining);
  const closed = second.run({action:'Z',counted:5800});
  assert.equal(closed.report.variance,0);
  assert.equal(closed.report.netSales,0);
  assert.equal(closed.report.transactionCount,1);
  assert.equal(closed.report.cashRefunds,sale.cashAgorot);
  assert.equal(closed.report.cardRefunds,sale.cardAgorot);
  second.close();
  const third = createShiftLedger(file);
  t.after(()=>third.close());
  assert.deepEqual(third.view(),closed);
  assert.deepEqual(third.run(refund),closed);
  assert.deepEqual(third.run(remaining),closed);
  assert.equal(closed.audit.filter(e=>e.approvedKind==='refund').length,2);
  assert.equal(closed.audit.filter(e=>e.kind==='refund').length,2);
});

test('unauthorized, excessive and malformed refunds leave no approval or balance change',t=>{
  const ledger = createShiftLedger(fixture(t));
  t.after(()=>ledger.close());
  ledger.run(open);
  assert.throws(()=>ledger.run(refund));
  ledger.run(sale);
  const paid = ledger.run(refund);
  const next = {...refund,id:'return-2'};
  for (const edit of [{approverId:'cashier-north'},{approverId:'manager-south'},{reason:'   '},
    {orderId:'order_other'},{id:'id/move'},{id:'x'.repeat(65)},{cashAgorot:-1},{cardAgorot:0.1},
    {cashAgorot:0,cardAgorot:0},{cashAgorot:6001,cardAgorot:0},{cashAgorot:0,cardAgorot:26981}]) {
    assert.throws(()=>ledger.run({...next,...edit}));
    assert.deepEqual(ledger.view(),paid);
  }
  const empty = ledger.run({...take,amount:11000});
  assert.throws(()=>ledger.run(next));
  assert.deepEqual(ledger.view(),empty);
  assert.equal(ledger.run({...next,cashAgorot:0}).report.expectedCash,0);
});

test('a retry or restart cannot duplicate, reprice or lose synthetic documents',t=>{
  const file=fixture(t);
  const sale={id:'demo/sale',totalAgorot:14990};
  const refund={id:'demo/return',totalAgorot:14990};
  let ledger=createShiftLedger(file);
  ledger.persistDocuments([sale]);
  ledger.close();
  ledger=createShiftLedger(file);
  ledger.persistDocuments([sale,refund]);
  assert.throws(()=>ledger.persistDocuments([sale]));
  assert.throws(()=>ledger.persistDocuments([sale,refund,refund]));
  assert.throws(()=>ledger.persistDocuments([{...sale,totalAgorot:14989},refund]));
  ledger.persistDocuments([sale,refund]);
  ledger.close();
});
