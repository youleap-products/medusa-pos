// The caller holds withDemoLock and checks manager approval before any write.
// Only a converted north fixture with intact reservations can be canceled here.
import {strict as assert} from 'node:assert';
import type {MedusaContainer} from '@medusajs/framework/types';
import {ContainerRegistrationKeys, Modules, OrderStatus} from '@medusajs/framework/utils';
import {cancelOrderWorkflow} from '@medusajs/medusa/core-flows';
import {parseRegisterCart} from './register-cart';

const marker='you-pos-register-v1-north';
const north='You POS HYP Demo north';
type Cart=ReturnType<typeof parseRegisterCart>;

export async function cancelRegisterOrder(container:MedusaContainer,orderId:string,cart:Cart,
  readOnly:boolean):Promise<{state:'canceled';paid:boolean}> {
  if (process.env.POS_DEMO_REGISTER!=='yes' || process.env.POS_DEMO_CYCLE!=='yes' ||
      process.env.POS_DEMO_SEED!=='yes' || process.env.NODE_ENV==='production')
    throw Error('REGISTER_DEMO_DISABLED');
  assert.equal(typeof readOnly,'boolean');
  assert.match(orderId,/^order_[a-zA-Z0-9_-]{1,128}$/);
  assert.deepEqual(parseRegisterCart(cart),cart);
  const stores=await container.resolve(Modules.STORE).listStores();
  assert.deepEqual(stores.map(s=>s.name),['You POS HYP Demo']);
  const query=container.resolve(ContainerRegistrationKeys.QUERY);
  const inventory=container.resolve(Modules.INVENTORY);
  const payments=container.resolve(Modules.PAYMENT);
  const amount=cart.totalAgorot/100;
  async function one(entity:string,filters:Record<string,string>) {
    const {data}=await query.graph({entity,filters,fields:['id'],pagination:{take:2}});
    assert.ok(data.length===1 && data[0].id);
    return data[0].id as string;
  }
  const channel=await one('sales_channel',{name:north});
  const location=await one('stock_location',{name:north});
  await one('sales_channel_location',{sales_channel_id:channel,stock_location_id:location});
  const email='pos-demo-'+cart.customerId.slice(9).padStart(4,'0')+'@example.invalid';
  const customer=await one('customer',{email});
  const lines=await Promise.all(cart.lines.map(async line=>{
    const sku='DEMO-000'+line.id.slice(5);
    const variant=await one('variant',{sku});
    const stock=await one('inventory_item',{sku});
    return {...line,variant,stock};
  }));

  async function inspect() {
    const {data}=await query.graph({entity:'order',filters:{id:orderId},fields:[
      'id','status','canceled_at','metadata','total','is_draft_order','currency_code',
      'customer_id','sales_channel_id','fulfillments.id','items.id','items.variant_id',
      'items.quantity','items.unit_price','payment_collections.id','payment_collections.status',
      'payment_collections.amount','payment_collections.payments.id',
    ]});
    const o=data[0];
    assert.ok(data.length===1 && o.id===orderId && !o.is_draft_order && o.metadata?.pos_demo===marker &&
      o.currency_code==='ils' && o.customer_id===customer && o.sales_channel_id===channel &&
      o.fulfillments?.length===0 && o.items?.length===lines.length);
    const canceled=o.status===OrderStatus.CANCELED;
    assert.ok(canceled ? !!o.canceled_at : o.status===OrderStatus.PENDING && !o.canceled_at && Number(o.total)===amount);
    const saved=o.metadata.pos_cart;
    assert.ok(saved && typeof saved==='object');
    const legacy=!Object.hasOwn(saved,'cashAgorot') && !Object.hasOwn(saved,'cardAgorot');
    assert.deepEqual(legacy ? {...saved,cashAgorot:cart.totalAgorot,cardAgorot:0} : saved,cart);
    const returns=await query.graph({entity:'return',filters:{order_id:orderId},fields:['id']});
    assert.equal(returns.data.length,0);
    for (const line of lines) {
      const item=o.items.find(i=>i.variant_id===line.variant);
      assert.ok(item?.id && Number(item.quantity)===line.quantity && Number(item.unit_price)===line.unitAgorot/100);
      const held=await inventory.listReservationItems({line_item_id:item.id});
      if (canceled) assert.equal(held.length,0);
      else assert.ok(held.length===1 && held[0].location_id===location &&
        held[0].inventory_item_id===line.stock && Number(held[0].quantity)===line.quantity);
      const level=await inventory.retrieveInventoryLevelByItemAndLocation(line.stock,location);
      const initial=line.id==='item-1' ? 12 : 2+Number(line.id.slice(5));
      assert.equal(Number(level.stocked_quantity),initial);
      assert.equal(Number(level.reserved_quantity),canceled ? 0 : line.quantity);
    }

    const {data:transactions}=await query.graph({entity:'order_transaction',filters:{order_id:orderId},
      fields:['id','reference','reference_id','currency_code','amount']});
    assert.ok(o.payment_collections?.length<=1);
    const pc=o.payment_collections[0];
    if (pc) {
      assert.ok(pc.id && pc.payments?.length<=1 && (canceled ? pc.status==='canceled' : Number(pc.amount)===amount));
    }
    const paymentId=pc?.payments?.[0]?.id;
    if (!paymentId) {
      assert.ok(!pc?.payments?.length && !transactions.length);
      if (pc) {
        assert.ok(canceled || pc.status==='not_paid');
        const collection=await payments.retrievePaymentCollection(pc.id,{relations:['payment_sessions']});
        assert.equal(collection.payment_sessions?.length,0);
      }
      return {canceled,paymentId:null};
    }
    const payment=await payments.retrievePayment(paymentId,{relations:['captures','refunds']});
    assert.ok(payment.id===paymentId && payment.provider_id==='pp_system_default' &&
      payment.currency_code==='ils' && !payment.canceled_at && payment.captured_at &&
      Number(payment.amount)===amount && payment.captures?.length===1 &&
      Number(payment.captures[0].amount)===amount);
    assert.equal(transactions.length,canceled ? 2 : 1);
    assert.ok(transactions.some(t=>t.reference==='capture' && t.reference_id===payment.captures[0].id &&
      t.currency_code==='ils' && Number(t.amount)===amount));
    assert.equal(payment.refunds?.length,canceled ? 1 : 0);
    if (canceled) {
      const refund=payment.refunds[0];
      assert.ok(refund.id && refund.status==='succeeded' && Number(refund.amount)===amount);
      // Medusa's batch cancellation references the payment, unlike a return's refund ID.
      assert.ok(transactions.some(t=>t.reference==='refund' && t.reference_id===paymentId &&
        t.currency_code==='ils' && Number(t.amount)===-amount));
    }
    return {canceled,paymentId};
  }

  const prior=await inspect();
  if (!prior.canceled) {
    if (readOnly) throw Error('REGISTER_NOT_CANCELED');
    // One workflow releases reservations and refunds any capture. Do not issue another refund.
    await cancelOrderWorkflow(container).run({input:{order_id:orderId,canceled_by:'manager-north'}});
    const after=await inspect();
    assert.ok(after.canceled && after.paymentId===prior.paymentId);
  }
  return {state:'canceled',paid:!!prior.paymentId};
}
