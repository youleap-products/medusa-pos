'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const L = require('./lib.cjs')
const { check, gap, blocked, START, DAY } = L
const { createEngine } = L.offline('engine.cjs')
const { createSyncWorker } = L.offline('sync.cjs')
const { openReceiver } = L.offline('sync-fixture.cjs')

const WORKER = path.join(__dirname, 'offline-worker.cjs')
const PLAIN = 'Linux Node, disposable SQLite'
const CIPHER = 'Linux Node, native SQLCipher'
const LOCAL = { environment: PLAIN, network: 'not used' }

async function register(t, { file, snapshot = L.snapshot(), opening = 0 } = {}) {
  file ??= path.join(L.tempDir(t), 'register.sqlite')
  const r = { file, time: START }
  r.open = async () => {
    r.db = L.openPlain(file)
    r.engine = createEngine(r.db, { now: () => r.time })
    await r.engine.init()
  }
  r.restart = async () => {
    await r.engine.close()
    await r.open()
    return r.engine.unlock(snapshot.grant.grantId)
  }
  await r.open()
  await r.engine.provision(snapshot)
  await r.engine.unlock(snapshot.grant.grantId)
  if (opening !== null) await r.engine.openShift(opening)
  t.after(() => r.engine.close().catch(() => {}))
  return r
}
const scopeOf = s => ({ tenantId: s.tenantId, deviceId: s.deviceId, branchId: s.branchId, installationEpoch: s.installationEpoch })

function runWorker(key, args, command = [process.execPath]) {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], [...command.slice(1), WORKER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    child.on('error', reject)
    child.on('close', (exit, signal) => {
      const line = out.trim().split('\n').pop()
      resolve({ exit, signal, err: err.trim().slice(-300), data: line ? JSON.parse(line) : null })
    })
    child.stdin.end(key.toString('hex'))
  })
}
async function enrolled(t, dir, key, name = 'register.sqlite') {
  const openEncryptedDb = L.requireCipher()
  const file = path.join(dir, name)
  const db = await openEncryptedDb(file, key, { create: true })
  const engine = createEngine(db, { now: () => START })
  await engine.init()
  await engine.provision(L.snapshot())
  return { file, engine, openEncryptedDb }
}
const canUnshare = flags => spawnSync('unshare', [...flags, 'true']).status === 0

check({
  id: 'OFF-01.1', scenario: 'POS-OFF-01', environment: CIPHER, network: 'kernel network namespace without interfaces',
  expected: 'an assigned register starts, unlocks, sells for cash and recovers with no WAN or DNS',
}, async t => {
  if (!canUnshare(['-rn'])) blocked('Network namespaces are not available on this machine')
  const dir = L.tempDir(t), key = randomBytes(32)
  const { file, engine } = await enrolled(t, dir, key)
  await engine.close()
  const { exit, err, data } = await runWorker(key, ['isolated', file], ['unshare', '-rn', process.execPath])
  assert.equal(exit, 0, err)
  assert.notEqual(data.probes.dns, 'resolved')
  assert.notEqual(data.probes.wan, 'connected')
  assert.equal(data.total, 50000)
  assert.equal(data.document, 'synthetic')
  assert.equal(data.recovered, true)
  assert.equal(data.drawer, 60000)
  assert.equal(data.pending, 1)
  assert.ok(L.same(data.effects, 1), JSON.stringify(data.effects))
  return `DNS ${data.probes.dns}, WAN ${data.probes.wan}. Sale of 500.00 recovered once, drawer 600.00, one pending event`
})

for (const [name, lose] of [['before the receiver stores the sale', 'before'], ['after the receiver stores the sale', 'after'],
  ['after the reply arrives and before it is saved locally', 'local']]) {
  check({
    id: 'OFF-02.' + lose, scenario: 'POS-OFF-02', ...LOCAL, network: 'simulated transport',
    expected: `connection lost ${name}: one order, tender and document, two units, after both sides restart`,
  }, async t => {
    const dir = L.tempDir(t), snap = L.snapshot()
    const r = await register(t, { file: path.join(dir, 'register.sqlite'), snapshot: snap })
    const remote = path.join(dir, 'receiver.sqlite')
    let receiver = openReceiver(remote, scopeOf(snap))
    await L.sell(r.engine, '729000100001', 2)
    let sent = 0
    const attempt = drop => createSyncWorker({
      engine: drop === 'local' ? { ...r.engine, acknowledge: async () => { throw Error('PROCESS_LOST') } } : r.engine,
      now: () => r.time, transport: { upload: async event => {
        sent++
        if (drop === 'before') throw Error('LOST')
        const reply = receiver.receive(event)
        if (drop === 'after') throw Error('LOST')
        return reply
      } } })
    await attempt(lose).runOnce()
    assert.equal((await r.engine.state()).pendingCount, 1)
    receiver.close()
    r.time += 60000
    await r.restart()
    receiver = openReceiver(remote, scopeOf(snap))
    t.after(() => receiver.close())
    await attempt(null).runOnce()
    const totals = receiver.totals(), state = await r.engine.state()
    assert.equal(sent, 2)
    assert.deepEqual([totals.orders, totals.tenders, totals.documents, totals.stockMovements, totals.qtyIssued, totals.soldAgorot], [1, 1, 1, 1, 2, 50000])
    assert.equal(state.pendingCount, 0)
    assert.ok(L.same(await L.effects(r.db), 1))
    return 'Two deliveries, one order, one tender, one document, two units, queue empty'
  })
}

check({
  id: 'OFF-03.1', scenario: 'POS-OFF-03', environment: CIPHER, network: 'not used', options: { timeout: 120000 },
  expected: 'SIGKILL before every SQL statement of prepare and commit, and right after commit, leaves zero or one complete sale, and recovery makes it exactly one',
}, async t => {
  const dir = L.tempDir(t), key = randomBytes(32)
  const { file, engine, openEncryptedDb } = await enrolled(t, dir, key)
  await engine.unlock('qa-grant')
  await engine.openShift(0)
  await engine.scan('729000100001')
  await engine.scan('729000100001')
  await engine.close()
  const probe = path.join(dir, 'count.sqlite')
  fs.copyFileSync(file, probe)
  const { statements } = (await runWorker(key, ['crash', probe, '0'])).data
  assert.ok(statements > 20)
  const outcomes = { none: 0, prepared: 0, complete: 0 }
  async function boundary(n) {
    const copy = path.join(dir, `crash-${n}.sqlite`)
    fs.copyFileSync(file, copy)
    const result = await runWorker(key, ['crash', copy, String(n)])
    assert.equal(result.signal, 'SIGKILL', `statement ${n}: ${result.err}`)
    const db = await openEncryptedDb(copy, key)
    const restored = createEngine(db, { now: () => START + 2000 })
    await restored.init()
    try {
      const state = await restored.unlock('qa-grant'), counts = await L.effects(db)
      const complete = L.same(counts, 1)
      assert.ok(complete || L.same(counts, 0), `partial sale before statement ${n}: ${JSON.stringify(counts)}`)
      if (complete) outcomes.complete++
      else {
        assert.equal(state.cart.totalAgorot, 50000, `basket lost before statement ${n}`)
        outcomes[state.pendingCash ? 'prepared' : 'none']++
        const input = L.tender(state.cart)
        await restored.prepareCash(input)
        await restored.commitCash(input)
      }
      assert.ok(L.same(await L.effects(db), 1))
      assert.equal((await restored.state()).shift.expectedCashAgorot, 50000)
    } finally { await restored.close() }
  }
  const queue = Array.from({ length: statements + 1 }, (_, i) => i + 1) // the last point is right after commit
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await boundary(queue.shift()) }))
  assert.equal(outcomes.complete, 1)
  return `${statements + 1} crash points: ${outcomes.none} before preparation, ${outcomes.prepared} with a prepared attempt, ${outcomes.complete} already complete. One sale in every case`
})

check({
  id: 'OFF-05.1', scenario: 'POS-OFF-05', ...LOCAL, expected: 'a snapshot that fails halfway keeps the previous catalog, prices and cursor',
}, async t => {
  const r = await register(t)
  const next = L.snapshot({ version: 'v2', cursor: 'c2', baseCursor: 'c1',
    variants: Array.from({ length: 50 }, (_, i) => ({ id: 'new-' + i, barcode: '88' + i, name: 'New ' + i, unitAgorot: 100, quota: 1 })) })
  const run = r.db.run
  let inserted = 0
  r.db.run = async (sql, args) => {
    if (sql.startsWith('INSERT INTO offline_variant') && ++inserted === 25) throw Error('CONNECTION_LOST')
    return run(sql, args)
  }
  assert.equal(await L.code(r.engine.applySnapshot(next)), 'CONNECTION_LOST')
  r.db.run = run
  const state = await r.restart()
  assert.deepEqual([state.snapshotVersion, state.cursor, state.catalog.map(v => v.id)], ['v1', 'c1', ['item-1', 'item-2']])
  await r.engine.applySnapshot(next)
  assert.equal((await r.engine.state()).cursor, 'c2')
  return 'Failed after 24 of 50 variants. Version v1 stayed active after restart and the full retry was accepted'
})

check({
  id: 'OFF-05.2', scenario: 'POS-OFF-05', ...LOCAL, network: 'simulated transport',
  expected: 'two registers with one unit left: only the register holding the allocation can sell it',
}, async t => {
  const dir = L.tempDir(t), file = path.join(dir, 'receiver.sqlite')
  const variant = { id: 'last-unit', barcode: '729000100009', name: 'Last unit', unitAgorot: 10000 }
  const registers = await Promise.all([1, 0].map((quota, i) => register(t, {
    file: path.join(dir, `register-${i}.sqlite`), snapshot: L.snapshot({ deviceId: 'qa-register-' + (i + 1), variants: [{ ...variant, quota }] }) })))
  const codes = await Promise.all(registers.map(r => L.code(L.sell(r.engine, variant.barcode))))
  assert.deepEqual(codes, [null, 'QUOTA_EXCEEDED'])
  assert.equal(await L.code(registers[0].engine.scan(variant.barcode)), 'QUOTA_EXCEEDED')
  const receiver = openReceiver(file, scopeOf(L.snapshot()))
  t.after(() => receiver.close())
  for (const event of await registers[0].engine.pendingEvents()) receiver.receive(event)
  assert.equal(receiver.totals().qtyIssued, 1)
  return 'One unit sold. The second register and a second sale on the first were refused. Allocation by a real Medusa was not tested'
})

check({
  id: 'OFF-05.3', scenario: 'POS-OFF-05', ...LOCAL, expected: 'the cashier can find every catalog item by name while offline',
}, async t => {
  const variants = Array.from({ length: 1000 }, (_, i) => ({ id: 'item-' + String(i).padStart(4, '0'), barcode: '7290' + String(i).padStart(6, '0'), name: 'Synthetic ' + i, unitAgorot: 100, quota: 5 }))
  const r = await register(t, { snapshot: L.snapshot({ variants }) })
  const { catalog } = await r.engine.state()
  await r.engine.scan(variants[999].barcode)
  const searchable = catalog.length
  if (searchable < variants.length)
    gap(`The screen receives ${searchable} of ${variants.length} items and filters only those. Item 1000 sells by exact barcode and cannot be found by name`)
  return 'All items reach the search'
})

check({
  id: 'OFF-07.1', scenario: 'POS-OFF-07', environment: CIPHER, network: 'not used', options: { timeout: 90000 },
  expected: 'a full disk never leaves a partial sale, and selling resumes once space is free',
}, async t => {
  L.requireCipher()
  if (!canUnshare(['-rm'])) blocked('Mount namespaces are not available on this machine')
  const dir = L.tempDir(t)
  const script = 'mount -t tmpfs -o size=1536k tmpfs "$1" && shift && exec "$@"'
  const { exit, err, data } = await runWorker(randomBytes(32), ['full', path.join(dir, 'register.sqlite'), path.join(dir, 'ballast')],
    ['unshare', '-rm', 'bash', '-c', script, 'mount', dir, process.execPath])
  assert.equal(exit, 0, err)
  assert.ok(data.error && data.sold > 0 && data.sold < 5000, JSON.stringify(data))
  assert.match(data.error, /FULL|IOERR/)
  assert.ok(L.same(data.before, data.sold), JSON.stringify(data))
  assert.ok(L.same(data.after, data.sold + 1), JSON.stringify(data))
  assert.equal(data.drawer, (data.sold + 1) * 100)
  assert.equal(data.integrity, 'ok')
  return `${data.sold} sales stored, then "${data.error}". No partial records, database intact, next sale stored after space was freed`
})

check({
  id: 'OFF-07.2', scenario: 'POS-OFF-07', ...LOCAL, network: 'simulated transport', options: { timeout: 170000 },
  expected: '10,000 pending events: the register stays responsive, one bad event is isolated and the rest are stored once',
}, async t => {
  const { canonicalDigest, canonicalJSON } = L.offline('engine.cjs')
  const TOTAL = 10000, BAD = 5000
  const snap = L.snapshot({ variants: Array.from({ length: 500 }, (_, i) => ({ id: 'item-' + i, barcode: '7' + String(i).padStart(6, '0'), name: 'Synthetic ' + i, unitAgorot: 100, quota: 1000 })) })
  const r = await register(t, { snapshot: snap })
  // The engine creates the first sale. The rest are bulk loaded in exactly the same record format.
  await L.sell(r.engine, '7000000')
  const n = r.db.native
  const [first] = await r.engine.pendingEvents()
  const cart = n.prepare('SELECT * FROM offline_cart WHERE id=?').get(first.payload.cartId)
  const insert = (table, values) => n.prepare(`INSERT INTO ${table} VALUES(${values.map(() => '?').join(',')})`).run(...values)
  n.exec('BEGIN')
  for (let sequence = 2; sequence <= TOTAL; sequence++) {
    const id = 'load-' + sequence, item = 'item-' + (sequence % 500), p = structuredClone(first.payload)
    Object.assign(p, { localSaleId: id, cartId: id + '-cart' })
    p.tender.id = id + ':cash'; p.document.id = id + ':document'
    p.lines[0].variantId = item
    p.stockMovements = [{ id: id + ':stock:0', variantId: item, quantity: 1 }]
    if (sequence === BAD) p.lines[0].lineAgorot += 1
    const digest = canonicalDigest(p)
    insert('offline_cart', [p.cartId, ...Object.values(cart).slice(1)])
    insert('offline_sale', [id, p.cartId, p.shiftId, p.operatorId, p.occurredAt, 100, canonicalJSON(p)])
    insert('offline_shift_entry', [id, p.shiftId, 100])
    insert('offline_tender', [p.tender.id, id, canonicalJSON(p.tender)])
    insert('offline_document', [p.document.id, id, canonicalJSON(p.document)])
    insert('offline_stock_movement', [id + ':stock:0', id, item, 1, 0])
    insert('offline_outbox', [id + ':sale', id, sequence, digest,
      canonicalJSON({ ...first, eventId: id + ':sale', localSaleId: id, sequence, digest, payload: p }), p.occurredAt, 'pending', null])
  }
  n.exec(`UPDATE offline_meta SET next_sequence=${TOTAL + 1}; COMMIT`)
  await r.restart()
  const receiver = openReceiver(':memory:', scopeOf(snap))
  t.after(() => receiver.close())
  const worker = createSyncWorker({ engine: r.engine, now: () => r.time, batchLimit: 100, 
    // Yield between uploads as a real connection would, so the cashier competes with the sync worker.
    transport: { upload: async e => { await new Promise(setImmediate); return receiver.receive(e) } } })
  const scans = [], commits = []
  let live = 0, draining = true
  const cashier = (async () => {
    while (draining) {
      const from = performance.now()
      const { cart: open } = await r.engine.scan('7000001')
      scans.push(performance.now() - from)
      if (live < 20) {
        await r.engine.prepareCash(L.tender(open))
        const pay = performance.now()
        await r.engine.commitCash(L.tender(open))
        commits.push(performance.now() - pay)
        live++
      } else await r.engine.remove('item-1')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  })()
  const started = performance.now()
  let quarantined = 0
  do {
    await worker.runOnce()
    quarantined += worker.status().quarantinedThisRun
    assert.equal(worker.status().lastError, null)
  } while (worker.status().pendingCount)
  draining = false
  await cashier
  while ((await r.engine.pendingEvents(1)).length) await worker.runOnce()
  const seconds = Math.round((performance.now() - started) / 1000), totals = receiver.totals(), state = await r.engine.state()
  assert.equal(quarantined, 1)
  assert.equal(totals.orders, TOTAL + live - 1)
  assert.equal(totals.observed.length, TOTAL + live)
  assert.deepEqual([state.pendingCount, state.reviewCount], [1, 1])
  assert.equal(state.shift.cashSalesAgorot, (TOTAL + live) * 100)
  assert.ok(scans.length >= 100 && commits.length === 20, `too few latency samples: ${scans.length}, ${commits.length}`)
  const scan = L.p95(scans), commit = L.p95(commits)
  const summary = `${TOTAL} events synced in ${seconds}s, one isolated for review, ${live} live sales meanwhile. p95 scan ${scan}ms (${scans.length} samples), commit ${commit}ms (${commits.length} samples)`
  if (scan > 50 || commit > 100) gap(summary + '. Above the 50ms and 100ms engine targets')
  return summary
})

check({
  id: 'OFF-07.3', scenario: 'POS-OFF-07', ...LOCAL,
  expected: 'opening a database from an incompatible version is refused at startup, before the cashier can take money',
}, async t => {
  const r = await register(t)
  await L.sell(r.engine, '729000100001')
  await r.engine.close()
  const db = L.openPlain(r.file)
  await db.exec('ALTER TABLE offline_cash_attempt RENAME COLUMN received_agorot TO tendered_agorot')
  await db.close()
  await r.open()
  const { user_version: version } = await r.db.get('PRAGMA user_version')
  const unlocked = await L.code(r.engine.unlock('qa-grant'))
  if (unlocked === null) {
    const { cart } = await r.engine.scan('729000100001')
    const failure = await L.code((async () => {
      await r.engine.prepareCash(L.tender(cart))
      await r.engine.commitCash(L.tender(cart))
    })())
    gap(`Startup and unlock succeeded with a changed schema (user_version ${version}). ${failure ? `The first failure came during payment: ${failure}` : 'No failure was reported'}. The engine has no schema version or migration`)
  }
  return 'Refused at startup: ' + unlocked
})

check({
  id: 'EMP-03.1', scenario: 'POS-EMP-03', ...LOCAL,
  expected: 'an expired grant blocks a new sale, and renewing it completes a cash attempt that was already prepared',
}, async t => {
  const grant = { operatorId: 'qa-cashier', role: 'cashier', grantId: 'qa-grant', validUntil: START + 1000 }
  const r = await register(t, { snapshot: L.snapshot({ grant }) })
  const { cart } = await r.engine.scan('729000100001')
  await r.engine.prepareCash(L.tender(cart))
  r.time = START + 1000
  assert.equal(await L.code(r.engine.commitCash(L.tender(cart))), 'GRANT_EXPIRED')
  assert.equal(await L.code(r.engine.scan('729000100001')), 'GRANT_EXPIRED')
  await r.engine.applySnapshot(L.snapshot({ cursor: 'c2', baseCursor: 'c1', grant: { ...grant, grantId: 'renewed', validUntil: START + DAY } }))
  assert.equal(await L.code(r.engine.unlock('qa-grant')), 'UNLOCK_DENIED')
  await r.engine.unlock('renewed')
  await r.engine.commitCash(L.tender(cart))
  assert.ok(L.same(await L.effects(r.db), 1))
  return 'Blocked at expiry. After renewal the original attempt was stored once'
})

check({
  id: 'EMP-03.2', scenario: 'POS-EMP-03', ...LOCAL, expected: 'a worker who was not approved for this register cannot unlock it offline',
}, async t => {
  const r = await register(t)
  await r.restart()
  assert.equal(await L.code(r.engine.unlock('another-worker')), 'UNLOCK_DENIED')
  assert.equal(await L.code(r.engine.scan('729000100001')), 'LOCKED')
  await r.engine.unlock('qa-grant')
  return 'Refused, and the failed attempt also locked the open session. The approved worker could unlock again'
})

check({
  id: 'EMP-03.3', scenario: 'POS-EMP-03', environment: 'Linux Node, real IPC handlers with window doubles', network: 'not used',
  expected: 'the desktop register opens only after the worker identifies with a personal PIN',
}, async t => {
  const { registerOfflineIpc, CHANNELS } = L.offline('ipc.cjs')
  const r = await register(t)
  await r.engine.close()
  await r.open()
  const url = 'file:///qa/index.html', frame = { url }, handlers = new Map()
  const webContents = { mainFrame: frame, getURL: () => url, isDestroyed: () => false }
  registerOfflineIpc({ ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), removeHandler() {} },
    webContents, engine: r.engine, expectedUrl: url, grantId: 'qa-grant' })
  const unlock = (...args) => handlers.get(CHANNELS.unlock)({ sender: webContents, senderFrame: frame }, ...args)
  const withoutPin = await unlock(), withPin = await unlock('1234')
  if (withoutPin.ok) gap(`Unlock succeeded without any identification, and a call that carries a PIN returned ${withPin.error}. The grant comes from the main process`)
  return 'Unlock without a PIN returned ' + withoutPin.error
})

check({
  id: 'EMP-04.1', scenario: 'POS-EMP-04', ...LOCAL, network: 'simulated transport',
  expected: 'when the network returns, a revoked worker is stopped before the next sale',
}, async t => {
  const r = await register(t)
  await L.sell(r.engine, '729000100001')
  const denied = async () => ({ status: 'unauthorized' })
  const worker = createSyncWorker({ engine: r.engine, now: () => r.time, transport: { upload: denied, pull: denied } })
  assert.equal((await worker.runOnce()).phase, 'authorization_paused')
  const sale = await L.code(L.sell(r.engine, '729000100001'))
  const refresh = extra => L.code(r.engine.applySnapshot(L.snapshot({ cursor: 'c2', baseCursor: 'c1', ...extra })))
  const expired = await refresh({ grant: { operatorId: 'qa-cashier', role: 'cashier', grantId: 'qa-grant', validUntil: START } })
  const replaced = await refresh({ grant: { operatorId: 'other', role: 'cashier', grantId: 'other', validUntil: START + DAY } })
  if (sale === null)
    gap(`The server refused the worker and sync paused, but the next cash sale was still stored. An expired grant is rejected (${expired}) and a replacement during a shift is rejected (${replaced}). Only a policy that disables cash stops selling`)
  return 'The next sale was refused: ' + sale
})

check({
  id: 'OFF-01.2', scenario: 'POS-OFF-01', ...LOCAL,
  expected: 'a clock that jumped forward and was then corrected does not lock the register until the wrong time arrives',
}, async t => {
  const r = await register(t)
  r.time = START + 40 * DAY
  await r.engine.state()
  r.time = START + 60000
  const sale = await L.code(r.engine.scan('729000100001'))
  const refresh = await L.code(r.engine.applySnapshot(L.snapshot({ cursor: 'c2', baseCursor: 'c1' })))
  if (sale) gap(`One read with a clock 40 days ahead, then the correct time: selling returns ${sale} and a server refresh returns ${refresh}. There is no approved recovery path`)
  return 'Selling continued after the clock was corrected'
})
