const R=require('./stock')
const M=require(process.cwd()+'/manifest.js')
// One fully received synthetic return for a delivered sale. Only the local
// system provider is recognised. Neither inspection nor repair invokes it.
const s = require(process.cwd() + '/seed.json')
const table = (db, name) => db.withSchema('qa_pos').table(name)
const note = id => 'qa-refund:' + id
const minor = value => {
  if (value == null || !/^-?\d+(\.\d{1,2}0*)?$/.test(String(value))) return NaN
  const result = Math.round(Number(value) * 100)
  return Number.isSafeInteger(result) ? result : NaN
}
const single = rows => rows.length === 1 ? rows[0] : null

// Reads run inside the same shift lock as close and the refund claim. Use
// the stored payment reference, never just "most recent matching amount".
async function inspect(trx, sale, shift) {
  if (!shift || shift.clerk !== s.user || shift.site !== s.location || shift.station !== 'demo-01') return null
  const owner = await table(trx, 'owners').where({ draft: sale, clerk: s.user, shift_id: shift.id }).first()
  if (!owner || owner.active || owner.review || !owner.sealed || !owner.pending) return null
  if (await table(trx, 'draft_writes').where({ draft: sale }).first()) return null
  const scope=await M.scopeFor(trx,sale,s)
  if(!scope)return null
  const reg = await table(trx, 'register').where({ order_id: sale, actor: s.user, state: 'delivered' }).first()
  const doc = reg?.doc
  if (!reg || doc?.type !== 'demo-only' || doc.location !== s.location || !doc.delivered_at || doc.order !== sale ||
      doc.qty !== owner.qty || doc.amount !== reg.amount || doc.currency !== 'ils' || reg.amount !== owner.qty * M.unit(scope) ||
      !Array.isArray(owner.parts) || owner.parts.length < 1 || owner.parts.length !== reg.parts.length) return null
  const parts = []
  for (const [index, part] of owner.parts.entries()) {
    const posted = reg.parts[index]
    if (!part.ref || parts.some(x => x.ref === part.ref) || !['cash','card'].includes(part.method) ||
        part.amount !== posted.amount || part.uid !== posted.uid || part.method !== posted.method ||
        !Number.isSafeInteger(part.amount) || part.amount < 1) return null
    parts.push({ ref: part.ref, amount: part.amount, method: part.method, refunded: 0 })
  }
  if (parts.reduce((a,b) => a+b.amount,0) !== reg.amount) return null
  const payment = single((await trx.raw(`
    select pc.captured_amount, pc.refunded_amount, p.id, p.provider_id, pc.currency_code,
      os.totals->>'pending_difference' as balance from "order" o
    join order_summary os on os.order_id=o.id and os.version=o.version and os.deleted_at is null
    join order_payment_collection op on op.order_id=o.id and op.deleted_at is null
    join payment_collection pc on pc.id=op.payment_collection_id and pc.deleted_at is null
    join payment p on p.payment_collection_id=pc.id and p.canceled_at is null and p.deleted_at is null
    join order_fulfillment ofl on ofl.order_id=o.id and ofl.deleted_at is null
    join fulfillment f on f.id=ofl.fulfillment_id and f.deleted_at is null
    where o.id=? and o.status='completed' and o.deleted_at is null and o.currency_code='ils'
      and o.region_id=? and o.customer_id=? and o.sales_channel_id=?
      and f.id=? and f.location_id=? and f.delivered_at is not null and f.canceled_at is null`,
    [sale, s.region, s.customer, s.channel, doc.fulfillment, s.location])).rows)
  if (!payment || payment.id !== reg.payment || payment.provider_id !== 'pp_system_default' ||
      payment.currency_code !== 'ils' || minor(payment.captured_amount) !== reg.amount) return null
  const returned = single(await trx('return').where({ order_id: sale }).whereNull('deleted_at'))
  if (returned?.status !== 'received' || returned.location_id !== s.location) return null
  const items = await trx('return_item').where({ return_id: returned.id }).whereNull('deleted_at')
  if (!M.matches(owner,owner.lines) || !M.received(owner.lines,items) ||
      (owner.lines.length>1 && !M.matches(owner,doc.lines)) ||
      !(await M.prepared(trx,doc.fulfillment,owner.lines,scope)) ||
      !(await table(trx,'pickup_attempts').where({sale,actor:s.user,location:s.location,status:'confirmed',fulfillment_id:doc.fulfillment}).first())) return null
  if (R.enabled() && (await R.inspect(trx,sale,shift))?.state !== 'received') return null
  const attempts = await table(trx, 'refund_attempts').where({ sale }).orderBy('seq')
  const refunds = await trx('refund').where({payment_id: payment.id}).whereNull('deleted_at')
  const capture = single(await trx('capture').where({payment_id: payment.id}).whereNull('deleted_at'))
  const ledger = await trx('order_transaction').where({order_id:sale}).whereNull('deleted_at')
  const original = single(ledger.filter(t => t.reference === 'capture'))
  if (!original || !capture || original.reference_id !== capture.id || minor(original.amount) !== reg.amount ||
      minor(capture.amount) !== reg.amount || ledger.some(t => t.currency_code !== 'ils')) return null
  let credited = 0, posted = 0, pending = null, refundCount = 0, entryCount = 1
  const history = []
  for (const a of attempts) {
    const part = parts.find(t => t.ref === a.part)
    if (pending || !part || a.actor !== s.user || a.shift_id !== shift.id || a.payment !== payment.id ||
        a.return_id !== returned.id || a.method !== part.method || a.prior !== part.refunded ||
        a.amount + a.prior > part.amount || a.amount <= 0) return null
    const detail = { id:a.id, part:a.part, amount:a.amount, prior:a.prior, method:a.method }
    const refund = refunds.find(r => r.note === note(a.id))
    if (!refund) {
      if (a.state === 'refunded') return null
      pending = { ...detail, state:'uncertain', refund:null }
      continue
    }
    if (refund.created_by !== s.user || minor(refund.amount) !== a.amount) return null
    refundCount++
    credited += a.amount
    const entries = ledger.filter(t => t.reference === 'refund' && t.reference_id === refund.id)
    if (entries.length > 1 || (entries.length && minor(entries[0].amount) !== -a.amount)) return null
    if (entries.length) {
      entryCount++
      posted += a.amount
    }
    if (a.state !== 'refunded') {
      pending = { ...detail, state:entries.length ? 'posted' : 'credited', refund:refund.id }
      continue
    }
    if (a.refund_id !== refund.id || !entries.length) return null
    part.refunded += a.amount
    history.push({ ...detail, refund:refund.id, reconciled:a.reconciled })
  }
  if (refundCount !== refunds.length || entryCount !== ledger.length ||
      minor(payment.refunded_amount) !== credited || minor(payment.balance) !== posted-reg.amount) return null
  return {
    sale, shift:shift.id, closed:!!shift.closed, payment:payment.id, returned:returned.id, clerk:s.user,
    location:s.location, currency:'ils', customer:s.customer, station:shift.station,
    parts, history, pending, amount:reg.amount, balance:reg.amount-posted,
  }
}
module.exports = { table, note, inspect }
