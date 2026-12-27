'use strict'
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const appSource = fs.readFileSync(path.join(__dirname,
  '../Desktop/resources/app/diagnose.cjs'), 'utf8')

async function runCheck(t, contents, emit = () => {}, openPractice = false) {
  const app = {
    isPackaged: false,
    getVersion: () => '1.0.2',
    exit: code => { app.exitCode = code },
    commandLine: { hasSwitch: () => openPractice }
  }
  const module = { exports: {} }
  vm.runInNewContext(appSource, {
    module, process, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return { app }
      if (name === 'node:timers/promises') return { setTimeout: async () => {} }
      if (name === './service.cjs') return { origin: 'http://127.0.0.1:19993', ready: async () => true }
      return require(name)
    }
  })
  const wins = new Map()
  if (contents) {
    wins.set('home', { webContents: contents })
    module.exports.observeHome(contents)
    emit(contents)
  }
  const folder = fs.mkdtempSync(path.join(__dirname, 'home-report-'))
  t.after(() => fs.rmSync(folder, { recursive: true }))
  function tools(key) {
    wins.set(key, { webContents: {
      isLoading: () => false,
      insertText: async () => {},
      executeJavaScript: async (expression) => {
        if (!expression.includes('window.station.simulate()')) return true
        const window = wins.get(key)
        if (window.pulsed) return 'reserved'
        window.pulsed = true
        return 'pass'
      },
      printToPDF: async () => Buffer.from('%PDF-' + ' '.repeat(3500))
    } })
  }
  await module.exports.run(folder, tools, wins, async () => {
    tools('pos')
    wins.get('pos').webContents.getURL = () => 'http://127.0.0.1:19993/local'
  })
  return { report: JSON.parse(fs.readFileSync(path.join(folder, 'result.json'))),
    pdf: fs.existsSync(path.join(folder, 'test-print.pdf')), exitCode: app.exitCode }
}

function makeContents(executeJavaScript, isLoading = () => false) {
  return Object.assign(new EventEmitter(), { executeJavaScript, isLoading, isDestroyed: () => false })
}

test('records a window that was never created', async t => {
  const {report, exitCode} = await runCheck(t)
  assert.equal(exitCode, 1)
  assert.equal(report.failedStep, 'home')
  assert.equal(report.home.windows, 0)
  assert.equal(report.home.missingSamples, 100)
})

test('records load and renderer events while waiting for the page', async t => {
  const {report} = await runCheck(t, makeContents(async () => {}, () => true), wc => {
    wc.emit('did-start-loading')
    wc.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///home.html', true)
    wc.emit('console-message', {}, {level: 'error', message: 'page script failed'})
    wc.emit('render-process-gone', {}, {reason: 'crashed', exitCode: 1})
  })
  assert.equal(report.home.loadSamples, 100)
  assert.deepEqual(report.home.events.map(event => event.event), [
    'window-created', 'did-start-loading', 'did-fail-load', 'renderer-error', 'render-process-gone'
  ])
  assert.equal(report.home.events[2].code, -6)
})

test('distinguishes a missing preload bridge from the presence of the button', async t => {
  const content = makeContents(async () => ({station: false, open: true, readyState: 'complete'}))
  const {report} = await runCheck(t, content, wc => {
    wc.emit('preload-error', {}, 'preload.cjs', Error('preload unavailable'))
  })
  assert.deepEqual(report.home.lastProbe, {station: false, open: true, readyState: 'complete'})
  assert.equal(report.home.events[1].error, 'preload unavailable')
  assert.equal(report.home.probeAttempts, 100)
})

test('records a bridge present on a document without the expected button', async t => {
  const content = makeContents(async () => ({station: true, open: false, readyState: 'complete'}))
  const {report} = await runCheck(t, content)
  assert.deepEqual(report.home.lastProbe, {station: true, open: false, readyState: 'complete'})
  assert.equal(report.failedStep, 'home')
})

test('retries a transient probe error and runs the existing software checks', async t => {
  let firstProbe = true
  const content = makeContents(async () => {
    if (firstProbe) {
      firstProbe = false
      throw Error('renderer restarted during evaluation')
    }
    return {station: true, open: true, readyState: 'complete'}
  })
  const {report, pdf, exitCode} = await runCheck(t, content, () => {}, true)
  assert.equal(report.shell, 'pass')
  assert.equal(report.home.probeErrors, 1)
  assert.equal(report.home.lastProbeError, 'renderer restarted during evaluation')
  assert.equal(report.checks.dashboard, 'pass')
  assert.equal(report.checks.PDF, 'pass')
  assert.equal(report.checks['practice landing page'], 'pass')
  assert.equal(pdf, true)
  assert.equal(exitCode, 0)
})
