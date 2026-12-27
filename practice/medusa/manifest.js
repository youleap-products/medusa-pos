// Scoped practice fixture: a single registered SKU per order, at most three units.
// IDs, not variant or row position, link each item across separate workflows.
const integer = x => typeof x === 'number' && Number.isSafeInteger(x) ? x :
  (typeof x === 'string' && /^[1-3](?:\.0+)?$/.test(x) ? Number(x) : NaN)
const units = lines => lines?.reduce((sum,line)=>sum+line.quantity,0) ?? 0
function canonical(items, field='id'){
  if(!Array.isArray(items) || !items.length || items.length>3)return null
  const seen=new Set(), result=[]
  for(const item of items){
    const id=item?.[field],quantity=integer(item?.quantity)
    if(typeof id!=='string'||!id||id!==id.trim()||seen.has(id)||!(quantity>=1&&quantity<=3))return null
    seen.add(id)
    result.push({id,quantity})
  }
  return units(result)<=3?result.sort((a,b)=>a.id<b.id?-1:1):null
}
function same(a,b,field='id'){
  const x=canonical(a),y=canonical(b,field)
  return !!(x&&y&&x.length===y.length&&x.every((line,i)=>line.id===y[i].id&&line.quantity===y[i].quantity))
}
const minor = value => {
  if (value == null || !/^-?\d+(\.\d{1,2}0*)?$/.test(String(value))) return NaN
  const n = Math.round(Number(value) * 100)
  return Number.isSafeInteger(n) ? n : NaN
}
const unit = seed => seed?.unitMinor ?? 100000
const rowsFor = (db,order) => db('order_item as i').join('order_line_item as l','l.id','i.item_id')
  .where({'i.order_id':order.id,'i.version':order.version}).whereNull('i.deleted_at').whereNull('l.deleted_at')
async function scope(db, order, seed){
  if(!order)return null
  const rows=await rowsFor(db,order).distinct('l.variant_id')
  if(rows.length!==1)return null
  const variant=rows[0].variant_id
  if(variant===seed.variant)return seed
  const entry=await db.withSchema('qa_pos').table('migration_variants').where({variant}).first()
  return entry ? {...seed,variant,inventory:entry.inventory,unitMinor:entry.amount} : null
}
async function scopeFor(db,id,seed){
  const order=await db('order').where({id}).whereNull('deleted_at').select('id','version').first()
  return scope(db,order,seed)
}
const heldFor=(trx,draft,seed)=>trx('qa_pos.owners as h').join('order as o','o.id','h.draft')
  .whereNot('h.draft',draft).whereNotIn('h.draft',trx('qa_pos.register').select('order_id').whereNotNull('payment'))
  .whereExists(rowsFor(trx,{id:trx.ref('o.id'),version:trx.ref('o.version')}).where('l.variant_id',seed.variant).select('l.id'))
  .select('h.line','h.qty','h.lines')
function orderLines(items,seed){
  const lines=canonical(items)
  if(!seed||!lines||items.some(item=>item.variant_id!==seed.variant || minor(item.unit_price??item.base_price)!==unit(seed)))return null
  return lines
}
// The Medusa module returns BigNumber, unlike HTTP JSON and PostgreSQL.
// Normalize only trusted module results. The database is checked separately.
function fromMedusa(items,seed){
  return !Array.isArray(items)?null:orderLines(items.map(x=>({...x,id:x.id,variant_id:x.variant_id,unit_price:Number(x.unit_price),quantity:Number(x.quantity)})),seed)
}
async function read(db,order,seed,lock=false){
  if(!order||!seed)return null
  const q=rowsFor(db,order)
    .select('i.item_id as id','i.quantity','i.unit_price','l.unit_price as base_price','l.variant_id')
  return orderLines(await (lock?q.forUpdate():q),seed)
}
function matches(owner,lines){
  const list=canonical(owner?.lines)
  return !!(list&&owner.line===list[0].id&&owner.qty===units(list)&&same(list,lines))
}
function outstanding(lines,reservations,seed){
  const missing=new Map(lines.map(x=>[x.id,x]))
  for(const row of reservations){
    const expected=missing.get(row.line_item_id)
    if(!expected||expected.quantity!==integer(row.quantity)||row.location_id!==seed.location||
        row.inventory_item_id!==seed.inventory)return null
    missing.delete(row.line_item_id)
  }
  return [...missing.values()]
}
async function unreserved(db,lines,seed){
  const rows=await db('reservation_item').whereIn('line_item_id',lines.map(x=>x.id)).whereNull('deleted_at')
  return outstanding(lines,rows,seed)
}
async function available(db,stock,lines,held,seed){
  if(!stock||!lines||held.some(h=>!matches(h,h.lines)))return false
  const all=[...lines,...held.flatMap(h=>h.lines)]
  if(new Set(all.map(x=>x.id)).size!==all.length)return false
  // Stock.reserved_quantity already includes live reservations on these drafts.
  const missing=await unreserved(db,all,seed)
  const onHand=Number(stock.stocked_quantity),reserved=Number(stock.reserved_quantity)
  return !!missing&&stock.stocked_quantity!=null&&stock.reserved_quantity!=null&&
    Number.isSafeInteger(onHand)&&Number.isSafeInteger(reserved)&&
    reserved>=units(all)-units(missing)&&onHand-reserved>=units(missing)
}
async function prepared(db,fid,lines,seed){
  const items=await db('fulfillment_item').where({fulfillment_id:fid}).whereNull('deleted_at')
  return same(lines,items,'line_item_id')&&items.every(x=>x.inventory_item_id===seed.inventory)
}
function received(lines,rows){
  return same(lines,rows,'item_id')&&rows.every(row=>integer(row.received_quantity)===integer(row.quantity)&&Number(row.damaged_quantity)===0)
}
module.exports={minor,unit,heldFor,scope,scopeFor,fromMedusa,canonical,units,same,orderLines,read,matches,outstanding,unreserved,available,prepared,received}
