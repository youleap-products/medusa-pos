'use strict'
// Read-only look at the encrypted register after the application has exited. Prints counts and identifiers only.
const path = require('node:path')
const { app, safeStorage } = require('electron')
const desktop = path.resolve(__dirname, '../../desktop')
app.setName(require(path.join(desktop, 'package.json')).name)
app.whenReady().then(async () => {
  const { openLocalEncryptedStore } = require(path.join(desktop, 'offline/db.cjs'))
  const db = await openLocalEncryptedStore({ directory: path.join(app.getPath('userData'), 'isolated-offline-demo-v1'), safeStorage })
  const counts = {}
  for (const table of ['sale', 'shift_entry', 'tender', 'document', 'stock_movement', 'outbox'])
    counts[table] = (await db.get(`SELECT count(*) AS n FROM offline_${table}`)).n
  const outbox = await db.all('SELECT event_id AS eventId, sale_id AS saleId, sequence, status FROM offline_outbox ORDER BY sequence')
  const units = (await db.get('SELECT COALESCE(SUM(quantity),0) AS n FROM offline_stock_movement')).n
  process.stdout.write('INSPECT ' + JSON.stringify({ counts, outbox, units, cipher: db.versions.cipher }) + '\n')
  await db.close()
  app.exit(0)
}).catch(error => { console.error(error.message); app.exit(1) })
