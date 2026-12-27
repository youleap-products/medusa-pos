// Check the journal against the approved split before treating a handover
// or return as evidence. Existing approved and then removed parts are not
// new tenders. The reference on each remaining part is checked in its sale.
function consistent(owner,reg,attempts,receipts){
 const parts=owner?.parts
 if(!Array.isArray(parts)||!parts.length||parts.length>8||
   !Array.isArray(reg?.parts)||reg.parts.length!==parts.length||
   !Array.isArray(attempts)||!Array.isArray(receipts)||!Number.isSafeInteger(reg.amount))return false
 const active=new Map(),removed=new Set()
 // Refuse to infer a net payment from incomplete attempts or a second
 // removal. A declined operation has no effect on an approved part.
 for(const t of attempts){
   if(t?.state==='declined')continue
   if(t?.state!=='approved'||!t.part?.ref)return false
   if(t.operation==='take'){
     if(t.id!==t.part.ref||active.has(t.id))return false
     active.set(t.id,t)
   }else if(t.operation!=='remove')return false
 }
 for(const t of attempts){
   if(t.state!=='approved'||t.operation!=='remove')continue
   const take=active.get(t.part.ref)
   if(!take||removed.has(t.part.ref)||take.part.method!==t.part.method||
      take.part.amount!==t.part.amount||take.uid!==t.uid||take.uid!==(t.part.uid??null))return false
   removed.add(t.part.ref)
 }
 if(parts.length!==active.size-removed.size)return false
 const refs=new Set(),cards=new Set()
 let total=0
 for(const [index,p] of parts.entries()){
   const posted=reg.parts[index]
   if(!p||!posted||!['cash','card'].includes(p.method)||!Number.isSafeInteger(p.amount)||p.amount<=0||
      !p.ref||typeof p.ref!=='string'||refs.has(p.ref)||posted.method!==p.method||
      posted.amount!==p.amount||posted.uid!==p.uid)return false
   const t=active.get(p.ref)
   if(!t||removed.has(p.ref)||t.part.amount!==p.amount||t.part.method!==p.method||t.uid!==(p.uid??null))return false
   if(p.method==='card'){
     if(typeof p.uid!=='string'||!/^mock-uid-[0-9]+$/.test(p.uid)||cards.has(p.uid))return false
     cards.add(p.uid)
   }else if(p.uid!==undefined)return false
   refs.add(p.ref)
   total+=p.amount
 }
 return total===reg.amount&&receipts.length===cards.size&&receipts.every(row=>cards.delete(row?.uid))
}
module.exports={consistent}
