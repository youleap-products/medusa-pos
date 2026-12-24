// Local integration adapter for a synthetic pilot database on one host.
// No terminal dispatch, network listener or production credential belongs here.
import { DatabaseSync } from 'node:sqlite';
import { createPilotStore } from '../../utils/payment/pilotLedger.ts';

export function openPilotLedger(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS pilot_attempt (
      seq INTEGER PRIMARY KEY,
      attempt_id TEXT UNIQUE NOT NULL,
      order_id TEXT NOT NULL,
      request TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('pending','unknown','approved','declined'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pilot_by_order ON pilot_attempt(order_id,seq);
  `);
  const read = db.prepare('SELECT * FROM pilot_attempt WHERE order_id=? ORDER BY seq');
  const add = db.prepare("INSERT INTO pilot_attempt(attempt_id,order_id,request,outcome) VALUES(?,?,?,'pending')");
  const update = db.prepare('UPDATE pilot_attempt SET outcome=? WHERE order_id=? AND attempt_id=?');

  // Use the same validation, allocation and replay rules as the UI. Read only one order.
  function restore(orderId) {
    const store = createPilotStore();
    for (const row of read.all(orderId)) {
      const request = JSON.parse(row.request);
      if (request.orderId !== orderId || request.attemptId !== row.attempt_id) throw Error('Invalid pilot entry');
      store.begin(request);
      if (row.outcome !== 'pending') store.resolve(orderId, row.attempt_id, row.outcome);
    }
    return store;
  }
  function write(orderId, operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation(restore(orderId));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    begin(input) {
      // Persist only the fields covered by the pilot contract.
      const { orderId, registerId, attemptId, totalAgorot, method, amountAgorot, kind, originalId } = input;
      const request = { orderId, registerId, attemptId, totalAgorot, method, amountAgorot, kind, originalId };
      return write(orderId, store => {
        const claim = store.begin(request);
        if (claim.acquired) add.run(attemptId, orderId, JSON.stringify(request));
        return claim;
      });
    },
    resolve(orderId, attemptId, outcome) {
      return write(orderId, store => {
        const result = store.resolve(orderId, attemptId, outcome);
        if (update.run(outcome, orderId, attemptId).changes !== 1) throw Error('Missing pilot attempt');
        return result;
      });
    },
    snapshot: orderId => restore(orderId).snapshot(orderId),
    close: () => db.close(),
  };
}
