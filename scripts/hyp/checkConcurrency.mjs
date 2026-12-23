import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPilotLedger } from './persistentLedger.mjs';

const orderId = 'demo-sale';
const card = id => ({ orderId, registerId: 'register-' + id, attemptId: 'card-' + id,
  totalAgorot: 100000, amountAgorot: 60000, method: 'card' });
const cash = { ...card(0), attemptId: 'initial', amountAgorot: 40000, method: 'cash' };

if (process.argv[2] === 'worker') {
  const ledger = openPilotLedger(process.argv[3]);
  const go = once(process, 'message');
  process.send('ready');
  await go;
  const id = process.argv[4];
  let acquired = false;
  try {
    acquired = ledger.begin(card(id)).acquired;
  } catch (error) {
    // Infrastructure errors and unrelated validation errors must fail the run.
    assert.match(error.message, /ממתינה לבירור/);
  }
  // Simulate loss of the register before a provider result or graceful close.
  process.send({ acquired, id }, () => process.exit(0));
} else {
  const dir = mkdtempSync(join(tmpdir(), 'hyp-pilot-'));
  const file = join(dir, 'demo.sqlite');
  const workers = [];
  const timer = setTimeout(() => workers.forEach(w => w.kill()), 15000);
  function session(fn) {
    const ledger = openPilotLedger(file);
    try { return fn(ledger); } finally { ledger.close(); }
  }
  try {
    session(ledger => {
      assert.equal(ledger.begin(cash).acquired, true);
      ledger.resolve(orderId, cash.attemptId, 'approved');
    });
    const ready = [];
    const exits = [];
    for (let id = 1; id <= 5; id++) {
      const child = fork(new URL(import.meta.url), ['worker', file, String(id)], { timeout: 12000 });
      workers.push(child);
      exits.push(once(child, 'exit'));
      ready.push(once(child, 'message'));
    }
    await Promise.race([
      Promise.all(ready),
      Promise.race(exits).then(() => { throw Error('Worker exited before race'); }),
    ]);
    const replies = workers.map((w, i) => Promise.race([once(w, 'message'),
      exits[i].then(() => { throw Error('Missing result'); })]));
    workers.forEach(w => w.send('go'));
    const winners = (await Promise.all(replies)).map(([r]) => r).filter(r => r.acquired);
    for (const [code] of await Promise.all(exits)) assert.equal(code, 0);
    assert.equal(winners.length, 1);
    const won = card(winners[0].id);
    session(ledger => {
      assert.equal(ledger.snapshot(orderId).status, 'pending');
      assert.equal(ledger.begin(won).acquired, false);
      assert.throws(() => ledger.begin(card(8)), /ממתינה לבירור/);
      ledger.resolve(orderId, won.attemptId, 'unknown');
    });
    session(ledger => {
      assert.equal(ledger.snapshot(orderId).status, 'unknown');
      assert.throws(() => ledger.begin({ ...cash, attemptId: 'fallback' }), /ממתינה לבירור/);
      assert.throws(() => ledger.resolve(orderId, 'wrong', 'approved'));
      assert.throws(() => ledger.begin({ ...card(8), orderId: 'other', attemptId: won.attemptId }), /UNIQUE/);
      assert.equal(ledger.snapshot('other').status, 'empty');
      ledger.resolve(orderId, won.attemptId, 'approved');
    });
    session(ledger => {
      assert.equal(ledger.begin(won).acquired, false);
      const result = ledger.resolve(orderId, won.attemptId, 'approved');
      assert.equal(result.status, 'paid');
      assert.equal(result.paidAgorot, 100000);
      assert.equal(result.tenders.length, 2);
      assert.throws(() => ledger.begin(card(9)), /יתרה/);
    });
    console.log('5 processes, 1 claim, pending and unknown survived reopening, 100000 agorot settled once');
  } finally {
    clearTimeout(timer);
    workers.forEach(w => { if (w.exitCode === null) w.kill(); });
    rmSync(dir, { recursive: true, force: true });
  }
}
