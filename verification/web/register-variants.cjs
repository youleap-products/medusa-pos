// Runs inside the disposable practice container (stdin of `node -`, working directory /lab).
// Lets the practice payment fixture sell the extra synthetic QA variants. It refuses any other SKU by design.
const { Client } = require('/lab/node_modules/pg')
const fs = require('node:fs')
const connectionString = fs.readFileSync('/lab/medusa-config.js', 'utf8').match(/postgresql:\/\/poslocal@127\.0\.0\.1:\d+\/postgres/)[0]
;(async () => {
  const db = new Client({ connectionString })
  await db.connect()
  const { rowCount } = await db.query(`INSERT INTO qa_pos.migration_variants (source_key, variant, inventory, amount)
    SELECT v.sku, v.id, l.inventory_item_id, 12000 FROM product_variant v
    JOIN product_variant_inventory_item l ON l.variant_id = v.id AND l.deleted_at IS NULL
    WHERE v.sku LIKE 'QA-SH-%' AND v.deleted_at IS NULL ON CONFLICT DO NOTHING`)
  await db.end()
  process.stdout.write(JSON.stringify({ registered: rowCount }))
})().catch(error => { console.error(error.message); process.exitCode = 1 })
