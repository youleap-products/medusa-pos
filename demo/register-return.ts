// Invoked under the register's PostgreSQL lock, after server-side manager approval.
// Each request names one SKU. The durable return ID binds its single manual refund.
import {strict as assert} from 'node:assert';
import type {MedusaContainer} from '@medusajs/framework/types';
import {ContainerRegistrationKeys, Modules} from '@medusajs/framework/utils';
import {
  beginReturnOrderWorkflow, requestItemReturnWorkflow, confirmReturnRequestWorkflow,
  beginReceiveReturnWorkflow, receiveItemReturnRequestWorkflow, dismissItemReturnRequestWorkflow,
  confirmReturnReceiveWorkflow, refundPaymentWorkflow,
} from '@medusajs/medusa/core-flows';
import {parseRegisterCart} from './register-cart';

const marker='you-pos-register-v1-north';
const north='You POS HYP Demo north';
type Cart=ReturnType<typeof parseRegisterCart>;
export type RegisterReturnRequest={
  id:string; itemId:string; quantity:number; condition:'good'|'damaged';
  cashAgorot:number; cardAgorot:number;
};
export type RegisterReturn=RegisterReturnRequest & {
  returnId:string; state:'open'|'requested'|'received'|'refunded'; refundId:string|null;
};
const refundKey=(id:string)=>marker+'-'+id;

// Pending receipts reserve the same goods and tender as completed refunds.
function checkAllocations(cart:Cart, requests:RegisterReturnRequest[]) {
  let cash=cart.cashAgorot, card=cart.cardAgorot;
  const available=new Map(cart.lines.map(l=>[l.id,l.quantity]));
  const ids=new Set<string>();
  for (const r of requests) {
    assert.ok(r && typeof r.id==='string' && /^[A-Za-z0-9_:-]{1,128}$/.test(r.id) && !ids.has(r.id));
    ids.add(r.id);
    const line=cart.lines.find(l=>l.id===r.itemId);
    assert.ok(line && Number.isSafeInteger(r.quantity) && r.quantity>0 &&
      (r.condition==='good' || r.condition==='damaged'));
    const left=available.get(r.itemId)!-r.quantity;
    assert.ok(left>=0);
    available.set(r.itemId,left);
    assert.ok(Number.isSafeInteger(r.cashAgorot) && r.cashAgorot>=0 &&
      Number.isSafeInteger(r.cardAgorot) && r.cardAgorot>=0 &&
      r.cashAgorot+r.cardAgorot===line.unitAgorot*r.quantity);
    cash-=r.cashAgorot;
    card-=r.cardAgorot;
    assert.ok(cash>=0 && card>=0);
  }
}

async function context(container:MedusaContainer, orderId:string, cart:Cart) {
  if (process.env.POS_DEMO_REGISTER!=='yes' || process.env.POS_DEMO_CYCLE!=='yes' ||
      process.env.POS_DEMO_SEED!=='yes' || process.env.NODE_ENV==='production')
    throw Error('REGISTER_DEMO_DISABLED');
  assert.deepEqual(parseRegisterCart(cart),cart);
  assert.match(orderId,/^order_[a-zA-Z0-9_-]+$/);
  const stores=await container.resolve(Modules.STORE).listStores();
  assert.deepEqual(stores.map(s=>s.name),['You POS HYP Demo']);
  const query=container.resolve(ContainerRegistrationKeys.QUERY);
  async function one(entity:string,filters:Record<string,string>) {
    const {data}=await query.graph({entity,filters,fields:['id'],pagination:{take:2}});
    assert.ok(data.length===1 && data[0].id);
    return data[0].id as string;
  }
  const locationId=await one('stock_location',{name:north});
  const channel=await one('sales_channel',{name:north});
  const {data:[order]}=await query.graph({entity:'order',filters:{id:orderId},fields:[
    'id','metadata','is_draft_order','currency_code','sales_channel_id','canceled_at','customer_id',
    'items.id','items.variant_id','items.unit_price','fulfillments.id','fulfillments.location_id',
    'fulfillments.canceled_at','fulfillments.delivered_at','fulfillments.metadata',
    'fulfillments.items.line_item_id','fulfillments.items.quantity','payment_collections.payments.id',
  ]});
  assert.ok(order?.id===orderId && order.metadata?.pos_demo===marker && !order.is_draft_order &&
    !order.canceled_at && order.currency_code==='ils' && order.sales_channel_id===channel);
  const saved=order.metadata.pos_cart;
  assert.ok(saved && typeof saved==='object');
  const legacy=!Object.hasOwn(saved,'cashAgorot') && !Object.hasOwn(saved,'cardAgorot');
  assert.deepEqual(legacy ? {...saved,cashAgorot:cart.totalAgorot,cardAgorot:0} : saved,cart);
  const email='pos-demo-'+cart.customerId.slice(9).padStart(4,'0')+'@example.invalid';
  assert.equal(order.customer_id,await one('customer',{email}));
  const f=order.fulfillments?.[0];
  assert.ok(order.fulfillments?.length===1 && f?.delivered_at && !f.canceled_at &&
    f.location_id===locationId && f.metadata?.pos_demo===marker && f.items.length===cart.lines.length);
  const lines=new Map<string,string>();
  for (const line of cart.lines) {
    const variant=await one('variant',{sku:'DEMO-000'+line.id.slice(5)});
    const item=order.items.find(i=>i.variant_id===variant);
    assert.ok(item?.id && Number(item.unit_price)===line.unitAgorot/100 &&
      f.items.some(i=>i.line_item_id===item.id && Number(i.quantity)===line.quantity));
    lines.set(line.id,item.id);
  }
  const payments=order.payment_collections.flatMap(c=>c.payments??[]);
  assert.equal(payments.length,1);
  const paymentId=payments[0].id;
  const payment=await container.resolve(Modules.PAYMENT).retrievePayment(paymentId,{relations:['captures']});
  assert.ok(payment.provider_id==='pp_system_default' && payment.currency_code==='ils' &&
    !payment.canceled_at && payment.captures?.length===1 && Number(payment.amount)===cart.totalAgorot/100 &&
    Number(payment.captures[0].amount)===cart.totalAgorot/100);

  async function list():Promise<RegisterReturn[]> {
    const {data:returns}=await query.graph({entity:'return',filters:{order_id:orderId},fields:[
      'id','metadata','status','location_id','order_id','created_at','items.item_id','items.quantity',
      'items.received_quantity','items.damaged_quantity',
    ]});
    const {data:refunds}=await query.graph({entity:'refund',filters:{payment_id:paymentId},
      fields:['id','amount','status','idempotency_key']});
    returns.sort((a,b)=>Number(new Date(a.created_at))-Number(new Date(b.created_at)) || a.id.localeCompare(b.id));
    const result:RegisterReturn[]=[];
    for (const r of returns) {
      assert.ok(r.id && r.order_id===orderId && r.location_id===locationId &&
        r.metadata?.pos_demo===marker && r.metadata?.approved_by==='manager-north' && ['open','requested','received'].includes(r.status));
      const request=r.metadata.pos_return as RegisterReturnRequest;
      assert.ok(request && typeof request==='object');
      const {id,itemId,quantity,condition,cashAgorot,cardAgorot}=request;
      assert.deepEqual(request,{id,itemId,quantity,condition,cashAgorot,cardAgorot});
      const received=r.status==='received';
      if (r.status!=='open') {
        const item=r.items?.[0];
        assert.ok(r.items?.length===1 && item?.item_id===lines.get(itemId) && Number(item.quantity)===quantity &&
          Number(item.received_quantity)===(received ? quantity : 0) &&
          Number(item.damaged_quantity)===(received && condition==='damaged' ? quantity : 0));
      }
      const refund=refunds.find(p=>p.idempotency_key===refundKey(r.id));
      if (refund) assert.ok(received && refund.status==='succeeded' && refund.id &&
        Number(refund.amount)===(cashAgorot+cardAgorot)/100);
      result.push({...request,returnId:r.id,refundId:refund?.id??null,
        state:refund ? 'refunded' : r.status as RegisterReturn['state']});
    }
    checkAllocations(cart,result);
    assert.equal(result.filter(r=>r.refundId).length,refunds.length);
    assert.ok(result.filter(r=>r.state!=='refunded').length<=1);
    return result;
  }
  return {list,lines,locationId,paymentId,query};
}

export async function listRegisterReturns(container:MedusaContainer, orderId:string, cart:Cart) {
  return (await context(container,orderId,cart)).list();
}

export async function returnSale(container:MedusaContainer, orderId:string, cart:Cart,
  request:RegisterReturnRequest, readOnly:boolean):Promise<RegisterReturn[]> {
  assert.equal(typeof readOnly,'boolean');
  const {list,lines,locationId,paymentId,query}=await context(container,orderId,cart);
  const {id,itemId,quantity,condition,cashAgorot,cardAgorot}=request;
  assert.deepEqual(request,{id,itemId,quantity,condition,cashAgorot,cardAgorot});
  const history=await list();
  const found=history.find(r=>r.id===id);
  if (found) {
    const {returnId,refundId,state,...persisted}=found;
    assert.deepEqual(request,persisted);
    if (state==='refunded') return history;
  } else {
    assert.ok(history.every(r=>r.state==='refunded'));
    checkAllocations(cart,[...history,request]);
  }
  if (readOnly) return history;
  if (!found) await beginReturnOrderWorkflow(container).run({input:{
    order_id:orderId,location_id:locationId,metadata:{pos_demo:marker,pos_return:request,approved_by:'manager-north'},
  }});
  async function reload() {
    const row=(await list()).find(r=>r.id===id);
    assert.ok(row);
    return row;
  }
  let current=found??await reload();
  const return_id=current.returnId;
  const lineId=lines.get(itemId)!;
  const items=[{id:lineId,quantity}];

  // After a restart, never append a second order change to an in-flight receipt.
  async function needsItem(receiving:boolean) {
    const {data}=await query.graph({entity:'order_change',filters:{order_id:orderId,status:['pending','requested']},
      fields:['id','change_type','return_id','actions.action','actions.details']});
    if (receiving && !data.length) {
      await beginReceiveReturnWorkflow(container).run({input:{return_id}});
      return true;
    }
    const change=data[0];
    assert.ok(data.length===1 && change.return_id===return_id &&
      change.change_type===(receiving ? 'return_receive' : 'return_request'));
    if (!change.actions?.length) return true;
    const expected=!receiving ? 'RETURN_ITEM' :
      condition==='damaged' ? 'RECEIVE_DAMAGED_RETURN_ITEM' : 'RECEIVE_RETURN_ITEM';
    const action=change.actions[0];
    assert.ok(change.actions.length===1 && action.action===expected &&
      action.details?.reference_id===lineId && Number(action.details?.quantity)===quantity);
    return false;
  }
  if (current.state==='open') {
    if (await needsItem(false)) await requestItemReturnWorkflow(container).run({input:{return_id,items}});
    await confirmReturnRequestWorkflow(container).run({input:{return_id}});
    current=await reload();
  }
  if (current.state==='requested') {
    if (await needsItem(true)) {
      if (condition==='damaged') await dismissItemReturnRequestWorkflow(container).run({input:{return_id,items}});
      else await receiveItemReturnRequestWorkflow(container).run({input:{return_id,items}});
    }
    await confirmReturnReceiveWorkflow(container).run({input:{return_id}});
    current=await reload();
  }
  if (current.state==='received') {
    await refundPaymentWorkflow(container).run({input:{
      payment_id:paymentId,amount:(cashAgorot+cardAgorot)/100,idempotency_key:refundKey(return_id),
      note:'Synthetic north register return',
    }});
  }
  const result=await list();
  assert.ok(result.some(r=>r.id===id && r.returnId===return_id && r.state==='refunded'));
  return result;
}
