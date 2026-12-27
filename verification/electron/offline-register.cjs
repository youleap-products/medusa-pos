'use strict'
const assert = require('node:assert/strict')
const dns = require('node:dns/promises')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { _electron } = require('playwright')

const [evidence, profile] = process.argv.slice(2)
const desktop = path.resolve(__dirname, '../../desktop')
const executablePath = path.join(desktop, 'node_modules/electron/dist/electron')
// The Chromium sandbox cannot start inside an unprivileged namespace, so it is not covered here.
const flags = ['--no-sandbox', '--password-store=gnome-libsecret', '--user-data-dir=' + profile]
const environment = 'Linux x64, real Electron, SQLCipher, Secret Service keyring, virtual display'
const network = 'kernel network namespace with loopback only'
const starts = {}
const p95 = samples => Math.round([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1])

function save(id, scenario, expected, status, actual, ms) {
  if (process.env.POS_QA_RECORDS)
    fs.appendFileSync(process.env.POS_QA_RECORDS, JSON.stringify({ id, scenario, environment, network, expected, status, actual, duration_ms: Math.round(ms) }) + '\n')
  console.log(status, id, actual)
}
let failed = false, current
async function step(id, scenario, expected, run) {
  const from = performance.now()
  try { save(id, scenario, expected, 'passed_fixture', await run(), performance.now() - from) }
  catch (error) {
    failed = true
    save(id, scenario, expected, 'failed', String(error.message).split('\n')[0].slice(0, 300), performance.now() - from)
    await current?.page?.screenshot({ path: path.join(evidence, id + '.png') }).catch(() => {})
    throw error
  }
}
async function launch(mode = '--offline-demo') {
  const app = await _electron.launch({ executablePath, args: [...flags, desktop, mode], timeout: 30000 })
  const page = await app.firstWindow({ timeout: 20000 })
  page.setDefaultTimeout(8000)
  await page.getByRole('button', { name: 'כניסת קופאי דמו' }).waitFor()
  current = { app, page }
  return current
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const crash = async app => {
  const child = app.process(), gone = new Promise(resolve => child.once('exit', (_code, signal) => resolve(signal)))
  child.kill('SIGKILL')
  assert.equal(await gone, 'SIGKILL')
}
const unlock = async page => {
  await button(page, 'כניסת קופאי דמו').click()
  await page.getByRole('heading', { name: 'סל מכירה' }).waitFor()
}
const text = (page, id) => page.locator('#' + id).innerText()
function inspect() {
  const run = spawnSync(executablePath, [...flags, path.join(__dirname, 'inspect.cjs')], { encoding: 'utf8', timeout: 30000 })
  const line = run.stdout.split('\n').find(l => l.startsWith('INSPECT '))
  assert.ok(line, 'The register database could not be inspected: ' + run.stderr.trim().split('\n').pop())
  return JSON.parse(line.slice(8))
}

async function main() {
  assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo'])
  assert.notEqual(await dns.lookup('example.com').then(() => 'resolved', error => error.code), 'resolved')
  let reference

  await step('ELEC-01', 'POS-OFF-01', 'a register that was never assigned opens no window and creates no database', async () => {
    const app = spawnSync(executablePath, [...flags, desktop, '--offline-demo'], { timeout: 6000, killSignal: 'SIGKILL' })
    assert.equal(app.signal, 'SIGKILL') // waits on its error dialog
    assert.equal(fs.existsSync(path.join(profile, 'isolated-offline-demo-v1')), false)
    return 'The application stayed on its error dialog. No key or database was created'
  })
  await step('ELEC-02', 'POS-OFF-01', 'an assigned register opens offline, accepts a scan by keyboard and prepares cash', async () => {
    let { app, page } = await launch('--provision-offline-demo')
    await app.close();
    ({ app, page } = await launch())
    await unlock(page)
    await page.getByLabel('מזומן לפתיחת משמרת (₪)').fill('100')
    await button(page, 'פתיחת משמרת').click()
    const barcode = page.getByLabel('סריקת ברקוד')
    for (const quantity of [1, 2]) {
      await barcode.fill('729000100001')
      await barcode.press('Enter')
      await page.getByText(quantity + ' יחידות', { exact: true }).waitFor()
    }
    assert.match(await text(page, 'total'), /500\.00/)
    await button(page, 'סכום מדויק').click()
    await button(page, 'הכנת תשלום מזומן').click()
    await page.getByText('תשלום בבירור · ניסיון קיים').waitFor()
    return 'Two units, total 500.00, one prepared attempt'
  })
  await step('ELEC-03', 'POS-OFF-03', 'killing the application with prepared cash keeps the attempt and blocks a second charge', async () => {
    // With POS_QA_SAMPLES the start is measured repeatedly: after a normal exit, then after a kill that leaves prepared cash.
    for (const [name, leave] of [['clean_exit', app => app.close()], ['killed_with_prepared_cash', crash]])
      for (let i = 0; i < Number(process.env.POS_QA_SAMPLES || 0); i++) {
        await leave(current.app)
        const before = performance.now()
        const { page } = await launch()
        const ready = performance.now() - before
        await unlock(page)
        await page.getByText('תשלום בבירור · ניסיון קיים').waitFor()
        ;(starts[name] ??= []).push({ ready, restored: performance.now() - before })
      }
    await crash(current.app)
    const { page } = await launch()
    await unlock(page)
    await page.getByText('תשלום בבירור · ניסיון קיים').waitFor()
    assert.match(await text(page, 'total'), /500\.00/)
    assert.equal(await page.getByLabel('סריקת ברקוד').isDisabled(), true)
    assert.equal(await button(page, 'אישור קבלת מזומן ושמירת המכירה').isDisabled(), true)
    return 'Basket and attempt restored. Scanning and payment stayed locked until the cashier confirms'
  })
  await step('ELEC-04', 'POS-FLOW-02', 'a double click on confirm stores one sale with one tender, document and sync event', async () => {
    const { page, app } = current
    await page.getByLabel('אישרתי שהמזומן המדומה התקבל פעם אחת בלבד.').check()
    await button(page, 'אישור קבלת מזומן ושמירת המכירה').dblclick()
    await page.getByRole('heading', { name: 'מכירה אחרונה' }).waitFor()
    reference = await text(page, 'receipt-id')
    assert.match(await text(page, 'receipt-total'), /500\.00/)
    assert.match(await text(page, 'expected-value'), /600\.00/)
    await crash(app)
    const { counts, outbox, units, cipher } = inspect()
    assert.deepEqual(new Set(Object.values(counts)), new Set([1]))
    assert.deepEqual(outbox, [{ eventId: reference + ':sale', saleId: reference, sequence: 1, status: 'pending' }])
    assert.equal(units, 2)
    return `One sale in the encrypted database (SQLCipher ${cipher.split(' ')[0]}). The sync event matches the reference on screen`
  })
  await step('ELEC-05', 'POS-OFF-03', 'after a kill right after the sale, the receipt returns and the shift closes with the right drawer', async () => {
    const { page, app } = await launch()
    await unlock(page)
    assert.equal(await text(page, 'receipt-id'), reference)
    await page.getByLabel('מזומן שנספר בסגירה (₪)').fill('599.50')
    await button(page, 'סגירת משמרת מקומית').click()
    await page.getByText('משמרת מקומית נסגרה', { exact: true }).waitFor()
    assert.match(await text(page, 'variance-value'), /0\.50/)
    await page.screenshot({ path: path.join(evidence, 'electron-closed-shift.png') })
    await app.close()
    assert.equal(inspect().counts.sale, 1)
    return 'Same reference restored. Expected 600.00, counted 599.50, difference 0.50. Still one sale'
  })
}
main().then(() => {}, error => { failed = true; console.error(String(error.stack).slice(0, 1500)) }).finally(async () => {
  await current?.app?.close().catch(() => {})
  if (starts.clean_exit) fs.writeFileSync(path.join(evidence, 'electron-start.json'), JSON.stringify({
    unit: 'ms', platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, catalog: 'demo catalog', packaged: false,
    samples: Object.fromEntries(Object.entries(starts).map(([k, v]) => [k, v.length])),
    p95_ms: Object.fromEntries(Object.entries(starts).flatMap(([k, v]) => [[k + '_to_login', p95(v.map(x => x.ready))], [k + '_to_restored_payment', p95(v.map(x => x.restored))]])),
    scope: 'Process launch with warm file cache and an unpackaged build. The computer itself was not restarted.' }) + '\n')
  process.exit(failed ? 1 : 0)
})
