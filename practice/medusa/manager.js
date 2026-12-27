// POS-11 only in the synthetic register. No discount/refund/real payment path.
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual: eq } = require('node:util')
const M=require('./manifest')
const T=require('./terminal')
const s=require('./seed.json')
const table=(trx,n)=>trx.withSchema('qa_pos').table(n)
const enabled=()=>process.env.POS_DEMO_MANAGER==='1'&&T.enabled()
const reason='change-payment-method'
const seconds=120 // local fixture policy only
async function install(db){
  await db.raw(`create table qa_pos.manager_authority (
    supervisor text primary key, location text not null, station text not null,
    action text not null check (action='remove-card'), enabled boolean not null default true)`)
  await table(db,'manager_authority').insert({supervisor:s.other,location:s.location,station:'demo-01',action:'remove-card'})
  await db.raw(`create table qa_pos.manager_grants(
    id uuid primary key, draft text not null, session uuid not null,
    shift_id uuid not null references qa_pos.shifts(id), clerk text not null, supervisor text,
    context jsonb not null, state text not null check(state in ('pending','approved','revoked','denied','used','expired')),
    created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
    used_for uuid unique references qa_pos.attempts(id) deferrable initially deferred,
    check ((state='used')=(used_for is not null)), check(supervisor is null or supervisor<>clerk),
    check (state not in ('approved','denied','used') or supervisor is not null))`)
  await db.raw("create unique index one_manager_review on qa_pos.manager_grants(draft) where state in ('pending','approved')")
  await db.raw(`create table qa_pos.manager_audit (
    seq bigint generated always as identity primary key, id uuid not null references qa_pos.manager_grants(id),
    draft text not null, shift_id uuid not null, location text not null, clerk text not null, supervisor text,
    actor text not null, event text not null, action text not null check(action='remove-card'),
    reason text not null, amount integer not null check (amount>0), attempted integer, attempt uuid,
    created_at timestamptz not null default clock_timestamp())`)
  await db.raw("create unique index unique_manager_use on qa_pos.manager_audit(id) where event='used'")
}
module.exports.install=install

// Passwords, session keys, card UIDs and PINs never enter the audit.
async function audit(trx,g,event,attempted=null,attempt=null){
  await table(trx,'manager_audit').insert({
    id:g.id,draft:g.draft,shift_id:g.shift_id,location:s.location,clerk:g.clerk,supervisor:g.supervisor??null,
    actor:['approved','denied'].includes(event)?g.supervisor:s.user,
    event,reason,amount:g.context.amount,action:'remove-card',attempted,attempt
  })
}
function valid(value){
  return Number.isSafeInteger(value)&&value>0&&value<=300000
}
function context(owner,shift,ref){
  if(!owner||!shift||owner.clerk!==s.user||owner.shift_id!==shift.id||
    shift.clerk!==s.user||shift.site!==s.location||shift.station!=='demo-01'||shift.closed||
    owner.pending||owner.sealed||owner.review||owner.active||!T.uuid(ref))return null
  const found=owner.parts.filter(p=>p.method==='card'&&p.ref===ref)
  if(found.length!==1||!valid(found[0].amount)||!/^mock-uid-\d{1,24}$/.test(found[0].uid))return null
  return {draft:owner.draft,action:'remove-card',reason,currency:'ils',
    amount:found[0].amount,ref,customer:s.customer,clerk:s.user,location:s.location,
    station:shift.station,shift:shift.id,version:owner.version,lines:owner.lines,parts:owner.parts}
}
async function supervisor(trx){
  if(!s.other||s.other===s.user)return false
  const role=await table(trx,'manager_authority').where({supervisor:s.other,station:'demo-01',
    location:s.location,action:'remove-card',enabled:true}).forUpdate().first()
  return !!role
}
async function close(trx,g,event,state='revoked',attempted=null){
  await table(trx,'manager_grants').where({id:g.id}).update({state})
  await audit(trx,g,event,valid(attempted)?attempted:null)
  return null
}
const unexpired=trx=>trx.raw('created_at <= clock_timestamp() and expires_at > clock_timestamp()')
async function live(trx,g){
  if(await table(trx,'manager_grants').where({id:g.id}).where(unexpired(trx)).first())return true
  await close(trx,g,'expired','expired')
  return false
}
const view=c=>({action:c.action,reason:c.reason,currency:c.currency,amount:c.amount,
  ref:c.ref,location:c.location,customer:c.customer,clerk:c.clerk})
async function run(trx,draft,session,body){
  if(!enabled()||!T.uuid(session)||!body||!['request','approve','reject'].includes(body.phase))return null
  const o=await trx('order').where({id:draft}).whereNull('deleted_at').forUpdate().first()
  const owner=await table(trx,'owners').where({draft,session,clerk:s.user}).forUpdate().first()
  if(!o||!owner)return null
  const shift=await table(trx,'shifts').where({id:owner.shift_id}).forUpdate().first()
  const grant=()=>table(trx,'manager_grants').where({draft,session,clerk:s.user})
  const active=await grant().whereIn('state',['pending','approved']).forUpdate().first()
  const snapshot=context(owner,shift,body.ref)
  const unchanged=snapshot&&o.status==='draft'&&o.is_draft_order&&o.customer_id===s.customer&&
    o.version===owner.version&&o.sales_channel_id===s.channel&&o.region_id===s.region&&o.currency_code==='ils'&&
    !await table(trx,'draft_writes').where({draft}).first()&&
    !await trx('order_change').where({order_id:draft}).whereIn('status',['pending','requested']).whereNull('deleted_at').first()&&
    M.matches(owner,await M.read(trx,o,s,true))
  if(body.phase==='request'){
    if(!unchanged||!eq(body,{phase:'request',...view(snapshot)})||!await supervisor(trx))return null
    if(active)await close(trx,active,'superseded')
    const id=randomUUID()
    const g={id,draft,session,shift_id:shift.id,clerk:s.user,state:'pending',context:snapshot}
    await table(trx,'manager_grants').insert({...g,context:JSON.stringify(snapshot),
      expires_at:trx.raw("clock_timestamp() + (? * interval '1 second')",[seconds])})
    await audit(trx,g,'requested')
    return {id,draft,state:'pending',...view(snapshot)}
  }
  if(!active||active.id!==body.id||active.state!=='pending')return null
  if(!unchanged||!eq(active.context,snapshot)||!eq(body,{phase:body.phase,id:active.id,pin:body.pin,...view(snapshot)})){
    return close(trx,active,'changed','revoked',body.amount)
  }
  if(!await live(trx,active))return null
  // Explicitly public test PIN. This is a role simulation only, never a Medusa credential.
  if(body.pin!=='823571'||!await supervisor(trx))return close(trx,active,'verification_failed')
  const state=body.phase==='approve'?'approved':'denied'
  if(await grant().where({id:active.id,state:'pending'}).where(unexpired(trx)).update({state,supervisor:s.other})!==1)
    return close(trx,active,'expired','expired')
  await audit(trx,{...active,supervisor:s.other},state)
  return {id:active.id,draft,state,...view(snapshot)}
}
// Called by the existing clerk reservation under its order, owner and shift locks.
// The grant is spent in the same transaction as creating the cancellation attempt.
// Its use authorizes a dispatch only. A confirmed terminal event is still required.
async function consume(trx,owner,shift,part,attempt,id){
  if(!enabled()||!owner||!T.uuid(id)||!T.uuid(attempt))return false
  const query=()=>table(trx,'manager_grants').where({draft:owner.draft,id,
    clerk:s.user,session:owner.session})
  const g=await query().forUpdate().first()
  if(!g)return false
  if(g.state!=='approved'||g.supervisor!==s.other){
    await audit(trx,g,'not_approved');return false
  }
  const snap=context(owner,shift,part.ref)
  if(!snap||!eq(g.context,snap)||!snap.parts.some(p=>eq(p,part))||
    !await supervisor(trx))return close(trx,g,'changed','revoked',part.amount)
  if(await query().where({state:'approved'}).where(unexpired(trx)).update({state:'used',used_for:attempt})!==1)
    return close(trx,g,'expired','expired')
  await audit(trx,g,'used',part.amount,attempt)
  return true
}
Object.assign(module.exports,{enabled,run,consume,context})
