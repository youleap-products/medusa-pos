'use strict'
// Shared helpers for acceptance checks. Every check names its scenario, the expected outcome and what
// was observed. verify.py reads these records, so a proven gap stays separate from a broken test.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { DatabaseSync } = require('node:sqlite')

const SOURCE = path.resolve(process.env.POS_QA_SOURCE || path.join(__dirname, '../..'))
const offline = name => require(path.join(SOURCE, 'desktop/offline', name))
const START = 1_900_000_000_000
const DAY = 86_400_000

class Gap extends Error {}
class Blocked extends Error {}
const gap = actual => { throw new Gap(actual) }
const blocked = reason => { throw new Blocked(reason) }

function record(entry) {
  const file = process.env.POS_QA_RECORDS
  if (file) fs.appendFileSync(file, JSON.stringify(entry) + '\n')
}

/** Run one acceptance check. `run` returns the observed outcome, or calls gap()/blocked(). */
function check(meta, run) {
  for (const key of ['id', 'scenario', 'environment', 'network', 'expected'])
    if (!meta[key]) throw Error(`check is missing ${key}`)
  const { options = {}, ...details } = meta
  test(`${meta.id} · ${meta.expected}`, options, async t => {
    const started = performance.now()
    const save = (status, actual) =>
      record({ ...details, status, actual, duration_ms: Math.round(performance.now() - started) })
    try {
      save('passed_fixture', String(await run(t)))
    } catch (error) {
      if (error instanceof Gap) {
        save('gap_observed', error.message)
        t.diagnostic('GAP ' + error.message)
      } else if (error instanceof Blocked) {
        save('blocked', error.message)
        t.skip(error.message)
      } else {
        save('failed', String(error.message).split('\n')[0].slice(0, 300))
        throw error
      }
    }
  })
}

function tempDir(t, prefix = 'pos-qa-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function snapshot(overrides = {}) {
  const until = START + 30 * DAY
  return {
    tenantId: 'qa-tenant', deviceId: 'qa-register-1', branchId: 'qa-north', installationEpoch: 'qa-epoch',
    version: 'v1', cursor: 'c1', validUntil: until,
    policy: { cashEnabled: true, documentMode: 'synthetic', validUntil: until },
    grant: { operatorId: 'qa-cashier', role: 'cashier', grantId: 'qa-grant', validUntil: until },
    variants: [
      { id: 'item-1', barcode: '729000100001', name: 'Synthetic one', unitAgorot: 25000, quota: 4 },
      { id: 'item-2', barcode: '729000100002', name: 'Synthetic two', unitAgorot: 14990, quota: 2 },
    ],
    ...overrides,
  }
}

function openPlain(file, { synchronous = 'FULL' } = {}) {
  const native = new DatabaseSync(file)
  native.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous};`)
  return {
    native,
    run: async (sql, args = []) => native.prepare(sql).run(...args),
    get: async (sql, args = []) => native.prepare(sql).get(...args),
    all: async (sql, args = []) => native.prepare(sql).all(...args),
    exec: async sql => native.exec(sql),
    close: async () => native.close(),
  }
}

function requireCipher() {
  try {
    require(require.resolve('@journeyapps/sqlcipher', { paths: [path.join(SOURCE, 'desktop')] }))
  } catch {
    blocked('The native SQLCipher binding is not installed in desktop/')
  }
  return offline('db.cjs').openEncryptedDb
}

const tender = (cart, cashAgorot = cart.totalAgorot) => ({ cartId: cart.id, cartVersion: cart.version, cashAgorot })
async function sell(engine, barcode, units = 1) {
  let state
  for (let i = 0; i < units; i++) state = await engine.scan(barcode)
  const input = tender(state.cart)
  await engine.prepareCash(input)
  return engine.commitCash(input)
}

const EFFECTS = ['offline_sale', 'offline_shift_entry', 'offline_tender', 'offline_document', 'offline_stock_movement', 'offline_outbox']
/** Row counts of every record one sale must create. */
async function effects(db) {
  const counts = {}
  for (const table of EFFECTS) counts[table] = (await db.get(`SELECT count(*) AS n FROM ${table}`)).n
  return counts
}
const same = (counts, n) => Object.values(counts).every(value => value === n)
const p95 = samples => Number([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1].toFixed(2))
const code = async promise => { try { await promise; return null } catch (error) { return error.message } }

module.exports = { SOURCE, START, DAY, offline, check, gap, blocked, record, tempDir, snapshot, openPlain, requireCipher,
  tender, sell, effects, same, p95, code }
