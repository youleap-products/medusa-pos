// Called under the same database advisory lock as the other training lanes.
// The caller resolves the marker once and supplies the persisted order ID on retries.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules, OrderStatus } from '@medusajs/framework/utils';
import {
  convertDraftOrderWorkflow, createOrderWorkflow, createOrderPaymentCollectionWorkflow,
  markPaymentCollectionAsPaid, createOrderFulfillmentWorkflow, markOrderFulfillmentAsDeliveredWorkflow,
} from '@medusajs/medusa/core-flows';

const marker = 'you-pos-register-v1-north';
const name = 'You POS HYP Demo north';
type Cart = {
  customerId: string;
  lines: {id: string; quantity: number; unitAgorot: number}[];
  totalAgorot: number;
  cashAgorot: number;
  cardAgorot: number;
};

type CheckPending = (orderId:string, phase:'reserved'|'captured'|'fulfilled') => Promise<void>;

export async function submitRegisterSale(container: MedusaContainer, existingId: string | null,
  cart: Cart, readOnly: boolean, checkPending:CheckPending): Promise<{orderId:string,state:'draft'|'pending'|'sold'}> {
  if (process.env.POS_DEMO_SEED !== 'yes' || process.env.POS_DEMO_CYCLE !== 'yes' ||
      process.env.NODE_ENV === 'production') throw Error('DEMO_CYCLE_DISABLED');
  assert.ok(typeof readOnly==='boolean' && (!readOnly || existingId) && typeof checkPending==='function');
  assert.ok(Number.isSafeInteger(cart.cashAgorot) && cart.cashAgorot>=0 &&
    Number.isSafeInteger(cart.cardAgorot) && cart.cardAgorot>=0 &&
    cart.cashAgorot+cart.cardAgorot===cart.totalAgorot);
  assert.match(cart.customerId,/^customer-([1-9]\d?|100)$/);
  assert.ok(cart.lines.length >= 1 && cart.lines.length <= 3);
  assert.equal(new Set(cart.lines.map(l=>l.id)).size,cart.lines.length);
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const inventory = container.resolve(Modules.INVENTORY);
  const stores = await container.resolve(Modules.STORE).listStores();
  assert.deepEqual(stores.map(s=>s.name),['You POS HYP Demo']);
  async function one(entity: string, filters: Record<string,string>) {
    const {data} = await query.graph({entity,filters,fields:['id'],pagination:{take:2}});
    if (data.length !== 1 || !data[0]?.id) throw Error('DEMO_EXPECTED_ONE_' + entity);
    return data[0].id as string;
  }
  const regionId = await one('region',{name:'You POS HYP Demo IL'});
  const salesChannelId = await one('sales_channel',{name});
  const locationId = await one('stock_location',{name});
  await one('sales_channel_location',{sales_channel_id:salesChannelId,stock_location_id:locationId});
  const optionId = await one('shipping_option',{name,provider_id:'manual_manual'});
  const email = 'pos-demo-' + cart.customerId.slice(9).padStart(4,'0') + '@example.invalid';
  const customerId = await one('customer',{email});

  // Resolve prices, stock and identities in Medusa, not from the client payload.
  const rows = await Promise.all(cart.lines.map(async line=>{
    assert.match(line.id,/^item-[123]$/);
    assert.ok([1,2].includes(line.quantity));
    const sku = 'DEMO-000'+line.id.slice(5);
    const {data} = await query.graph({entity:'variant',filters:{sku},fields:[
      'id','title','manage_inventory','product.metadata','product.status',
      'price_set.prices.currency_code','price_set.prices.amount',
    ]});
    const variant = data[0];
    assert.ok(data.length===1 && variant?.manage_inventory &&
      variant.product?.metadata?.fixture==='you-pos-demo-v1' && variant.product.status==='published');
    const prices = variant.price_set?.prices?.filter(p=>p.currency_code==='ils');
    assert.equal(prices?.length,1);
    const price = Number(prices[0].amount);
    assert.ok(price>0 && Number.isSafeInteger(line.unitAgorot) && price===line.unitAgorot/100);
    const inventoryItemId = await one('inventory_item',{sku});
    return {variantId:variant.id,title:variant.title,inventoryItemId,price,...line};
  }));
  assert.equal(rows.reduce((n,l)=>n+l.unitAgorot*l.quantity,0),cart.totalAgorot);
  const amount = cart.totalAgorot/100;
  async function checkStock() {
    for (const row of rows) {
      const level = await inventory.retrieveInventoryLevelByItemAndLocation(row.inventoryItemId,locationId);
      assert.ok(Number(level.stocked_quantity)-Number(level.reserved_quantity)>=row.quantity);
    }
  }

  let orderId = existingId;
  if (!orderId) {
    await checkStock();
    const input = {
      status:OrderStatus.DRAFT,is_draft_order:true,currency_code:'ils',no_notification:true,
      region_id:regionId,sales_channel_id:salesChannelId,customer_id:customerId,email,
      metadata:{pos_demo:marker,pos_cart:cart},
      items:rows.map(row=>({variant_id:row.variantId,title:row.title,quantity:row.quantity,
        unit_price:row.price,requires_shipping:false,is_discountable:false,is_tax_inclusive:true})),
    };
    const {result} = await createOrderWorkflow(container).run({input});
    orderId = result.id;
  }
  async function read() {
    const {data:[o]} = await query.graph({entity:'order',filters:{id:orderId},fields:[
      'id','metadata','total','status','currency_code','customer_id','region_id','sales_channel_id','is_draft_order',
      'items.id','items.variant_id','items.quantity','items.unit_price',
      'payment_collections.id','payment_collections.amount','payment_collections.status',
      'payment_collections.payments.id','payment_collections.payments.provider_id',
      'payment_collections.payments.amount','payment_collections.payments.captured_at',
      'fulfillments.id','fulfillments.metadata','fulfillments.location_id','fulfillments.canceled_at',
      'fulfillments.delivered_at','fulfillments.items.line_item_id','fulfillments.items.inventory_item_id',
      'fulfillments.items.quantity',
    ]});
    assert.ok(o?.id===orderId && o.metadata?.pos_demo===marker && o.customer_id===customerId &&
      o.region_id===regionId && o.sales_channel_id===salesChannelId && o.currency_code==='ils' &&
      o.status===(o.is_draft_order?OrderStatus.DRAFT:OrderStatus.PENDING) &&
      Number(o.total)===amount && o.items?.length===rows.length);
    // Orders predating split tender were always cash. Only normalize a
    // completely absent pair; a partial pair is inconsistent and must fail.
    const saved = o.metadata.pos_cart;
    assert.ok(saved && typeof saved==='object' && !Array.isArray(saved));
    const legacy = !Object.hasOwn(saved,'cashAgorot') && !Object.hasOwn(saved,'cardAgorot');
    assert.deepEqual(legacy ? {...saved,cashAgorot:cart.totalAgorot,cardAgorot:0} : saved,cart);
    for (const row of rows) {
      const item = o.items.find(i=>i.variant_id===row.variantId);
      assert.ok(item?.id && Number(item.quantity)===row.quantity && Number(item.unit_price)===row.price);
    }
    return o;
  }
  let order = await read();
  const lines = rows.map(row=>({...row,lineId:order.items.find(i=>i.variant_id===row.variantId)!.id}));
  if (order.is_draft_order) {
    assert.ok(!order.payment_collections?.length && !order.fulfillments?.length);
    if (readOnly) return {orderId,state:'draft'};
    await checkStock();
    const draft = {draftId:orderId,customerId,currency:'ILS',totalAgorot:cart.totalAgorot,
      lines:lines.map(({lineId,unitAgorot,quantity})=>({id:lineId,unitAgorot,quantity}))};
    execFileSync(process.execPath,['--no-warnings','--experimental-strip-types','../demo/verify-cart.mjs'],{
      input:JSON.stringify(draft),timeout:15000,env:{NODE_ENV:'test',POS_DEMO_CYCLE:'yes'},stdio:['pipe','ignore','ignore'],
    });
    await convertDraftOrderWorkflow(container).run({input:{id:orderId}});
    order = await read();
    assert.ok(!order.is_draft_order && lines.every(l=>order.items.some(i=>
      i.id===l.lineId && i.variant_id===l.variantId)));
  }
  if (!order.fulfillments?.length) {
    // Draft conversion reserves the inventory. An ambiguous reservation must
    // never lead to an additional reservation or to a second capture.
    for (const line of lines) {
      const held = await inventory.listReservationItems({line_item_id:line.lineId});
      assert.ok(held.length===1 && held[0].location_id===locationId &&
        held[0].inventory_item_id===line.inventoryItemId && Number(held[0].quantity)===line.quantity);
    }
    if (!order.payment_collections?.length) {
      await checkPending(orderId,'reserved');
      if (readOnly) return {orderId,state:'pending'};
      await createOrderPaymentCollectionWorkflow(container).run({input:{order_id:orderId,amount}});
      order = await read();
    }
    const pc = order.payment_collections[0];
    assert.ok(order.payment_collections.length===1 && pc.id && Number(pc.amount)===amount);
    if (pc.status==='not_paid' && !pc.payments?.length) {
      await checkPending(orderId,'reserved');
      if (readOnly) return {orderId,state:'pending'};
      await markPaymentCollectionAsPaid(container).run({input:{
        payment_collection_id:pc.id,order_id:orderId,provider_id:'pp_system_default',
      }});
      order = await read();
    }
  }
  const pc = order.payment_collections?.[0];
  const payment = pc?.payments?.[0];
  assert.ok(order.payment_collections?.length===1 && pc.id && Number(pc.amount)===amount &&
    pc.payments?.length===1 && payment?.id &&
    payment?.provider_id==='pp_system_default' && payment.captured_at && Number(payment.amount)===amount);
  if (!order.fulfillments?.length) {
    await checkPending(orderId,'captured');
    if (readOnly) return {orderId,state:'pending'};
    await createOrderFulfillmentWorkflow(container).run({input:{
      order_id:orderId,location_id:locationId,shipping_option_id:optionId,
      items:lines.map(l=>({id:l.lineId,quantity:l.quantity})),no_notification:true,metadata:{pos_demo:marker},
    }});
    order = await read();
  }
  const f = order.fulfillments[0];
  assert.ok(order.fulfillments.length===1 && f.id && f.metadata?.pos_demo===marker && !f.canceled_at &&
    f.location_id===locationId && f.items?.length===lines.length);
  for (const line of lines) {
    const item = f.items.find(i=>i.line_item_id===line.lineId);
    assert.ok(item?.inventory_item_id===line.inventoryItemId && Number(item.quantity)===line.quantity);
  }
  if (!f.delivered_at) {
    await checkPending(orderId,'fulfilled');
    if (readOnly) return {orderId,state:'pending'};
    await markOrderFulfillmentAsDeliveredWorkflow(container).run({input:{
      orderId,fulfillmentId:f.id,no_notification:true,
    }});
    const after = await read();
    assert.ok(after.fulfillments[0]?.id===f.id && after.fulfillments[0].delivered_at);
  }
  return {orderId,state:'sold'};
}
