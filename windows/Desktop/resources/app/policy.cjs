'use strict'
const {origin}=require('./service.cjs')
const pages = new Set(['/', '/local','/products','/cart','/scan','/product-details','/customer-lookup',
  '/orders','/settings','/settings/hardware','/settings/opening-shift','/settings/terminal','/settings/stock-location',
  '/settings/region','/settings/sales-channel','/settings/create-region','/settings/create-sales-channel',
  '/settings/create-stock-location','/setup-wizard','/login'])
function local(raw) {
  try {
    const u = new URL(raw)
    if(u.protocol==='http:' && u.origin===origin && !u.username && !u.password) return u
  } catch {}
}
function route(raw) {
  const p = local(raw)?.pathname
  return !!p && (pages.has(p) || /^\/(orders|checkout)\/[A-Za-z0-9_-]+\/?$/.test(p) || /^\/\(tabs\)\/(cart|settings|scan|orders|products)$/.test(p))
}
function allow({url,resourceType:type,method}) {
  if(type==='mainFrame') return method==='GET' && route(url)
  if(type==='subFrame' || type==='webSocket') return false
  if(['image','font','media'].includes(type) && /^(data:|blob:)/.test(url)) return true
  const p = local(url)?.pathname
  if(!p || /%2f|%5c/i.test(p)) return false
  if(p.startsWith('/admin/') || p.startsWith('/auth/')) return true
  if(p==='/desk/session') return method==='POST'
  return method==='GET' && (/^\/(assets|_expo)\//.test(p) || ['/desk/enter.js','/desk/labels.png','/favicon.ico','/ready','/metadata.json'].includes(p))
}
module.exports={allow,route,local}
