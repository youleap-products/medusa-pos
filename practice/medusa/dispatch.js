// Local returns only. A ticket is admitted and then crossed into "issued"
// under the same shift lock as its stock event. Recovery can block a command
// only before that boundary. No wall clock, timeout or status code is proof.
const R=require('./stock')
const queue=trx=>R.table(trx,'stock_dispatch')
const events=trx=>R.table(trx,'stock_events')
const movement=body=>['request','receive'].includes(body?.action)
const equal=(a,b)=>R.matches(a,b)&&['id','action','request','returned','confirm'].every(k=>a[k]===b[k])
const parent=(b,cmd)=>cmd.action==='request'?
  cmd.request===null&&cmd.returned===null:
  cmd.request===b.request&&cmd.returned===b.returned
const permitted=(b,cmd)=>!b.closed&&R.matches(b,cmd)&&parent(b,cmd)&&
  (cmd.action==='request'?b.state==='available':b.state==='requested')
const validRow=(r,b)=>r.sale===b.sale&&r.shift_id===b.shift&&r.command?.id===r.id&&
  movement(r.command)&&R.valid(r.command)&&R.matches(b,r.command)&&parent(b,r.command)
async function view(trx,sale,shift){
  const book=await R.inspect(trx,sale,shift)
  if(!book)return null
  const pending=await queue(trx).where({sale,state:'waiting'}).first()
  if(!pending)return book
  if(!validRow(pending,book)||!permitted(book,pending.command)||
     await events(trx).where({id:pending.id}).first())return null
  return pending.command.action==='request'?
    {...book,state:'waiting_request',request:pending.id}:
    {...book,state:'waiting_receive',receipt:pending.id}
}
async function status(trx,sale,shift,id){
  const book=await R.inspect(trx,sale,shift)
  if(!book)return null
  const r=await queue(trx).where({id}).first()
  const event=await events(trx).where({id}).first()
  if(r&&!validRow(r,book))return null
  if(!!event!==(r?.state==='issued')||event&&(event.sale!==sale||event.action!==r.command.action))return null
  return {id,sale,shift:shift.id,state:r?.state??'absent',command:r?.command??null}
}
async function admit(trx,sale,body){
  const shift=await R.lock(trx,sale)
  if(!shift)return null
  const existing=await queue(trx).where({id:body.id}).first()
  if(existing){
    if(existing.state!=='issued'||existing.sale!==sale||existing.shift_id!==shift.id||
       !await events(trx).where({sale,id:body.id}).first())return null
    if(movement(body)&&!equal(existing.command,body))return null
    // Existing events can be read or matched, never issued through this path.
    const replay=await R.claim(trx,sale,body)
    if(replay&&!replay.done)throw Error('Unexpected duplicate dispatch')
    return replay
  }
  if(!movement(body)||await events(trx).where({id:body.id}).first())return null
  const book=await view(trx,sale,shift)
  if(!book||!permitted(book,body))return null
  await queue(trx).insert({id:body.id,sale,shift_id:shift.id,command:JSON.stringify(body),state:'waiting'})
  return {waiting:true}
}
async function issue(trx,sale,body){
  const shift=await R.lock(trx,sale)
  if(!shift||shift.closed)return null
  const ticket=await queue(trx).where({id:body.id,sale,state:'waiting',shift_id:shift.id}).first()
  if(!ticket||!equal(body,ticket.command))return null
  if(await events(trx).where({id:body.id}).first())return null
  const claim=await R.claim(trx,sale,body)
  if(!claim)return null
  if(claim.done||await queue(trx).where({id:body.id,sale,state:'waiting'})
       .update({state:'issued',updated:trx.fn.now()})!==1)throw Error('Inconsistent dispatch')
  return claim
}
async function stop(trx,sale,body){
  const shift=await R.lock(trx,sale)
  if(!shift||!movement(body))return null
  const b=await R.inspect(trx,sale,shift)
  if(!b||!R.matches(body,b)||!parent(b,body)||await events(trx).where({id:body.id}).first())return null
  const ticket=await queue(trx).where({id:body.id}).first()
  if(ticket){
    if(!validRow(ticket,b)||!equal(ticket.command,body))return null
    if(ticket.state==='stopped')return {stopped:true}
    if(ticket.state!=='waiting'||!permitted(b,body))return null
    if(await queue(trx).where({id:body.id,sale,state:'waiting'}).update({state:'stopped',updated:trx.fn.now()})!==1)return null
  }else{
    if(shift.closed||body.id===b.request||body.id===b.receipt)return null
    // Packet may still be in transit. Persist the rejection before acknowledging it.
    await queue(trx).insert({id:body.id,sale,shift_id:shift.id,command:JSON.stringify(body),state:'stopped'})
  }
  return {stopped:true}
}
module.exports={view,status,admit,issue,stop}
