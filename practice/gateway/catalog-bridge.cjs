'use strict'
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const REMOTE = 'https://migrationtest-rms.youleap.com'
const TTL = 10 * 60 * 1000
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value)
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0,limit) : ''
const code = value => clean(value,100).toLowerCase()
const codes = item => [item.sku,item.barcode,item.ean,item.upc].map(code).filter(Boolean)
const minor = amount => typeof amount === 'number' && Number.isFinite(amount) &&
  amount > 0 && amount <= 1000000 && Number(amount.toFixed(2)) === amount
  ? Math.round(amount * 100) : null

class CatalogError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json' ||
      !/^\d{1,4}$/.test(req.headers['content-length'] || '') || Number(req.headers['content-length']) > 4096)
    throw new CatalogError(400,'בקשה לא תקינה')
  const chunks = []
  for await (const chunk of req) {
    chunks.push(chunk)
    if (chunks.reduce((size, part) => size + part.length, 0) > 4096)
      throw new CatalogError(400,'בקשה לא תקינה')
  }
  try { return JSON.parse(Buffer.concat(chunks)) }
  catch { throw new CatalogError(400,'בקשה לא תקינה') }
}

function params(values) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) for (const entry of value) query.append(key + '[]', entry)
    else if (value !== null && value !== undefined) query.set(key, String(value))
  }
  return query
}
const price = variant => {
  const prices = Array.isArray(variant.prices) ? variant.prices.filter(p => p?.currency_code === 'ils') : []
  const p = prices[0]
  return prices.length === 1 && p.variant_id === variant.id && p.min_quantity === null &&
    p.max_quantity === null && p.rules && typeof p.rules === 'object' &&
    !Array.isArray(p.rules) && !Object.keys(p.rules).length ? minor(p.amount) : null
}

module.exports = function catalogBridge({ practice, fixture = true, fixturePort = 19888, bridgeKeyPath }) {
  const upstream = fixture ? 'http://127.0.0.1:' + fixturePort : REMOTE
  const sessions = new Map()
  const sweep = () => {
    for (const [handle, session] of sessions) if (session.expires <= Date.now()) sessions.delete(handle)
  }
  setInterval(sweep, 30000).unref()

  async function remote(path, query, jwt, credentials) {
    const headers = { Accept: 'application/json' }
    if (jwt) headers.Authorization = 'Bearer ' + jwt
    if (credentials) headers['Content-Type'] = 'application/json'
    // Authentication is the only POST to Migrationtest. All catalog operations are GET.
    const res = await fetch(upstream + path + (query ? '?' + query : ''), {
      method: credentials ? 'POST' : 'GET', headers,
      body: credentials ? JSON.stringify(credentials) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(12000)
    })
    if (!res.ok) throw new CatalogError(
      res.status === 401 || res.status === 403 ? res.status : 502,
      'הגישה לקטלוג נכשלה. בדקו את הרשאות חשבון הבדיקה.'
    )
    if (path === '/health') return (await res.text()).trim() === 'OK'
    if (!res.headers.get('content-type')?.includes('application/json')) throw new CatalogError(502,'תשובת קטלוג לא תקינה')
    const chunks = []
    let bytes = 0
    for await (const part of res.body) {
      bytes += part.length
      if (bytes > 4 * 1024 * 1024) throw new CatalogError(502,'תשובת קטלוג גדולה מדי')
      chunks.push(part)
    }
    return JSON.parse(Buffer.concat(chunks))
  }

  const productFields = 'id,title,handle,variants.id,variants.title,variants.product_id,variants.sku,variants.barcode,variants.ean,variants.upc,variants.prices.*'
  const listProducts = (jwt, channel, query) => remote('/admin/products',
    params({ ...query, sales_channel_id: channel, fields: productFields }), jwt)
  const locations = (jwt, channel, query) => remote('/admin/stock-locations',
    params({ ...query, sales_channel_id: channel, fields: 'id,name,sales_channels.id,sales_channels.is_disabled' }), jwt)
  const linked = (l, channel) => Array.isArray(l?.sales_channels) &&
    l.sales_channels.some(c => c.id === channel && c.is_disabled === false)
  const choice = row => id(row?.id) && clean(row.name,140) ? {id:row.id,name:clean(row.name,140)} : null

  async function requireLocation(jwt, channel, location) {
    if (!id(channel) || !id(location)) throw new CatalogError(400,'בחרו ערוץ ומיקום מלאי')
    const r = await locations(jwt, channel, {id:location,limit:2})
    const loc = r.stock_locations?.find(l => l.id === location && linked(l,channel))
    if (r.count !== 1 || !choice(loc)) throw new CatalogError(409,'מיקום המלאי אינו משויך לערוץ שנבחר')
    return loc
  }

  async function byCode(jwt, channel, term) {
    const variants = await remote('/admin/product-variants',
      params({ q:term, limit:50, fields:'id,product_id,sku,barcode,ean,upc' }), jwt)
    const barcodes = new URLSearchParams({
      sales_channel_id:channel, fields:productFields, limit:'25',
      'variants[$or][0][barcode]':term,'variants[$or][1][ean]':term,'variants[$or][2][upc]':term
    })
    const coded = await remote('/admin/products',barcodes,jwt)
    const parents = new Set()
    for (const v of variants.variants || []) if (id(v.product_id) && codes(v).includes(code(term))) parents.add(v.product_id)
    for (const p of coded.products || []) {
      if (id(p.id) && p.variants?.some(v => codes(v).includes(code(term)))) parents.add(p.id)
    }
    if (parents.size > 24 || variants.count > 50 || coded.count > 25)
      throw new CatalogError(409,'נמצאו תוצאות רבות מדי. הזינו מק״ט או ברקוד מדויק.')
    if (!parents.size) return []
    const found = await listProducts(jwt,channel,{id:[...parents],limit:24})
    return (found.products || []).filter(p => parents.has(p.id)).map(p => ({
      ...p, variants:(p.variants || []).filter(v => codes(v).includes(code(term)))
    }))
  }

  function shape(p) {
    if (!id(p?.id) || !clean(p.title,240)) return null
    const variants = (p.variants || []).filter(v => id(v.id) && (!v.product_id || v.product_id === p.id))
      .slice(0,60).map(v => ({
        id:v.id,title:clean(v.title,160)||'יחידה',sku:clean(v.sku,100), barcode:clean(v.barcode,100),
        ean:clean(v.ean,100),upc:clean(v.upc,100),amount:price(v)
      }))
    return {id:p.id,title:clean(p.title,240),variants}
  }

  async function inspect(jwt, channel, location, product, variant) {
    await requireLocation(jwt,channel,location)
    const result = await listProducts(jwt,channel,{id:[product],limit:2})
    const p = result.products?.find(row => row.id === product)
    if (result.count !== 1 || !p?.variants?.some(v => v.id === variant))
      throw new CatalogError(409,'המוצר או הווריאציה אינם זמינים בערוץ שנבחר')
    const checked = await remote('/admin/product-variants',params({id:[variant],limit:2,
      fields:'id,title,product_id,manage_inventory,inventory_items.variant_id,inventory_items.inventory_item_id,inventory_items.required_quantity,*prices'}),jwt)
    const v = checked.variants?.find(row => row?.id === variant && row.product_id === product)
    if (checked.count !== 1 || !v) throw new CatalogError(409,'לא ניתן לאמת את הווריאציה')
    const amount=price(v)
    if (amount === null) throw new CatalogError(409,'אין מחיר שקלי חד־משמעי למוצר הזה')
    let stock = null
    if (v.manage_inventory === true) {
      const components = v.inventory_items
      if (!Array.isArray(components) || !components.length || components.length > 16)
        throw new CatalogError(409,'לא ניתן לאמת מלאי במיקום שנבחר')
      const units=await Promise.all(components.map(async part => {
        if (!id(part.inventory_item_id) || part.variant_id !== v.id || !Number.isSafeInteger(part.required_quantity) || part.required_quantity < 1)
          throw new CatalogError(409,'לא ניתן לאמת רכיב מלאי')
        const r=await remote('/admin/inventory-items/'+part.inventory_item_id+'/location-levels',params({
          location_id:location,limit:2,fields:'inventory_item_id,location_id,stocked_quantity,reserved_quantity,available_quantity'
        }),jwt)
        const row=r.inventory_levels?.[0]
        if (r.count === 0 && r.inventory_levels?.length === 0) return 0
        const onHand=Number(row?.stocked_quantity), reserved=Number(row?.reserved_quantity)
        if (r.count!==1 || row?.inventory_item_id!==part.inventory_item_id || row.location_id!==location ||
            row.stocked_quantity == null || row.reserved_quantity == null ||
            !Number.isSafeInteger(onHand) || !Number.isSafeInteger(reserved) || onHand < 0 || reserved < 0)
          throw new CatalogError(409,'לא ניתן לאמת את יתרת המלאי')
        return Math.max(0,Math.floor((onHand-reserved)/part.required_quantity))
      }))
      stock=Math.min(...units)
    } else if (v.manage_inventory !== false) {
      throw new CatalogError(409,'לא ניתן לאמת את תצורת המלאי')
    }
    return { title:clean(p.title,240), variantTitle:clean(v.title,160)||'יחידה', amount, stock }
  }

  return async (req,res,url) => {
    const respond=(status, payload) => {
      res.statusCode=status
      res.setHeader('Content-Type','application/json; charset=utf-8')
      res.setHeader('Cache-Control','private, no-store')
      res.end(JSON.stringify(payload))
    }
    try {
      sweep()
      const route=url.pathname.slice('/migrationtest'.length)
      const method=req.method
      if (route==='/health' && method==='GET')
        return respond(200,{online:await remote('/health'),synthetic:fixture})
      if (route==='/session' && method==='POST' && !url.search) {
        const input=await readBody(req)
        if (sessions.size>=16) throw new CatalogError(429,'יש יותר מדי חיבורים פעילים')
        if (!input || Object.keys(input).sort().join(',')!=='email,password' ||
            !clean(input.email,256) || typeof input.password!=='string' || !input.password)
          throw new CatalogError(400,'נדרש חשבון בדיקה')
        const { token }=await remote('/auth/user/emailpass',null,null,{email:input.email.trim(),password:input.password})
        if (typeof token!=='string'||!token) throw new CatalogError(502,'חיבור הקטלוג לא אומת')
        const handle=randomUUID()
        sessions.set(handle,{jwt:token,expires:Date.now()+TTL})
        return respond(200,{handle})
      }
      const handle=/^Bearer ([a-f0-9-]{36})$/.exec(req.headers.authorization||'')?.[1]
      if (route==='/logout' && method==='POST') {
        sessions.delete(handle)
        return respond(200,{ended:true})
      }
      const readable=method==='GET'&&['/channels','/locations','/items','/variant'].includes(route)
      const importing=method==='POST'&&route==='/practice-item'&&!url.search
      if (!readable&&!importing) throw new CatalogError(403,'הקטלוג לקריאה בלבד')
      const session=sessions.get(handle)
      if (!session) throw new CatalogError(401,'תוקף החיבור הסתיים. התחברו מחדש.')
      const {jwt}=session
      const q=url.searchParams
      if (route==='/channels') {
        const r=await remote('/admin/sales-channels',params({fields:'id,name,is_disabled',limit:100}),jwt)
        return respond(200,{channels:(r.sales_channels||[]).filter(c=>c.is_disabled===false).map(choice).filter(Boolean)})
      }
      if (route==='/locations') {
        if (!id(q.get('channel'))) throw new CatalogError(400,'בחרו ערוץ מכירה')
        const r=await locations(jwt,q.get('channel'),{limit:100})
        return respond(200,{locations:(r.stock_locations||[]).filter(l=>linked(l,q.get('channel'))).map(choice).filter(Boolean)})
      }
      if (route==='/items') {
        const channel=q.get('channel'), location=q.get('location')
        await requireLocation(jwt,channel,location)
        const term=clean(q.get('q'),100), offset=Number(q.get('offset')||0)
        if(!Number.isSafeInteger(offset)||offset<0||offset>10000)throw new CatalogError(400,'עמוד קטלוג לא תקין')
        if(q.get('scan')==='1') return respond(200,{products:term?(await byCode(jwt,channel,term)).map(shape).filter(Boolean):[],more:false})
        const r=await listProducts(jwt,channel,{q:term||undefined,limit:24,offset})
        let rows=r.products||[]
        if(term&&offset===0&&!rows.length)rows=await byCode(jwt,channel,term)
        return respond(200,{products:rows.map(shape).filter(Boolean),more:offset+24<r.count})
      }
      const selection=importing?await readBody(req):Object.fromEntries(q)
      if (!selection || !id(selection.product) || !id(selection.variant)) throw new CatalogError(400,'בחרו מוצר ווריאציה')
      const details=await inspect(jwt,selection.channel,selection.location,selection.product,selection.variant)
      if (!importing) return respond(200,details)
      if (sessions.get(handle)!==session || session.expires <= Date.now())
        throw new CatalogError(401,'תוקף החיבור הסתיים. התחברו מחדש.')
      if (details.stock === 0) throw new CatalogError(409,'אין מלאי זמין במיקום שנבחר')
      if (details.amount > 300000) throw new CatalogError(409,'תקרת עסקת תרגול היא 3,000 ₪.')
      if (selection.expectedAmount !== details.amount) throw new CatalogError(409,'המחיר השתנה. בדקו את המוצר מחדש.')
      const practiceAuth=req.headers['x-pos-practice-auth']
      if (!/^Bearer [a-zA-Z0-9._-]+$/.test(practiceAuth||''))
        throw new CatalogError(401,'פתחו את קופת התרגול לפני הוספה לסל')
      const key=createHash('sha256').update(JSON.stringify([selection.channel,selection.location,
        selection.product,selection.variant,details.amount])).digest('hex').slice(0,32)
      const local=await fetch(practice+'/admin/pos-demo-catalog-import', {
        method:'POST', headers:{
          'Content-Type':'application/json', Authorization:practiceAuth,
          'X-Pos-Catalog-Bridge':fs.readFileSync(bridgeKeyPath,'utf8')
        },
        body:JSON.stringify({key,title:details.title,variantTitle:details.variantTitle,amount:details.amount}),
        redirect:'error',signal:AbortSignal.timeout(20000)
      })
      if (!local.ok) throw new CatalogError(local.status===401?401:502,'לא ניתן להכין את מוצר התרגול')
      const {variantId}=await local.json()
      if(!id(variantId))throw new CatalogError(502,'מוצר התרגול לא אומת')
      return respond(200,{variantId})
    } catch(error) {
      return respond(error instanceof CatalogError?error.status:503,{
        message:error instanceof CatalogError?error.message:'לא ניתן להתחבר לקטלוג כרגע'
      })
    }
  }
}
