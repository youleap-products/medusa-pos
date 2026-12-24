import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  createCustomersWorkflow,
  createInventoryLevelsWorkflow,
  createProductsWorkflow,
} from "@medusajs/medusa/core-flows"

type Config = {
  channelIds: string[]
  locationIds: string[]
  shippingProfileId: string
  productCount?: number
  customerCount?: number
}

const fixture = "you-pos-demo-v1"
const items: [string, number][] = [
  ["טבעת זהב • מכירת בדיקה", 1000],
  ["צמיד כסף במידה קטנה", 149.9],
  ["צמיד כסף במידה בינונית", 179.9],
  ["שרשרת פנינה", 320],
  ["עגילי חישוק זהב", 275],
  ["תליון לב מכסף", 135],
  ["טבעת כסף בשיבוץ זירקון", 249],
  ["צמיד חוליות זהב", 580],
  ["עגילי פנינה צמודים", 229],
  ["טבעת חותם מושחרת", 310],
  ["שרשרת חוליות עדינה", 205],
  ["עגילי טיפה משובצים", 365],
  ["צמיד קשיח מוברש", 210],
  ["שרשרת שכבות זהב", 650],
  ["תליון כוכב קטן", 89],
  ["טבעת כסף פתוחה", 188],
  ["עגילי כסף בצורת עלה", 159],
  ["צמיד טניס משובץ", 790],
  ["שרשרת עם אבן טורקיז", 265],
  ["תליון ירח מכסף", 119],
]

function count(value: string | number | undefined, fallback: number, maximum: number) {
  const n = value === undefined ? fallback : Number(value)
  if (!Number.isSafeInteger(n) || n < 1 || n > maximum) throw Error("Invalid demo count")
  return n
}

function* chunks(total: number, size: number) {
  for (let start = 0; start < total; start += size) {
    yield Array.from({ length: Math.min(size, total - start) }, (_, index) => start + index + 1)
  }
}

function code(n: number) {
  return String(n).padStart(4, "0")
}

function product(n: number, config: Config) {
  const [name, price] = items[(n - 1) % items.length]
  const series = Math.floor((n - 1) / items.length) + 1
  const title = series === 1 ? name : name + " • סדרה " + series
  const model = code(n)
  return {
    handle: "you-pos-demo-" + model,
    title,
    status: "published" as const,
    metadata: { fixture },
    shipping_profile_id: config.shippingProfileId,
    sales_channels: config.channelIds.map(id => ({ id })),
    options: [{ title: "דגם", values: [model] }],
    variants: [{
      sku: "DEMO-" + model,
      title,
      barcode: String(729000100000 + n),
      options: { "דגם": model },
      manage_inventory: true,
      allow_backorder: false,
      // Medusa v2 uses major currency units. The register converts ILS to agorot.
      prices: [{ currency_code: "ils", amount: price }],
    }],
  }
}

export async function seedCatalog(container: MedusaContainer, config: Config) {
  if (process.env.POS_DEMO_SEED !== "yes") throw Error("Demo seeding disabled")
  for (const ids of [config.channelIds, config.locationIds]) {
    if (ids.length !== 3 || new Set(ids).size !== 3 || ids.some(id => !id?.trim()))
      throw Error("Expected three distinct demo channels and locations")
  }
  if (!config.shippingProfileId?.trim()) throw Error("Missing demo shipping profile")
  const productCount = count(config.productCount ?? process.env.DEMO_PRODUCT_COUNT, 1000, 1000)
  const customerCount = count(config.customerCount ?? process.env.DEMO_CUSTOMER_COUNT, 100, 100)
  const size = count(process.env.DEMO_BATCH_SIZE, 20, 100)
  const products = container.resolve(Modules.PRODUCT)
  const inventory = container.resolve(Modules.INVENTORY)
  const customers = container.resolve(Modules.CUSTOMER)
  const createProducts = createProductsWorkflow(container)
  const createLevels = createInventoryLevelsWorkflow(container)
  const createCustomers = createCustomersWorkflow(container)

  for (const batch of chunks(productCount, size)) {
    const catalog = batch.map(n => product(n, config))
    const existing = await products.listProducts(
      { handle: catalog.map(p => p.handle) },
      { take: size, select: ["handle", "metadata"] }
    )
    if (existing.some(p => p.metadata?.fixture !== fixture)) throw Error("Demo handle collision")
    const handles = new Set(existing.map(p => p.handle))
    const missing = catalog.filter(p => !handles.has(p.handle))
    if (missing.length) await createProducts.run({ input: { products: missing } })

    // Managed variants create their inventory items automatically. A retry after
    // a partial seed must fill missing levels without restoring sold units.
    const skus = catalog.map(p => p.variants[0].sku)
    const stock = await inventory.listInventoryItems(
      { sku: skus }, { take: size + 1, select: ["id", "sku"] }
    )
    const bySku = new Map(stock.map(item => [item.sku, item.id]))
    if (stock.length !== skus.length || skus.some(s => !bySku.has(s)))
      throw Error("Demo inventory item mismatch")
    const levels = await inventory.listInventoryLevels({
      inventory_item_id: stock.map(item => item.id),
      location_id: config.locationIds,
    }, { take: stock.length * config.locationIds.length, select: ["inventory_item_id", "location_id"] })
    const present = new Set(levels.map(level => level.inventory_item_id + ":" + level.location_id))
    const additions = skus.flatMap((sku, index) => {
      const inventory_item_id = bySku.get(sku)!
      return config.locationIds.flatMap((location_id, lane) =>
        present.has(inventory_item_id + ":" + location_id) ? [] : [{
          inventory_item_id, location_id,
          stocked_quantity: batch[index] === 1 ? 12 : 2 + ((batch[index] + lane) % 10),
        }]
      )
    })
    if (additions.length) await createLevels.run({ input: { inventory_levels: additions } })
  }

  for (const batch of chunks(customerCount, size)) {
    const rows = batch.map(n => ({
      email: "pos-demo-" + code(n) + "@example.invalid",
      first_name: "לקוח בדיקה",
      last_name: code(n),
      has_account: true,
      metadata: { fixture },
    }))
    const existing = await customers.listCustomers(
      { email: rows.map(c => c.email) }, { take: size + 1, select: ["email", "metadata", "has_account"] }
    )
    if (existing.some(c => c.metadata?.fixture !== fixture || !c.has_account))
      throw Error("Demo customer collision")
    const emails = new Set(existing.map(c => c.email))
    const missing = rows.filter(c => !emails.has(c.email))
    if (missing.length) await createCustomers.run({ input: { customersData: missing } })
  }

  const ring = product(1, config).variants[0]
  return { productCount, customerCount, ringSku: ring.sku, ringBarcode: ring.barcode }
}
