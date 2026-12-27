'use strict'
// Worker identity and permissions. Requests go straight to the server and engine, not through a screen.
const assert = require('node:assert/strict')
const path = require('node:path')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const L = require('./lib.cjs')
const { check, gap, START, DAY } = L
const { createEngine } = L.offline('engine.cjs')

const HTTP = { environment: 'Linux Node, real HTTP server and shift ledger', network: 'local loopback' }
const OFFLINE = { environment: 'Linux Node, disposable SQLite', network: 'not used' }
const load = file => import(pathToFileURL(path.join(L.SOURCE, 'demo', file)))

async function branch(t) {
  const [{ createCashierServer }, { createShiftAuth }, { createShiftLedger }] =
    await Promise.all(['cashier-server.mjs', 'shift-auth.mjs', 'shift-ledger.mjs'].map(load))
  const b = { now: 1000 }
  const auth = createShiftAuth({ now: () => b.now })
  const ledger = createShiftLedger(path.join(L.tempDir(t), 'shift.sqlite'))
  const server = createCashierServer({ run: () => ({ state: 'ready' }),
    register: { auth, shift: input => input.action === 'status' ? ledger.view() : ledger.run(input) } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); ledger.close() })
  const origin = 'http://127.0.0.1:' + server.address().port
  b.pins = auth.pins
  b.ledger = ledger
  b.send = async (body, pin, approval) => {
    const reply = await fetch(origin + '/shift', { method: 'POST', body: JSON.stringify(body), headers: {
      origin, 'content-type': 'application/json', 'x-pos-demo': 'cashier',
      ...(pin && { 'x-cashier-pin': pin }), ...(approval && { 'x-manager-pin': approval }) } })
    return { status: reply.status, body: await reply.json() }
  }
  return b
}
const wrongPin = pins => ['00000000', '11111111', '22222222', '33333333'].find(pin => !Object.values(pins).includes(pin))

check({
  id: 'EMP-02.1', scenario: 'POS-EMP-02', ...HTTP,
  expected: 'only the cashier of this branch can act, and a refused request leaves no trace in the shift journal',
}, async t => {
  const b = await branch(t)
  const open = { action: 'open', opening: 1000 }
  const refused = { 'no PIN': undefined, 'wrong PIN': wrongPin(b.pins), 'manager PIN as cashier': b.pins.manager, 'manager of another branch': b.pins.south }
  for (const [who, pin] of Object.entries(refused)) assert.equal((await b.send(open, pin)).status, 403, who)
  assert.equal(b.ledger.view().state, 'new')
  assert.equal((await b.send(open, b.pins.cashier)).status, 200)
  assert.equal(b.ledger.view().state, 'open')
  return Object.keys(refused).join(', ') + ': all refused with 403. The branch cashier opened the shift'
})

check({
  id: 'EMP-02.2', scenario: 'POS-EMP-02', ...HTTP,
  expected: 'five wrong PINs lock that worker for 30 seconds, without locking the manager',
}, async t => {
  const b = await branch(t)
  await b.send({ action: 'open', opening: 1000 }, b.pins.cashier)
  for (let i = 0; i < 5; i++) assert.equal((await b.send({ action: 'status' }, wrongPin(b.pins))).status, 403)
  assert.equal((await b.send({ action: 'status' }, b.pins.cashier)).status, 403, 'the right PIN during the lock')
  b.now += 29_999
  assert.equal((await b.send({ action: 'status' }, b.pins.cashier)).status, 403)
  b.now += 1
  const move = { action: 'in', amount: 100, id: 'move-1', reason: 'Synthetic' }
  assert.equal((await b.send(move, b.pins.cashier, b.pins.manager)).status, 200)
  return 'The right PIN was refused until 30 seconds passed. The manager could approve right after'
})

check({
  id: 'EMP-05.1', scenario: 'POS-EMP-05', ...HTTP,
  expected: 'a manager approval covers one action with one amount, and the journal names both people',
}, async t => {
  const b = await branch(t)
  await b.send({ action: 'open', opening: 1000 }, b.pins.cashier)
  const move = { action: 'out', amount: 300, id: 'move-1', reason: 'Synthetic' }
  for (const approval of [undefined, b.pins.cashier, b.pins.south, wrongPin(b.pins)])
    assert.equal((await b.send(move, b.pins.cashier, approval)).status, 403)
  assert.equal(b.ledger.view().report.expectedCash, 1000)
  assert.equal((await b.send(move, b.pins.cashier, b.pins.manager)).status, 200)
  assert.equal((await b.send(move, b.pins.cashier, b.pins.manager)).status, 200)
  assert.notEqual((await b.send({ ...move, amount: 400 }, b.pins.cashier, b.pins.manager)).status, 200)
  assert.equal((await b.send({ ...move, id: 'move-2' }, b.pins.cashier)).status, 403)
  const { report, audit } = b.ledger.view()
  assert.equal(report.expectedCash, 700)
  const moves = audit.filter(e => e.kind === 'out')
  assert.equal(moves.length, 1)
  assert.equal(moves[0].operatorId, 'cashier-north')
  assert.equal(moves[0].approverId, 'manager-north')
  assert.ok(!Object.values(b.pins).some(pin => JSON.stringify(audit).includes(pin)))
  return 'Drawer 1,000 to 700 once. A changed amount and a second action without approval were refused. No PIN in the journal'
})

check({
  id: 'EMP-04.2', scenario: 'POS-EMP-04', ...OFFLINE,
  expected: 'a new worker takes over only after the shift is closed, and each sale stays with the worker who made it',
}, async t => {
  const db = L.openPlain(path.join(L.tempDir(t), 'register.sqlite'))
  const engine = createEngine(db, { now: () => START })
  t.after(() => engine.close())
  await engine.init()
  await engine.provision(L.snapshot())
  await engine.unlock('qa-grant')
  await engine.openShift(0)
  await L.sell(engine, '729000100001')
  const next = L.snapshot({ cursor: 'c2', baseCursor: 'c1', grant: { operatorId: 'second', role: 'cashier', grantId: 'second-grant', validUntil: START + DAY } })
  assert.equal(await L.code(engine.applySnapshot(next)), 'OPERATOR_CONFLICT')
  await engine.closeShift(25000)
  await engine.applySnapshot(next)
  assert.equal(await L.code(engine.unlock('qa-grant')), 'UNLOCK_DENIED')
  await engine.unlock('second-grant')
  await engine.openShift(0)
  await L.sell(engine, '729000100002')
  const sales = await db.all('SELECT operator_id AS who FROM offline_sale ORDER BY rowid')
  assert.deepEqual(sales.map(sale => sale.who), ['qa-cashier', 'second'])
  return 'Refused during the shift, accepted after closing. The previous grant stopped working and both sales kept their worker'
})

check({
  id: 'EMP-01.1', scenario: 'POS-EMP-01', ...OFFLINE,
  expected: 'a register works only after assignment and refuses data meant for another register, branch or tenant',
}, async t => {
  const db = L.openPlain(path.join(L.tempDir(t), 'register.sqlite'))
  const engine = createEngine(db, { now: () => START })
  t.after(() => engine.close())
  await engine.init()
  const before = await L.code(engine.unlock('qa-grant'))
  assert.ok(before, 'an unassigned register unlocked')
  await engine.provision(L.snapshot())
  const errors = {}
  for (const change of [{ deviceId: 'other' }, { branchId: 'other' }, { tenantId: 'other' }, { installationEpoch: 'other' }]) {
    const [field] = Object.keys(change)
    errors[field] = await L.code(engine.applySnapshot(L.snapshot({ cursor: 'c2', baseCursor: 'c1', ...change })))
    assert.ok(errors[field], field + ' was accepted')
    assert.ok(await L.code(engine.provision(L.snapshot(change))), field + ' was assigned over the first register')
  }
  return `Unassigned: ${before}. Foreign data: ${[...new Set(Object.values(errors))].join(', ')}. One-time assignment codes do not exist in the code yet and were not tested`
})
