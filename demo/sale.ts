// The caller serializes the entire sale/return cycle. The marker identifies one
// synthetic operation across restarts, separate from the three register drafts.
import { execFileSync } from 'node:child_process';
import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules, OrderStatus } from '@medusajs/framework/utils';
import {
  convertDraftOrderWorkflow, createOrderWorkflow, createOrderPaymentCollectionWorkflow, markPaymentCollectionAsPaid,
  createReservationsWorkflow, createOrderFulfillmentWorkflow, markOrderFulfillmentAsDeliveredWorkflow,
} from '@medusajs/medusa/core-flows';

export const manualMarker = 'you-pos-cycle-v1-north';
export const cashierMarker = 'you-pos-cashier-v1-north';
const name = 'You POS HYP Demo north';
const email = 'pos-demo-0002@example.invalid';
const sku = 'DEMO-0001';

export async function ensureSale(container: MedusaContainer, existingId: string | null,
  split?: {cashAgorot:number,cardAgorot:number}, readOnly = false) {
  const marker = split ? cashierMarker : manualMarker;
  if (process.env.POS_DEMO_SEED !== 'yes' || process.env.POS_DEMO_CYCLE !== 'yes' ||
      process.env.NODE_ENV === 'production') throw Error('DEMO_CYCLE_DISABLED');
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const inventory = container.resolve(Modules.INVENTORY);
  const stores = await container.resolve(Modules.STORE).listStores();
  if (stores.length !== 1 || stores[0].name !== 'You POS HYP Demo') throw Error('DEMO_STORE_REQUIRED');

  async function one(entity: string, filters: Record<string,string>) {
    const { data } = await query.graph({ entity, filters, fields:['id'], pagination:{take:2} });
    if (data.length !== 1 || !data[0]?.id) throw Error('DEMO_EXPECTED_ONE_' + entity);
    return data[0].id as string;
  }
  const regionId = await one('region', {name:'You POS HYP Demo IL'});
  const salesChannelId = await one('sales_channel', {name});
  const locationId = await one('stock_location', {name});
  await one('sales_channel_location', {sales_channel_id:salesChannelId, stock_location_id:locationId});
  const optionId = await one('shipping_option', {name, provider_id:'manual_manual'});
  const inventoryItemId = await one('inventory_item', {sku});
  const variantId = await one('variant', {sku});
  const customerId = await one('customer', {email});

  let orderId = existingId;
  if (!orderId && readOnly) throw Error('MISSING_DEMO_ORDER');
  if (!orderId) {
    const input = {
      status:OrderStatus.DRAFT, is_draft_order:true, currency_code:'ils', no_notification:true,
      region_id:regionId, sales_channel_id:salesChannelId, customer_id:customerId, email,
      metadata:{pos_demo:marker,...(split ? {pos_split:split} : {})},
      items:[{variant_id:variantId, title:'POS demo ring', quantity:1, unit_price:1000,
        requires_shipping:false, is_discountable:false, is_tax_inclusive:true}],
    };
    const {result} = await createOrderWorkflow(container).run({input});
    orderId = result.id;
  }
  async function read() {
    const {data:[o]} = await query.graph({entity:'order', filters:{id:orderId}, fields:[
      'id','metadata','total','status','currency_code','customer_id','region_id','sales_channel_id','is_draft_order',
      'items.id','items.variant_id','items.quantity','items.unit_price',
      'payment_collections.id','payment_collections.amount','payment_collections.status',
      'payment_collections.payments.id','payment_collections.payments.provider_id',
      'payment_collections.payments.amount','payment_collections.payments.captured_at',
      'fulfillments.id','fulfillments.metadata','fulfillments.location_id','fulfillments.canceled_at',
      'fulfillments.delivered_at','fulfillments.items.line_item_id','fulfillments.items.inventory_item_id',
      'fulfillments.items.quantity',
    ]});
    if (!o || o.metadata?.pos_demo !== marker || (o.is_draft_order ? o.status !== OrderStatus.DRAFT : o.status !== OrderStatus.PENDING) ||
        o.customer_id !== customerId || o.sales_channel_id !== salesChannelId || o.region_id !== regionId ||
        o.currency_code !== 'ils' || o.items?.length !== 1 || o.items[0].variant_id !== variantId ||
        Number(o.items[0].unit_price)!==1000 || Number(o.items[0].quantity)!==1) throw Error('INVALID_DEMO_SALE');
    return o;
  }
  let order = await read();
  const lineItemId = order.items[0].id;
  if (readOnly && (order.is_draft_order || !order.fulfillments?.length))
    throw Error('INCOMPLETE_DEMO_ORDER');
  if (order.is_draft_order) {
    if (Number(order.total)!==1000 || order.payment_collections?.length || order.fulfillments?.length)
      throw Error('INVALID_CHECKOUT_DRAFT');
    execFileSync(process.execPath, ['--no-warnings','--experimental-strip-types','../demo/checkout.mjs',
      orderId,customerId,lineItemId], {timeout:15000,env:{NODE_ENV:'test',POS_DEMO_CYCLE:'yes'},stdio:'ignore'});
    console.log('DEMO_CHECKOUT verified by north register');
    await convertDraftOrderWorkflow(container).run({input:{id:orderId}});
    order = await read();
    if (order.is_draft_order || order.items[0].id!==lineItemId) throw Error('DEMO_CONVERSION_FAILED');
  }
  if (!order.fulfillments?.length) {
    if (Number(order.total)!==1000) throw Error('INVALID_DEMO_TOTAL');
    const reservations = await inventory.listReservationItems({line_item_id:lineItemId});
    if (!reservations.length) {
      await createReservationsWorkflow(container).run({input:{reservations:[{
        line_item_id:lineItemId, quantity:1, location_id:locationId, inventory_item_id:inventoryItemId,
      }]}});
    } else if (reservations.length!==1 || reservations[0].location_id !== locationId ||
        reservations[0].inventory_item_id !== inventoryItemId || Number(reservations[0].quantity)!==1)
      throw Error('INVALID_DEMO_RESERVATION');
    if (!order.payment_collections?.length) {
      await createOrderPaymentCollectionWorkflow(container).run({input:{order_id:orderId,amount:1000}});
      order = await read();
    }
    const pc = order.payment_collections[0];
    if (order.payment_collections.length!==1 || Number(pc.amount)!==1000) throw Error('INVALID_DEMO_COLLECTION');
    if (pc.status === 'not_paid' && !pc.payments?.length) {
      await markPaymentCollectionAsPaid(container).run({input:{
        payment_collection_id:pc.id, order_id:orderId, provider_id:'pp_system_default',
      }});
      order = await read();
    }
  }
  const pc = order.payment_collections?.[0];
  const payment = pc?.payments?.[0];
  if (order.payment_collections?.length!==1 || pc?.payments?.length!==1 ||
      payment?.provider_id!=='pp_system_default' || !payment.captured_at ||
      Number(payment.amount)!==1000) throw Error('UNCONFIRMED_DEMO_CAPTURE');
  if (!order.fulfillments?.length) {
    await createOrderFulfillmentWorkflow(container).run({input:{
      order_id:orderId, location_id:locationId, shipping_option_id:optionId,
      items:[{id:lineItemId, quantity:1}], no_notification:true, metadata:{pos_demo:marker},
    }});
    order = await read();
  }
  const deliveries = order.fulfillments.filter(f=>f.metadata?.pos_demo===marker);
  const f = deliveries[0];
  if (deliveries.length!==1 || f.canceled_at || f.location_id!==locationId || f.items?.length!==1 ||
      f.items[0].line_item_id!==lineItemId || f.items[0].inventory_item_id!==inventoryItemId ||
      Number(f.items[0].quantity)!==1) throw Error('INVALID_DEMO_FULFILLMENT');
  if (!f.delivered_at && readOnly) throw Error('INCOMPLETE_DEMO_DELIVERY');
  if (!f.delivered_at) {
    await markOrderFulfillmentAsDeliveredWorkflow(container).run({input:{
      orderId, fulfillmentId:f.id, no_notification:true,
    }});
  }
  return {orderId, lineItemId, paymentId:payment.id, fulfillmentId:f.id,
    locationId, inventoryItemId, variantId, customerId, salesChannelId, regionId};
}
