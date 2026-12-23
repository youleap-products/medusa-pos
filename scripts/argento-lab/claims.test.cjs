const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { mkdtempSync, unlinkSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { ledger } = require('./claims.cjs');
const base = { tenant: 'test', sale: 'one', amount: 60000, kind: 'card', id: 'original', revision: 0 };

if (!isMainThread) {
  const db = ledger(workerData.file);
  const signal = new Int32Array(workerData.signal);
  parentPort.postMessage('ready');
  Atomics.wait(signal, 0, 0, 5000);
  const won = db.claim({ ...base, id: workerData.key });
  db.close();
  parentPort.postMessage(won);
} else {
  test('two independent connections race for one sale; pending survives closing both connections', async () => {
    const dir = mkdtempSync(join(__dirname, 'run-'));
    const file = join(dir, 'test.db');
    const seed = ledger(file);
    seed.seed('test', 'one', 100000);
    seed.close();
    const signal = new SharedArrayBuffer(4);
    let ready = 0;
    const workers = ['A', 'B'].map(
      (key) =>
        new Promise((resolve, reject) => {
          const w = new Worker(__filename, { workerData: { file, signal, key } });
          w.on('error', reject);
          w.on('message', (result) => {
            if (result !== 'ready') return resolve(result);
            if (++ready === 2) {
              const flag = new Int32Array(signal);
              Atomics.store(flag, 0, 1);
              Atomics.notify(flag, 0);
            }
          });
        }),
    );
    const winners = await Promise.all(workers);
    assert.equal(winners.filter(Boolean).length, 1);
    const db = ledger(file);
    try {
      assert.equal(db.claim({ ...base, kind: 'cash', id: 'after-restart', amount: 40000 }), false);
      const id = winners[0] ? 'A' : 'B';
      assert.equal(db.attempt('test', id).state, 'pending');
      assert.equal(db.resolve('test', 'one', id, 'unknown'), true);
      assert.equal(db.claim({ ...base, id: 'another' }), false);
      assert.equal(db.resolve('test', 'one', id, 'approved'), true);
      assert.equal(db.resolve('test', 'one', id, 'approved'), true);
      assert.equal(db.current('test', 'one').paid, 60000);
    } finally {
      db.close();
      unlinkSync(file);
      rmdirSync(dir);
    }
  });
  test('a definitive decline permits a fresh request; replay and stale version do not', () => {
    const db = ledger();
    db.seed('test', 'one', 100000);
    assert.equal(db.claim(base), true);
    assert.equal(db.resolve('test', 'one', 'original', 'declined'), true);
    assert.equal(db.claim({ ...base, revision: 1 }), false);
    assert.equal(db.claim({ ...base, id: 'new' }), false);
    assert.equal(db.claim({ ...base, id: 'new', revision: 1 }), true);
    assert.equal(db.resolve('test', 'one', 'original', 'approved'), false);
    assert.equal(db.resolve('test', 'one', 'new', 'approved'), true);
    assert.equal(db.current('test', 'one').paid, 60000);
    db.close();
  });
  test('void denial keeps a full payment intact; verified void restores balance once', () => {
    const db = ledger();
    db.seed('test', 'one', 60000);
    assert.equal(db.claim(base), true);
    assert.equal(db.resolve('test', 'one', 'original', 'approved'), true);
    const cancel = { ...base, id: 'void1', revision: 1, kind: 'void', original: 'original' };
    assert.equal(db.claim({ ...cancel, amount: 40000 }), false);
    assert.equal(db.claim(cancel), true);
    assert.equal(db.resolve('test', 'one', 'void1', 'unknown'), true);
    assert.equal(db.claim({ ...cancel, id: 'void2' }), false);
    assert.equal(db.resolve('test', 'one', 'void1', 'declined'), true);
    assert.equal(db.claim({ ...base, id: 'duplicate', revision: 2 }), false);
    assert.equal(db.claim({ ...cancel, id: 'void2', revision: 2 }), true);
    assert.equal(db.resolve('test', 'one', 'void2', 'approved'), true);
    assert.equal(db.current('test', 'one').paid, 0);
    assert.equal(db.claim({ ...cancel, id: 'void3', revision: 3 }), false);
    db.close();
  });
  test('scope and evidence stay tied to one tenant, sale and original reference', () => {
    const db = ledger();
    db.seed('test', 'one', 100000);
    db.seed('test', 'two', 100000);
    db.seed('other', 'one', 100000);
    assert.equal(db.claim(base), true);
    assert.equal(db.resolve('test', 'two', 'original', 'approved'), false);
    assert.equal(db.resolve('other', 'one', 'original', 'approved'), false);
    assert.equal(db.claim({ ...base, tenant: 'other' }), true);
    assert.equal(db.claim({ ...base, sale: 'two', id: 'unrelated' }), true);
    assert.equal(db.claim({ ...base, id: 'next' }), false);
    db.close();
  });
}
