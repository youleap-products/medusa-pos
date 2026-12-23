// One synthetic client per process. This helper has no network or terminal access.
const { ledger } = require('./claims.cjs');
const db = ledger(process.argv[2]);
process.on('message', ({ tenant, branch, ref, id, kind, amount, revision }) => {
  const sale = db.find(tenant, branch, ref);
  const won = !!sale && db.claim({ tenant, sale, id, kind, amount, revision });
  db.close();
  process.send({ pid: process.pid, won, id }, () => process.disconnect());
});
process.send('ready');
