'use strict'
// Proves the acceptance checks can fail: breaks one rule at a time in a temporary copy and expects a named check to fail.
// The repository itself is never edited.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const ENGINE = 'desktop/offline/engine.cjs'
const MUTATIONS = [
  { name: 'expired grant accepted', file: ENGINE, from: "if(t>=g.validUntil)return 'GRANT_EXPIRED';", to: '', suite: 'offline-acceptance', caught: 'EMP-03.1' },
  { name: 'any grant unlocks', file: ENGINE, from: "typeof grantId!=='string'||grantId!==g.grantId", to: 'false', suite: 'offline-acceptance', caught: 'EMP-03.2' },
  { name: 'local writes are not atomic', file: ENGINE, from: /await db\.exec\('(BEGIN IMMEDIATE|COMMIT|ROLLBACK)'\);/g, to: '', suite: 'offline-acceptance', caught: 'OFF-03.1' },
  { name: 'allocation ignored', file: ENGINE, from: 'return Math.max(0,variant.quota-row.qty);', to: 'return 999;', suite: 'offline-acceptance', caught: 'OFF-05.2' },
  { name: 'data of another register accepted', file: ENGINE, from: "if(m.identity!==canonicalJSON(v.identity))err('IDENTITY_MISMATCH');", to: '', suite: 'employees', caught: 'EMP-01.1' },
  { name: 'worker replaced during a shift', file: ENGINE, from: /if\(v\.grant\.operatorId!==grant\(m\)\.operatorId&&/, to: 'if(false&&', suite: 'employees', caught: 'EMP-04.2' },
  { name: 'no lock after wrong PINs', file: 'demo/shift-auth.mjs', from: 'const cooldownMs = 30_000;', to: 'const cooldownMs = 0;', suite: 'employees', caught: 'EMP-02.2' },
  { name: 'cashier approves own cash movement', file: 'demo/cashier-server.mjs', from: "input.approverId=register.auth.manager(header('x-manager-pin'));", to: "input.approverId='manager-north';", suite: 'employees', caught: 'EMP-05.1' },
]

// The same checks must pass on an unchanged copy, otherwise a failure above would prove nothing.
const CONTROL = ['offline-acceptance', 'employees'].map(suite => ({ name: 'control, unchanged copy · ' + suite, suite,
  control: MUTATIONS.filter(m => m.suite === suite).map(m => m.caught) }))

async function run(mutation, index, scratch) {
  const copy = path.join(scratch, String(index))
  for (const dir of ['demo', 'utils', 'desktop/offline'])
    fs.cpSync(path.join(root, dir), path.join(copy, dir), { recursive: true, filter: file => !file.includes('node_modules') })
  for (const file of ['package.json', 'desktop/package.json']) fs.copyFileSync(path.join(root, file), path.join(copy, file))
  for (const dir of ['node_modules', 'desktop/node_modules'])
    if (fs.existsSync(path.join(root, dir))) fs.symlinkSync(path.join(root, dir), path.join(copy, dir))
  if (!mutation.control) {
    const file = path.join(copy, mutation.file), before = fs.readFileSync(file, 'utf8'), after = before.replace(mutation.from, mutation.to)
    if (before === after) return { ...mutation, status: 'failed', actual: 'The rule was not found in the source. Update this mutation' }
    fs.writeFileSync(file, after)
  }
  const ids = mutation.control || [mutation.caught]
  const records = path.join(copy, 'records.jsonl')
  await new Promise(resolve => spawn(process.execPath, ['--test', '--test-name-pattern', `^(${ids.join('|').replaceAll('.', '\\.')}) `,
    path.join(__dirname, 'tests', mutation.suite + '.test.cjs')],
  { env: { ...process.env, POS_QA_SOURCE: copy, POS_QA_RECORDS: records }, stdio: 'ignore' }).on('close', resolve))
  const all = fs.existsSync(records) ? fs.readFileSync(records, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  if (mutation.control) {
    const passed = all.filter(r => r.status === 'passed_fixture').length
    const status = passed === ids.length ? 'passed_fixture' : all.some(r => r.status === 'failed') || !all.some(r => r.status === 'blocked') ? 'failed' : 'blocked'
    return { ...mutation, status, actual: `${passed} of ${ids.length} checks passed` }
  }
  const found = all.find(r => r.id === mutation.caught)
  const caught = found?.status === 'failed'
  return { ...mutation, status: caught ? 'passed_fixture' : found?.status === 'blocked' ? 'blocked' : 'failed',
    actual: caught ? `${mutation.caught} failed as it should: ${found.actual}` : `${mutation.caught} did not notice (${found?.status ?? 'no record'})` }
}

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-qa-mutation-')), queue = [...CONTROL, ...MUTATIONS].entries(), results = []
  try {
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (const [index, mutation] of queue) results[index] = await run(mutation, index, scratch)
    }))
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
  for (const r of results) {
    const entry = { id: 'MUT · ' + r.name, scenario: 'QA-SELF', environment: 'Linux Node, temporary modified copy', network: 'not used',
      expected: r.control ? 'the checks pass when nothing is broken' : `${r.caught} fails when this rule is broken`, status: r.status, actual: r.actual }
    if (process.env.POS_QA_RECORDS) fs.appendFileSync(process.env.POS_QA_RECORDS, JSON.stringify(entry) + '\n')
    console.log(r.status, r.name, '|', r.actual)
  }
  process.exitCode = results.every(r => r.status === 'passed_fixture') ? 0 : results.some(r => r.status === 'failed') ? 1 : 75
}
main()
