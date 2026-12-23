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

if (isMainThread) {
  test('draft and order in two OS processes share one claim through posting failure, reboot and late approval', async () => {
    const { fork } = require('node:child_process');
    const dir = mkdtempSync(join(__dirname, 'aliases-'));
    const file = join(dir, 'test.db');
    let db = ledger(file);
    const tenant = 'store',
      branch = 'north',
      sale = 'sale-1';
    db.seed(tenant, sale, 100000);
    db.link(tenant, branch, 'draft-1', sale);
    db.link(tenant, branch, 'order-1', sale);
    assert.equal(db.find(tenant, 'south', 'order-1'), undefined);
    const cash = { tenant, sale, kind: 'cash', id: 'cash', amount: 40000, revision: 0 };
    assert.equal(db.claim(cash), true);
    assert.equal(db.resolve(tenant, sale, 'cash', 'approved'), true);
    db.close();
    const children = ['draft-1', 'order-1'].map((ref) => {
      const proc = fork(join(__dirname, 'register.cjs'), [file], { execArgv: [], timeout: 10000 });
      return { ref, proc };
    });
    let ready = 0;
    const attempts = await Promise.all(
      children.map(
        ({ proc }) =>
          new Promise((resolve, reject) => {
            proc.once('error', reject);
            let response;
            proc.on('message', (msg) => {
              if (msg !== 'ready') {
                response = msg;
                return;
              }
              if (++ready === 2)
                for (const child of children) {
                  child.proc.send({
                    tenant,
                    branch,
                    ref: child.ref,
                    id: 'card-' + child.ref,
                    kind: 'card',
                    amount: 60000,
                    revision: 1,
                  });
                }
            });
            proc.once('exit', (code) =>
              code === 0 && response ? resolve(response) : reject(new Error('register failed')),
            );
          }),
      ),
    );
    assert.notEqual(attempts[0].pid, attempts[1].pid);
    const winners = attempts.filter((r) => r.won);
    assert.equal(winners.length, 1);
    const id = winners[0].id;
    db = ledger(file);
    try {
      const report = { tenant, branch, ref: 'order-1', id, kind: 'card', currency: 'ILS', amount: 60000, posted: true };
      assert.equal(db.resolve(tenant, sale, id, 'unknown'), true);
      for (const invalid of [
        { posted: false, httpStatus: 404 },
        { posted: 'true' },
        { id: 'other' },
        { kind: 'cash' },
        { branch: 'south' },
        { amount: 59999 },
        { currency: 'USD' },
      ]) {
        assert.equal(db.reconcile({ ...report, ...invalid }), false);
      }
      assert.equal(db.current(tenant, sale).paid, 40000);
      for (const kind of ['cash', 'card'])
        assert.equal(db.claim({ ...cash, kind, id: 'retry-' + kind, revision: 1 }), false);
      assert.equal(db.reconcile(report), true);
      assert.equal(db.reconcile({ ...report, ref: 'draft-1' }), true);
      assert.equal(db.current(tenant, sale).paid, 100000);
      assert.equal(db.current(tenant, sale).revision, 2);
    } finally {
      db.close();
      unlinkSync(file);
      rmdirSync(dir);
    }
  });
}
