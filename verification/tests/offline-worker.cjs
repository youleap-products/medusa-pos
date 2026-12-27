'use strict'
// Child process for offline acceptance checks: node offline-worker.cjs <task> <database> [argument]
// The disposable key arrives on stdin and never appears in arguments, logs or files.
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const dns = require('node:dns/promises')
const L = require('./lib.cjs')
const { createEngine } = L.offline('engine.cjs')
const { openEncryptedDb } = L.offline('db.cjs')

const [task, file, argument] = process.argv.slice(2)
const key = Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'hex')
const now = () => L.START + 1000

async function open(create = false) {
  const db = await openEncryptedDb(file, key, { create })
  const engine = createEngine(db, { now })
  await engine.init()
  return { db, engine }
}
const connect = (host, port) => new Promise(resolve => {
  const socket = net.connect({ host, port, timeout: 2000 })
  socket.on('connect', () => { socket.destroy(); resolve('connected') })
  socket.on('timeout', () => { socket.destroy(); resolve('ETIMEDOUT') })
  socket.on('error', error => resolve(error.code))
})

const tasks = {
  // Kill this process immediately before the Nth statement of prepare + commit.
  async crash() {
    const { db, engine } = await open()
    await engine.unlock('qa-grant')
    let armed = false, count = 0
    const stop = Number(argument)
    for (const method of ['run', 'get', 'all', 'exec']) {
      const original = db[method]
      db[method] = (...args) => {
        if (armed && ++count === stop) {
          fs.writeSync(1, JSON.stringify({ killedBefore: String(args[0]).trim().split(/\s+/).slice(0, 3).join(' ') }) + '\n')
          process.kill(process.pid, 'SIGKILL')
          return new Promise(() => {})
        }
        return original(...args)
      }
    }
    const { cart } = await engine.state()
    armed = true
    await engine.prepareCash(L.tender(cart))
    await engine.commitCash(L.tender(cart))
    fs.writeSync(1, JSON.stringify({ statements: count }) + '\n')
    process.kill(process.pid, 'SIGKILL')
  },
  // Start an already assigned register, sell for cash, close it and recover, with no network available.
  async isolated() {
    const probes = {
      interfaces: Object.keys(os.networkInterfaces()),
      dns: await dns.lookup('example.com').then(() => 'resolved', error => error.code),
      wan: await connect('1.1.1.1', 443),
    }
    let { engine } = await open()
    await engine.unlock('qa-grant')
    await engine.openShift(10000)
    const sale = await L.sell(engine, '729000100001', 2)
    await engine.close()
    const reopened = await open()
    engine = reopened.engine
    const state = await engine.unlock('qa-grant')
    const result = {
      probes, catalog: state.catalog.length, total: sale.receipt.totalAgorot, document: sale.receipt.document.kind,
      recovered: state.latestReceipt.localSaleId === sale.receipt.localSaleId,
      drawer: state.shift.expectedCashAgorot, pending: state.pendingCount, effects: await L.effects(reopened.db),
    }
    await engine.close()
    fs.writeSync(1, JSON.stringify(result) + '\n')
  },
  // Sell on a very small file system until it is full, free space, then recover. argument is a ballast file.
  async full() {
    fs.writeFileSync(argument, Buffer.alloc(256 * 1024))
    const { engine, db } = await open(true)
    await engine.provision(L.snapshot({ variants: [{ id: 'item-1', barcode: '729000100001', name: 'Synthetic one', unitAgorot: 100, quota: 100000 }] }))
    await engine.unlock('qa-grant')
    await engine.openShift(0)
    let sold = 0, error = null
    while (!error && sold < 5000) {
      error = await L.code(L.sell(engine, '729000100001'))
      if (!error) sold++
    }
    const reason = fs.statfsSync(require('node:path').dirname(file)).bavail
    await engine.close().catch(() => {})
    fs.rmSync(argument)
    const next = await open()
    let state = await next.engine.unlock('qa-grant')
    const before = await L.effects(next.db)
    const pending = !!state.pendingCash
    if (state.pendingCash) {
      const { cartId, cartVersion, cashAgorot } = state.pendingCash
      await next.engine.commitCash({ cartId, cartVersion, cashAgorot })
    } else if (state.cart.lines.length) {
      const input = L.tender(state.cart)
      await next.engine.prepareCash(input)
      await next.engine.commitCash(input)
    } else await L.sell(next.engine, '729000100001')
    state = await next.engine.state()
    const integrity = Object.values(await next.db.get('PRAGMA integrity_check'))[0]
    const result = { sold, error, freeBlocks: Number(reason), pending, before, after: await L.effects(next.db),
      drawer: state.shift.expectedCashAgorot, integrity }
    await next.engine.close()
    fs.writeSync(1, JSON.stringify(result) + '\n')
  },
}
tasks[task]().catch(error => { console.error(error.message); process.exit(1) })
