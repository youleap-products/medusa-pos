// Local experiment only. Neither the React Native build nor a Medusa route imports this.
// Use a single canonical sale key across draft, order and all its payments.
// In production the server must derive tenant, key, balance, version and permissions.
const { DatabaseSync } = require('node:sqlite');

function ledger(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS sales (
      tenant TEXT NOT NULL, sale TEXT NOT NULL, total INTEGER NOT NULL CHECK(total > 0),
      paid INTEGER NOT NULL DEFAULT 0 CHECK(paid BETWEEN 0 AND total),
      revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(tenant, sale)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS aliases (
      tenant TEXT NOT NULL, branch TEXT NOT NULL, ref TEXT NOT NULL, sale TEXT NOT NULL,
      PRIMARY KEY(tenant,branch,ref), FOREIGN KEY(tenant,sale) REFERENCES sales(tenant,sale)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS attempts (
      tenant TEXT NOT NULL, sale TEXT NOT NULL, id TEXT NOT NULL, original TEXT,
      kind TEXT NOT NULL CHECK(kind IN ('cash','card','void')),
      amount INTEGER NOT NULL CHECK(amount > 0), revision INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','approved','declined')),
      PRIMARY KEY(tenant, id), FOREIGN KEY(tenant, sale) REFERENCES sales(tenant, sale)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_in_flight ON attempts(tenant,sale)
      WHERE state IN ('pending','unknown');
    CREATE UNIQUE INDEX IF NOT EXISTS one_void ON attempts(tenant,original)
      WHERE kind='void' AND state='approved';
  `);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      db.exec('COMMIT');
      return value;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  const current = (tenant, sale) => db.prepare('SELECT * FROM sales WHERE tenant=? AND sale=?').get(tenant, sale);
  const attempt = (tenant, id) => db.prepare('SELECT * FROM attempts WHERE tenant=? AND id=?').get(tenant, id);
  return {
    close: () => db.close(),
    current,
    attempt,
    seed(tenant, sale, total) {
      db.prepare('INSERT INTO sales(tenant,sale,total) VALUES(?,?,?)').run(tenant, sale, total);
    },
    // Only trusted setup or draft conversion may bind an alias. No rebinding.
    link(tenant, branch, ref, sale) {
      db.prepare('INSERT INTO aliases(tenant,branch,ref,sale) VALUES(?,?,?,?)').run(tenant, branch, ref, sale);
    },
    find(tenant, branch, ref) {
      return db.prepare('SELECT sale FROM aliases WHERE tenant=? AND branch=? AND ref=?').get(tenant, branch, ref)
        ?.sale;
    },
    // Commit this write BEFORE any provider call. A lost claim response stays pending.
    // No age-based unlock. Replays and other tenders are denied with no dispatch.
    claim({ tenant, sale, id, kind, amount, revision, original = null }) {
      if (
        ![tenant, sale, id].every((x) => typeof x === 'string' && x.trim()) ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        !Number.isSafeInteger(revision)
      )
        return false;
      return transaction(() => {
        const s = current(tenant, sale);
        if (!s || s.revision !== revision || attempt(tenant, id)) return false;
        if (
          db
            .prepare("SELECT 1 FROM attempts WHERE tenant=? AND sale=? AND state IN ('pending','unknown')")
            .get(tenant, sale)
        )
          return false;
        if (kind === 'void') {
          const source = original && attempt(tenant, original);
          if (
            !source ||
            source.sale !== sale ||
            source.kind !== 'card' ||
            source.state !== 'approved' ||
            source.amount !== amount ||
            db
              .prepare("SELECT 1 FROM attempts WHERE tenant=? AND original=? AND state='approved'")
              .get(tenant, original)
          )
            return false;
        } else if (!['card', 'cash'].includes(kind) || original !== null || amount > s.total - s.paid) {
          return false;
        }
        db.prepare('INSERT INTO attempts(tenant,sale,id,kind,amount,revision,original) VALUES(?,?,?,?,?,?,?)').run(
          tenant,
          sale,
          id,
          kind,
          amount,
          revision,
          original,
        );
        return true;
      });
    },
    // Narrow synthetic fixture for a lost/404 response. Only an authenticated,
    // matching record can clear the hold. This is not a provider response parser.
    reconcile({ tenant, branch, ref, id, amount, kind, currency, posted }) {
      const sale = this.find(tenant, branch, ref);
      const a = attempt(tenant, id);
      if (
        !sale ||
        !a ||
        a.sale !== sale ||
        a.amount !== amount ||
        a.kind !== kind ||
        currency !== 'ILS' ||
        posted !== true
      )
        return false;
      return this.resolve(tenant, sale, id, 'approved');
    },
    // Simulate a trusted reconciliation worker. Never accept a client assertion of settlement.
    resolve(tenant, sale, id, state) {
      if (!['unknown', 'approved', 'declined'].includes(state)) return false;
      return transaction(() => {
        const a = attempt(tenant, id);
        if (!a || a.sale !== sale) return false;
        if (a.state === state) return true;
        if (!['pending', 'unknown'].includes(a.state)) return false;
        db.prepare('UPDATE attempts SET state=? WHERE tenant=? AND id=?').run(state, tenant, id);
        if (state !== 'unknown') {
          const delta = state === 'declined' ? 0 : a.kind === 'void' ? -a.amount : a.amount;
          const updated = db
            .prepare('UPDATE sales SET paid=paid+?, revision=revision+1 WHERE tenant=? AND sale=? AND revision=?')
            .run(delta, tenant, sale, a.revision);
          if (updated.changes !== 1) throw new Error('Stale settlement');
        }
        return true;
      });
    },
  };
}

module.exports = { ledger };
