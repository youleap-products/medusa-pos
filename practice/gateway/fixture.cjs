'use strict'
const http=require('node:http')
const channel={id:'sc_fixture',name:'ערוץ בדיקה',is_disabled:false}
const location={id:'sloc_fixture',name:'מיקום בדיקה',sales_channels:[channel]}
const variant={id:'variant_fixture',product_id:'prod_fixture',title:'יחידה',sku:'MIG-TEST-149',barcode:'7290000000149',
  ean:null,upc:null,manage_inventory:true,inventory_items:[{variant_id:'variant_fixture',inventory_item_id:'iitem_fixture',required_quantity:1}],
  prices:[{id:'price_fixture',variant_id:'variant_fixture',currency_code:'ils',amount:149.9,min_quantity:null,max_quantity:null,rules:{}}]}
const product={id:'prod_fixture',title:'מוצר בדיקה Migrationtest',variants:[variant]}
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1:19888'),q=url.searchParams
  function json(value,status=200){
    res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value))
  }
  if(req.method==='GET'&&url.pathname==='/health')return res.end('OK')
  if(req.method==='POST'&&url.pathname==='/auth/user/emailpass')return json({token:'fixture-token'})
  if(req.method!=='GET'||req.headers.authorization!=='Bearer fixture-token')return json({denied:true},403)
  function result(key,rows){return json({[key]:rows,count:rows.length,limit:24,offset:0})}
  if(url.pathname==='/admin/sales-channels')return result('sales_channels',[channel])
  if(url.pathname==='/admin/stock-locations')return result('stock_locations',q.get('sales_channel_id')===channel.id?[location]:[])
  if(url.pathname==='/admin/products'){
    const term=q.get('q')||[...q].find(([k])=>k.includes('[barcode]'))?.[1]
    return result('products',q.get('sales_channel_id')===channel.id&&(!term||[product.title,variant.barcode].some(x=>x.includes(term)))?[product]:[])
  }
  if(url.pathname==='/admin/product-variants')return result('variants',[variant])
  if(url.pathname==='/admin/inventory-items/iitem_fixture/location-levels')return result('inventory_levels',
    q.get('location_id')===location.id?[{inventory_item_id:'iitem_fixture',location_id:location.id,stocked_quantity:7,reserved_quantity:2}]:[])
  return json({unsupported:true},404)
})
if (require.main === module) server.listen(Number(process.env.POS_FIXTURE_PORT || 19888),'127.0.0.1')
module.exports = server
