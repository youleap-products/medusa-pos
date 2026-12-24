'use strict';
// Test-only synthetic receiver fixture; never package or load in Electron.
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {digestOf,validEnvelope}=require('./sync.cjs');

const scope={tenantId:'demo-tenant',deviceId:'demo-north-01',branchId:'north',installationEpoch:'demo-epoch-1'};
const ORDER_TIME=1734948000000;
const money=(n)=>Number.isSafeInteger(n)&&n>=0;
function makeEvent(sequence=1,variantId='demo-variant-1',edits={}) {
  const localSaleId='demo-sale-'+sequence;
  const occurredAt=ORDER_TIME+sequence;
  const amount=50000;
  const payload={
    cartId:'demo-cart-'+sequence,cartVersion:3,operatorId:'demo-cashier',shiftId:'demo-shift',
    snapshotVersion:1,currency:'ILS',
    lines:[{variantId,barcode:'12345',name:'Synthetic item',quantity:2,unitAgorot:25000,lineAgorot:amount}],
    totalAgorot:amount,tender:{id:'demo-tender-'+sequence,method:'cash',amountAgorot:amount,receivedAgorot:amount,changeAgorot:0},
    document:{id:'demo-document-'+sequence,kind:'synthetic',status:'saved'},
    stockMovements:[{id:'demo-stock-'+sequence,variantId,quantity:2}],
    occurredAt,localSaleId,
    ...edits,
  };
  return {schemaVersion:1,eventId:'demo-event-'+sequence,localSaleId,sequence,digest:digestOf(payload),
    ...scope,occurredAt,type:'sale',payload};
}

function fakeEngine(events=[],cursor='cursor-1') {
  const pending=new Map(events.map(e=>[e.eventId,structuredClone(e)]));
  const acks=[],quarantines=[],snapshots=[];
  return {
    pending,acks,quarantines,snapshots,
    async pendingEvents(limit) {return [...pending.values()].sort((a,b)=>a.sequence-b.sequence).slice(0,limit).map(e=>structuredClone(e));},
    async acknowledge(eventId,hash,reply) {
      assert.equal(pending.get(eventId)?.digest,hash);
      assert.equal(reply.status,'synced');
      acks.push(reply);pending.delete(eventId);
    },
    async quarantine(eventId,hash,reasonCode) {
      assert.equal(pending.get(eventId)?.digest,hash);
      quarantines.push({eventId,reasonCode});pending.delete(eventId);
    },
    async syncCursor() {return cursor;},
    async applySnapshot(snapshot,baseCursor) {
      assert.equal(baseCursor,cursor);
      snapshots.push(structuredClone(snapshot));cursor=snapshot.cursor;
    },
  };
}

// TEST FIXTURE ONLY: this durable SQLite store models the proposed receiver
// contract atomically. It is not Medusa, a payment provider, or an accounting issuer.
// No socket, external transport, customer records or financial side effects.
function openReceiver(file,authority=scope) {
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS effects(
      tenant TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL,
      local_sale TEXT NOT NULL, device TEXT NOT NULL, branch TEXT NOT NULL, epoch TEXT NOT NULL,
      seq INTEGER NOT NULL, occurred_at INTEGER NOT NULL, reply TEXT NOT NULL,
      PRIMARY KEY(tenant,event_id), UNIQUE(tenant,device,epoch,seq)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders(tenant TEXT NOT NULL, local_sale TEXT NOT NULL, order_id TEXT NOT NULL,
      total INTEGER NOT NULL, PRIMARY KEY(tenant,local_sale), UNIQUE(tenant,order_id)) STRICT;
    CREATE TABLE IF NOT EXISTS tenders(tenant TEXT NOT NULL,tender_id TEXT NOT NULL,local_sale TEXT NOT NULL,amount INTEGER NOT NULL,
      PRIMARY KEY(tenant,tender_id)) STRICT;
    CREATE TABLE IF NOT EXISTS documents(tenant TEXT NOT NULL,document_id TEXT NOT NULL,local_sale TEXT NOT NULL,
      PRIMARY KEY(tenant,document_id)) STRICT;
    CREATE TABLE IF NOT EXISTS stock(tenant TEXT NOT NULL,branch TEXT NOT NULL,movement_id TEXT NOT NULL,variant TEXT NOT NULL,qty INTEGER NOT NULL,
      PRIMARY KEY(tenant,movement_id)) STRICT;
  `);
  function echo(event,extra) {
    return {eventId:event.eventId,digest:event.digest,localSaleId:event.localSaleId,...extra};
  }
  function review(event,reasonCode) {return echo(event,{status:'review',reasonCode});}
  function receive(event) {
    if (!validEnvelope(event) || Object.keys(authority).some(k=>authority[k]!==event[k]))
      throw Object.assign(Error('AUTH_REQUIRED'),{status:403});
    const p=event.payload;
    const sum=p.lines?.reduce((total,line)=>total+line.lineAgorot,0);
    const valid=p.currency==='ILS' && money(p.totalAgorot) && p.totalAgorot>0 &&
      p.tender?.method==='cash' && p.tender.amountAgorot===p.totalAgorot &&
      money(p.tender.receivedAgorot)&&money(p.tender.changeAgorot)&&p.tender.receivedAgorot-p.tender.changeAgorot===p.totalAgorot &&
      sum===p.totalAgorot && p.document?.kind==='synthetic' && p.document.status==='saved' &&
      Array.isArray(p.lines)&&p.lines.length>0&&p.lines.every(line=>money(line.quantity)&&line.quantity>0&&money(line.unitAgorot)&&
        line.quantity*line.unitAgorot===line.lineAgorot)&&
      Array.isArray(p.stockMovements)&&p.stockMovements.length===p.lines.length&&
      p.stockMovements.every((m,i)=>m.variantId===p.lines[i].variantId&&m.quantity===p.lines[i].quantity);
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=db.prepare('SELECT digest,local_sale,device,branch,epoch,seq,occurred_at,reply FROM effects WHERE tenant=? AND event_id=?').get(authority.tenantId,event.eventId);
      let result;
      if (old) {
        if(old.digest!==event.digest||old.local_sale!==event.localSaleId)
          result=review(event,'DIGEST_CONFLICT');
        else if(old.device!==event.deviceId||old.branch!==event.branchId||old.epoch!==event.installationEpoch)
          result=review(event,'EVENT_SCOPE_CONFLICT');
        else if(old.seq!==event.sequence||old.occurred_at!==event.occurredAt)
          result=review(event,'SEQUENCE_CONFLICT');
        else result=JSON.parse(old.reply);
      } else if (db.prepare('SELECT 1 FROM effects WHERE tenant=? AND device=? AND epoch=? AND seq=?').get(
        authority.tenantId,authority.deviceId,authority.installationEpoch,event.sequence)) {
        result=review(event,'SEQUENCE_CONFLICT');
      } else {
        const record=db.prepare('SELECT 1 FROM orders WHERE tenant=? AND local_sale=?').get(authority.tenantId,event.localSaleId);
        if (record) result=review(event,'SALE_CONFLICT');
        else if (!valid) result=review(event,'INVALID_SYNTHETIC_SALE');
        else {
          // One atomic fixture transaction. A real Medusa integration must
          // provide equivalent durable creation/lookup and idempotent effects.
          const orderId='demo-order-'+event.localSaleId;
          db.prepare('INSERT INTO orders VALUES(?,?,?,?)').run(authority.tenantId,event.localSaleId,orderId,p.totalAgorot);
          db.prepare('INSERT INTO tenders VALUES(?,?,?,?)').run(authority.tenantId,p.tender.id,event.localSaleId,p.tender.amountAgorot);
          db.prepare('INSERT INTO documents VALUES(?,?,?)').run(authority.tenantId,p.document.id,event.localSaleId);
          const put=db.prepare('INSERT INTO stock VALUES(?,?,?,?,?)');
          p.stockMovements.forEach(m=>put.run(authority.tenantId,authority.branchId,m.id,m.variantId,m.quantity));
          result=echo(event,{status:'synced',orderId,tenderId:p.tender.id,documentId:p.document.id,stockMovements:p.stockMovements});
        }
        db.prepare('INSERT INTO effects VALUES(?,?,?,?,?,?,?,?,?,?)').run(authority.tenantId,event.eventId,event.digest,
          event.localSaleId,authority.deviceId,authority.branchId,authority.installationEpoch,event.sequence,event.occurredAt,JSON.stringify(result));
      }
      db.exec('COMMIT');
      return result;
    } catch(err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  function totals() {
    const orders=db.prepare('SELECT count(*) AS count,coalesce(sum(total),0) AS amount FROM orders').get();
    const tenders=db.prepare('SELECT count(*) AS count,coalesce(sum(amount),0) AS amount FROM tenders').get();
    const documents=db.prepare('SELECT count(*) AS count FROM documents').get();
    const stock=db.prepare('SELECT count(*) AS count,coalesce(sum(qty),0) AS qty FROM stock').get();
    const observed=db.prepare('SELECT seq FROM effects ORDER BY seq').all().map(r=>r.seq);
    return {orders:orders.count,soldAgorot:orders.amount,tenders:tenders.count,tenderAgorot:tenders.amount,
      documents:documents.count,stockMovements:stock.count,qtyIssued:stock.qty,observed};
  }
  return {receive,totals,close:()=>db.close()};
}

function receiverFile(t) {
  const dir=mkdtempSync(join(tmpdir(),'hyp-transport-fixture-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'receiver.sqlite');
}
const expectedOne={orders:1,soldAgorot:50000,tenders:1,tenderAgorot:50000,documents:1,stockMovements:1,qtyIssued:2,observed:[1]};

module.exports={scope,ORDER_TIME,makeEvent,fakeEngine,openReceiver,receiverFile,expectedOne};
