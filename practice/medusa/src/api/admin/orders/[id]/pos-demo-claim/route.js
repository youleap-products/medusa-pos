const T=require(process.cwd()+'/terminal.js')
const M=require(process.cwd()+'/manifest.js')
// Closed Medusa fixture. No provider is contacted. Only accept synthetic references.
// Reserve grants one dispatch, never a tender. Only its matching result can change the split.
const { Modules, ContainerRegistrationKeys: K } = require('@medusajs/framework/utils')
const baseSeed = require(process.cwd() + '/seed.json')
const s = baseSeed
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const mock = v => typeof v === 'string' && /^mock-uid-[0-9]{1,24}$/.test(v)
function samePart(a, b) {
  return a && b && a.ref === b.ref && a.method === b.method && a.amount === b.amount && a.uid === b.uid
}
function sameList(a, b) {
  return Array.isArray(b) && a.length === b.length && a.every((p, i) => samePart(p,b[i]))
}
exports.POST = async (req,res) => {
  const reject = status => res.status(status).json({ message:'Reconcile this sale before another payment.' })
  const clerk = req.auth_context?.actor_id
  if (process.env.POS_SYNTHETIC_ONLY !== '1' || clerk !== s.user) return reject(403)
  const draft = req.params.id, db = req.scope.resolve(K.PG_CONNECTION)
  const { phase, session, location, attempt, lookup, operation, outcome, uid, part, previous } = req.body || {}
  if (!uuid(session) || location !== s.location || !['reserve','result','seal','read'].includes(phase) ||
      (phase !== 'seal' && !uuid(attempt))) return reject(400)
  const identity = { draft, session, clerk }
  const header = { draft, session, location, attempt }
  const owns = row => row && row.session === session && row.clerk === clerk
  if (phase === 'read') {
    const row = await db.withSchema('qa_pos').table('attempts').where({ ...identity,id:attempt }).first()
    if (!row) return reject(404)
    return res.json({ ...header, operation: row.operation, state: row.state, count: row.result_count })
  }
  if (phase === 'reserve' && part?.method==='card' &&
      (T.enabled()?req.body.terminal!==T.lane:req.body.terminal!==undefined))return reject(409)
  if (phase === 'reserve' && (!uuid(lookup) || lookup === attempt || lookup === session || !['take','remove'].includes(operation) || !['card','cash'].includes(part?.method) ||
      !Number.isSafeInteger(part.amount) || part.amount < 1 ||
      (operation === 'take' ? (part.ref !== attempt || part.uid !== undefined) :
          (!uuid(part.ref) || (part.method === 'card' ? !mock(part.uid) : part.uid !== undefined))))) return reject(400)
  if (phase === 'result' && (!['approved','declined','unknown'].includes(outcome) ||
       (uid !== undefined && !mock(uid)))) return reject(400)

  const order = await req.scope.resolve(Modules.ORDER).retrieveOrder(draft, {
    relations:['items','items.detail'], select:['id','metadata','is_draft_order','status','region_id','sales_channel_id','customer_id',
      'total','currency_code','items.*','items.detail.*']
  })
  const scope = await M.scopeFor(db,draft,baseSeed)
  if(!scope)return reject(409)
  const lines = M.fromMedusa(order.items,scope), qty = M.units(lines), total = M.minor(order.total)
  const inScope = order.is_draft_order && order.status === 'draft' && order.region_id === s.region &&
      order.sales_channel_id === s.channel && order.customer_id === s.customer && order.currency_code === 'ils' &&
      lines && total === qty*M.unit(scope) && total <= 300000
  try {
    const reply = await db.transaction(async trx => {
      const current = await trx('order').where({id:draft}).whereNull('deleted_at').forUpdate().first()
      if (!current || await trx.withSchema('qa_pos').table('draft_writes').where({draft}).first()) return null
      const table = name => trx.withSchema('qa_pos').table(name)
      const owner = () => table('owners').where({draft})
      const transaction = () => table('attempts').where({ ...identity, id:attempt })
      const row = await owner().forUpdate().first()
      let shift
      if (process.env.POS_DEMO_BOOKS === '1') {
        shift = await table('shifts').where({site:s.location,clerk}).whereNull('closed').forUpdate().first()
        if (!shift || (row && row.shift_id !== shift.id)) return null
      }
      const parts = row?.parts || []
      const record = phase === 'result' ? await transaction().forUpdate().first() : null
      if (phase === 'result') {
        if (!record || record.operation !== operation) return null
        const card = record.part.method === 'card'
        if (card && outcome === 'approved') {
          if (!mock(uid) || (operation === 'remove' && record.part.uid !== uid)) return null
        } else if (uid !== undefined) return null
        if (outcome === 'declined' && (!card || req.body.code !== 'MOCK_DECLINE')) return null
        // A client acknowledgement alone is not evidence of a terminal event.
        if(card&&T.enabled()&&outcome!=='unknown'&&
           (outcome!=='approved'||!await T.verified(trx,record,shift,uid)))return null
        // Identical acknowledgements may be recovered, but no call re-grants dispatch.
        if (record.state === outcome) {
          if ((uid ?? null) !== record.uid) return null
          return { ...header, operation, outcome, uid, recorded:true, count:record.result_count }
        }
        if (!['reserved','unknown'].includes(record.state) || row?.active !== attempt) return null
      }
      if (row && (!owns(row) || row.pending || row.sealed || row.review)) return null
      if (phase !== 'result' && (row?.active || !sameList(parts,previous))) return null
      // One fixture item. Read under the same locks for every lane and every draft.
      const stock = await trx('inventory_level').where({location_id:s.location,inventory_item_id:scope.inventory})
        .whereNull('deleted_at').forUpdate().first()
      const persisted = await M.read(trx,current,scope,true)
      const edit = await trx('order_change').where({order_id:draft}).whereIn('status',['pending','requested'])
        .whereNull('deleted_at').first()
      const unchanged = inScope && !edit && current.status === 'draft' && current.is_draft_order &&
        current.customer_id === s.customer && current.region_id === s.region && current.sales_channel_id === s.channel &&
        current.currency_code === 'ils' && M.same(lines,persisted) &&
        (!row || (row.version === current.version && M.matches(row,lines)))
      const held = await M.heldFor(trx,draft,scope)
      const enough = await M.available(trx,stock,lines,held,scope)
      const sum = parts.reduce((n,p) => n + p.amount,0)
      // Only a basket whose buyer and source still match may acquire or seal a tender.
      // Results and voids must remain reconcilable even when a quote changes.
      if (phase === 'seal' || (phase === 'reserve' && operation === 'take')) {
        if (!await require(process.cwd() + '/imported.js').ready(trx,current,total)) return null
        if (process.env.POS_DEMO_LANES === '1' &&
            !await require(process.cwd() + '/lanes.js').validForTender(trx,draft,order)) return null
        if (process.env.POS_DEMO_SITE === '1' &&
            !await require(process.cwd() + '/site.js').validForTender(trx,draft,current)) return null
      }
      if (phase === 'seal') {
        if (!row || !unchanged || !enough || sum !== total) return null
        await owner().update({sealed:true})
        return {draft, session, location, sealed:true, amount:sum, count:parts.length}
      }
      if (phase === 'reserve') {
        if (!unchanged) return null
        const supervised=process.env.POS_DEMO_MANAGER==='1'&&operation==='remove'&&part.method==='card'
        if(supervised){
          if(!await require(process.cwd()+'/manager.js').consume(trx,row,shift,part,attempt,req.body.manager))return null
        }else if(req.body.manager!==undefined)return null
        if (operation === 'take') {
          if (!enough || parts.length >= 8 || sum + part.amount > total) return null
        } else if (!parts.some(p => samePart(p,part))) return null
        if (!row) await table('owners').insert({...identity, ...(shift?{shift_id:shift.id}:{}), parts:'[]', version:current.version, qty, line:lines[0].id, lines:JSON.stringify(lines)})
        const clean = {method:part.method, amount:part.amount, ref:part.ref, uid:part.uid}
        await table('attempts').insert({...identity, id:attempt, lookup, operation, part:JSON.stringify(clean)})
        await owner().update({ active:attempt })
        const binding=T.enabled()&&part.method==='card'
          ? {terminal:T.lane,clerk,customer:s.customer,shift:shift.id} : {}
        return { ...header, ...binding, ...clean, ...(supervised?{manager:req.body.manager}:{}), operation, recoverable:true, granted:true, count:parts.length }
      }
      if (!record || !row) return null
      const review = !unchanged || (operation === 'take' && !enough)
      const state = review ? 'review' : outcome
      if (state === 'approved') {
        if (operation === 'take') parts.push({...record.part,uid})
        else {
          const index = parts.findIndex(p => samePart(p,record.part))
          if (index < 0) return null
          parts.splice(index,1)
        }
      }
      await transaction().update({state,uid:uid ?? null,result_count:parts.length,changed_at:trx.fn.now()})
      if (review || state === 'unknown') await owner().update({review})
      else if (parts.length) await owner().update({active:null,parts:JSON.stringify(parts)})
      else await owner().del()
      return {...header,operation,outcome:state,uid,recorded:true,count:parts.length}
    })
    if (!reply) return reject(409)
    return res.json(reply)
  } catch (error) {
    // Includes the global mock reference constraint and replay of a reservation id.
    if (error.code === '23505') return reject(409)
    throw error
  }
}

// Read-only recovery. Never accept a lookup key as the write session. Do not expose
// the session, card UID, PAN, other tenders, or the lookup key in the response.
exports.GET = async (req, res) => {
  res.set('Cache-Control','private, no-store')
  const clerk = req.auth_context?.actor_id
  const draft = req.params.id
  const attempt = req.get('X-Pos-Review-Attempt')
  const lookup = req.get('X-Pos-Review-Key')
  const location = req.get('X-Pos-Review-Location')
  const deny = status => res.status(status).json({message:'Attempt cannot be verified.'})
  if (process.env.POS_SYNTHETIC_ONLY !== '1' || clerk !== s.user) return deny(403)
  if (!uuid(lookup) || !uuid(attempt) || location !== s.location) return deny(400)
  const db = req.scope.resolve(K.PG_CONNECTION)
  // One read snapshot. A stale bookmark must never stand for a newer operation.
  const record = await db.raw(`
    select a.operation, a.state, a.part->>'method' as method, a.part->>'amount' as amount,
           case when r.state in ('delivered','delivering') then 'paid' else coalesce(r.state,'unposted') end as ledger, o.status as status,
           o.customer_id, o.region_id, o.sales_channel_id, o.currency_code, o.deleted_at,
           exists(select from qa_pos.attempts t where t.draft=a.draft and t.id<>a.id
                    and t.created_at>=a.created_at) as stale
      from qa_pos.attempts a join "order" o on o.id=a.draft
      left join qa_pos.register r on r.order_id=a.draft
      where a.draft=? and a.id=? and a.lookup=? and a.clerk=?
  `,[draft,attempt,lookup,clerk])
  const row=record.rows[0]
  if (!row) return deny(404)
  if (row.stale || row.customer_id!==s.customer || row.region_id!==s.region ||
      row.sales_channel_id!==s.channel || row.currency_code!=='ils' || row.deleted_at) return deny(409)
  return res.json({
    draft, attempt, clerk, location, operation:row.operation, method:row.method, amount:Number(row.amount),
    state:row.state, ledger:row.ledger, status:row.status,
  })
}
