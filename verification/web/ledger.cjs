// Runs inside the disposable practice container (stdin of `node -`, working directory /lab).
// Read-only totals from the synthetic Medusa database. Prints no customer or credential data.
const { Client } = require('/lab/node_modules/pg')
const fs = require('node:fs')
const seed = require('/lab/seed.json')
const connectionString = fs.readFileSync('/lab/medusa-config.js', 'utf8').match(/postgresql:\/\/poslocal@127\.0\.0\.1:\d+\/postgres/)[0]
;(async () => {
  const db = new Client({ connectionString })
  await db.connect()
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const { rows: [counts] } = await db.query(`SELECT
    (SELECT count(*) FROM "order" WHERE NOT is_draft_order AND deleted_at IS NULL)::int orders,
    (SELECT count(*) FROM "order" WHERE is_draft_order AND deleted_at IS NULL)::int drafts,
    (SELECT count(*) FROM payment WHERE deleted_at IS NULL)::int payments,
    (SELECT count(*) FROM capture WHERE deleted_at IS NULL)::int captures,
    (SELECT coalesce(sum(amount),0) FROM capture WHERE deleted_at IS NULL)::float captured,
    (SELECT count(*) FROM refund WHERE deleted_at IS NULL)::int refunds,
    (SELECT coalesce(sum(amount),0) FROM refund WHERE deleted_at IS NULL)::float refunded,
    (SELECT count(*) FROM fulfillment WHERE delivered_at IS NOT NULL)::int deliveries,
    (SELECT count(*) FROM qa_pos.register WHERE doc IS NOT NULL)::int documents,
    (SELECT count(*) FROM qa_pos.attempts)::int attempts,
    (SELECT coalesce(sum(quantity),0) FROM reservation_item WHERE deleted_at IS NULL)::float "allReserved",
    (SELECT coalesce(json_agg(l.variant_sku || ' x' || i.quantity::int || ' @' || l.unit_price::float ORDER BY l.variant_sku), '[]') FROM "order" o
      JOIN order_item i ON i.order_id = o.id AND i.version = o.version AND i.deleted_at IS NULL AND i.quantity > 0
      JOIN order_line_item l ON l.id = i.item_id AND l.deleted_at IS NULL
      WHERE o.is_draft_order AND o.deleted_at IS NULL) "draftLines",
    (SELECT count(*) FROM qa_pos.shifts)::int shifts,
    (SELECT count(*) FROM qa_pos.shifts WHERE closed IS NOT NULL)::int "closedShifts"`)
  const { rows: [stock] } = await db.query('SELECT stocked_quantity::float stocked, reserved_quantity::float reserved FROM inventory_level WHERE deleted_at IS NULL AND inventory_item_id=$1', [seed.inventory])
  await db.end()
  process.stdout.write(JSON.stringify({ ...counts, ...stock }))
})().catch(error => { console.error(error.message); process.exitCode = 1 })
