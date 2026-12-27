'use strict'
const fs = require('node:fs')
const { ContainerRegistrationKeys: K } = require('@medusajs/framework/utils')
const { createProductsWorkflow, createInventoryLevelsWorkflow } = require('@medusajs/core-flows')
const seed = require(process.cwd() + '/seed.json')
const table = db => db.withSchema('qa_pos').table('migration_variants')
const pending = new Map()

exports.POST = async (req, res) => {
  res.set('Cache-Control', 'private, no-store')
  const reply = (code, message) => res.status(code).json({ message })
  if (process.env.POS_SYNTHETIC_ONLY !== '1' || req.auth_context?.actor_id !== seed.user ||
      req.get('X-Pos-Catalog-Bridge') !== fs.readFileSync('/transfer/catalog-bridge-key', 'utf8'))
    return reply(403, 'Practice catalog import unavailable')
  const { key, title, variantTitle, amount } = req.body || {}
  if (!/^[a-f0-9]{32}$/.test(key || '') || typeof title !== 'string' || !title.trim() || title.length > 240 ||
      typeof variantTitle !== 'string' || !variantTitle.trim() || variantTitle.length > 160 ||
      !Number.isSafeInteger(amount) || amount <= 0 || amount > 300000)
    return reply(400, 'Invalid catalog snapshot')
  const db = req.scope.resolve(K.PG_CONNECTION)
  const query = req.scope.resolve(K.QUERY)
  const sku = 'MIG-' + key
  const work = async () => {
    const registered = await table(db).where({ source_key: key }).first()
    if (registered) return registered.variant
    const { data: existing } = await query.graph({ entity: 'product_variant', fields: ['id','sku'], filters: { sku } })
    if (existing.length > 1) throw Error('Synthetic SKU is ambiguous')
    let variant = existing[0]?.id
    if (!variant) {
      const { result: [product] } = await createProductsWorkflow(req.scope).run({ input: { products: [{
        title, handle: sku.toLowerCase(), status: 'published', shipping_profile_id: seed.profile,
        sales_channels: [{ id: seed.channel }], options: [{ title: 'Variant', values: [variantTitle] }],
        variants: [{ title: variantTitle, sku, manage_inventory: true, options: { Variant: variantTitle },
          prices: [{ currency_code: 'ils', amount: amount / 100 }] }],
        metadata: { source: 'migrationtest-practice' }
      }] } })
      variant = product.variants[0].id
    }
    const { data: inventory } = await query.graph({ entity: 'inventory_item', fields: ['id','sku'], filters: { sku } })
    if (inventory.length !== 1) throw Error('Synthetic inventory is ambiguous')
    const item = inventory[0].id
    const level = await db('inventory_level').where({ inventory_item_id: item, location_id: seed.location })
      .whereNull('deleted_at').first()
    if (!level) await createInventoryLevelsWorkflow(req.scope).run({ input: { inventory_levels: [{
      inventory_item_id: item, location_id: seed.location, stocked_quantity: 8
    }] } })
    await table(db).insert({ source_key: key, variant, inventory: item, amount })
      .onConflict('source_key').ignore()
    const saved = await table(db).where({ source_key: key }).first()
    if (!saved || saved.amount !== amount || saved.variant !== variant) throw Error('Synthetic snapshot mismatch')
    return variant
  }
  let operation = pending.get(key)
  if (!operation) {
    operation = work().finally(() => pending.delete(key))
    pending.set(key, operation)
  }
  try { return res.json({ variantId: await operation }) }
  catch { return reply(503, 'Could not prepare the practice item. Try again.') }
}
