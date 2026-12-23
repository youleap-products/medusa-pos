// Serial, synthetic round trip only. Never infer receipt or a refund from order totals.
import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import {
  beginReturnOrderWorkflow, requestItemReturnWorkflow, confirmReturnRequestWorkflow,
  beginReceiveReturnWorkflow, receiveItemReturnRequestWorkflow, confirmReturnReceiveWorkflow,
  refundPaymentWorkflow,
} from '@medusajs/medusa/core-flows';

type DemoSale = {
  orderId: string; locationId: string; variantId: string; customerId: string; paymentId: string;
  lineItemId: string; fulfillmentId: string; salesChannelId: string; inventoryItemId: string;
};

import { manualMarker, cashierMarker } from './sale';

export async function ensureReturn(container: MedusaContainer, sale: DemoSale, simulatedApproval = false) {
  const fixture = simulatedApproval ? cashierMarker : manualMarker;
  if (process.env.POS_DEMO_SEED !== 'yes' || process.env.POS_DEMO_CYCLE !== 'yes')
    throw Error('DEMO_CYCLE_DISABLED');
  const { orderId, locationId, lineItemId, paymentId } = sale;
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const payments = container.resolve(Modules.PAYMENT);
  const key = fixture + '-' + paymentId;
  const { data: [order] } = await query.graph({
    entity: 'order', filters: { id: orderId },
    fields: ['id','metadata','currency_code','customer_id','sales_channel_id','is_draft_order',
      'items.id','items.variant_id','items.quantity','items.unit_price',
      'fulfillments.id','fulfillments.location_id','fulfillments.canceled_at',
      'payment_collections.payments.id'],
  });
  const line = order?.items?.[0];
  const linked = order?.payment_collections?.flatMap(c => c.payments ?? []) ?? [];
  if (!orderId || order?.id !== orderId || order.is_draft_order || order.metadata?.pos_demo !== fixture ||
      order.currency_code !== 'ils' || order.customer_id !== sale.customerId ||
      order.sales_channel_id !== sale.salesChannelId || order.items?.length !== 1 ||
      line?.id !== lineItemId || line.variant_id !== sale.variantId ||
      Number(line.quantity) !== 1 || Number(line.unit_price) !== 1000 ||
      !order.fulfillments?.some(f => f.id === sale.fulfillmentId && f.location_id === locationId && !f.canceled_at) ||
      linked.length !== 1 || linked[0].id !== paymentId) throw Error('UNEXPECTED_DEMO_SALE');
  const loadPayment = () => payments.retrievePayment(paymentId, { relations: ['captures','refunds'] });
  const payment = await loadPayment();
  if (payment.provider_id !== 'pp_system_default' || payment.currency_code !== 'ils' ||
      payment.canceled_at || payment.captures?.length !== 1 || Number(payment.captures[0].amount) !== 1000 ||
      Number(payment.amount) !== 1000) throw Error('UNEXPECTED_DEMO_CAPTURE');

  async function loadReturn() {
    const { data } = await query.graph({
      entity: 'return', filters: { order_id: orderId },
      fields: ['id','metadata','status','location_id','order_id','items.item_id','items.quantity',
        'items.received_quantity','items.damaged_quantity'],
    });
    const r = data[0];
    if (data.length > 1 || (r && (r.metadata?.pos_demo !== fixture || r.location_id !== locationId ||
        r.order_id !== orderId || !['open','requested','received'].includes(r.status))))
      throw Error('UNEXPECTED_DEMO_RETURN');
    if (r && r.status !== 'open' && (r.items?.length !== 1 || r.items[0].item_id !== lineItemId ||
        Number(r.items[0].quantity) !== 1 || Number(r.items[0].damaged_quantity) !== 0 ||
        Number(r.items[0].received_quantity) !== (r.status === 'received' ? 1 : 0)))
      throw Error('UNEXPECTED_DEMO_RETURN_ITEM');
    return r;
  }
  let current = await loadReturn();
  if (payment.refunds?.length && current?.status !== 'received') throw Error('EARLY_DEMO_REFUND');
  if (!current) {
    await beginReturnOrderWorkflow(container).run({ input: {
      order_id: orderId, location_id: locationId, metadata: { pos_demo: fixture, ...(simulatedApproval ? {approval: 'demo-only', reason: 'החזרת פריט תקין'} : {}) },
    } });
    current = await loadReturn();
  }
  if (!current?.id) throw Error('MISSING_DEMO_RETURN');
  const return_id = current.id;
  const items = [{ id: lineItemId, quantity: 1 }];
  // Resume across completed workflow steps without adding a second change action.
  async function needsItem(receiving: boolean) {
    const { data } = await query.graph({
      entity: 'order_change', filters: { order_id: orderId, status: ['pending','requested'] },
      fields: ['id','change_type','return_id','actions.action','actions.details'],
    });
    if (receiving && !data.length) {
      await beginReceiveReturnWorkflow(container).run({ input: { return_id } });
      return true;
    }
    const change = data[0];
    if (data.length !== 1 || change.return_id !== return_id ||
        change.change_type !== (receiving ? 'return_receive' : 'return_request'))
      throw Error('UNEXPECTED_DEMO_CHANGE');
    const actions = change.actions ?? [];
    if (!actions.length) return true;
    const action = actions[0];
    if (actions.length !== 1 || action.action !== (receiving ? 'RECEIVE_RETURN_ITEM' : 'RETURN_ITEM') ||
        action.details?.reference_id !== lineItemId || Number(action.details?.quantity) !== 1)
      throw Error('UNEXPECTED_DEMO_ACTION');
    return false;
  }
  if (current.status === 'open') {
    if (await needsItem(false)) await requestItemReturnWorkflow(container).run({ input: { return_id, items } });
    await confirmReturnRequestWorkflow(container).run({ input: { return_id } });
    current = await loadReturn();
  }
  if (current?.status === 'requested') {
    if (await needsItem(true)) await receiveItemReturnRequestWorkflow(container).run({ input: { return_id, items } });
    // Medusa restocks the managed variant in the original location on confirmation.
    await confirmReturnReceiveWorkflow(container).run({ input: { return_id } });
    current = await loadReturn();
  }
  if (current?.id !== return_id || current.status !== 'received') throw Error('DEMO_RETURN_NOT_RECEIVED');

  const refunds = async () => (await query.graph({
    entity: 'refund', filters: { payment_id: paymentId }, fields: ['id','amount','idempotency_key'],
  })).data;
  const previous = await refunds();
  if (previous.length && (previous.length !== 1 || previous[0].idempotency_key !== key ||
      Number(previous[0].amount) !== 1000)) throw Error('UNEXPECTED_DEMO_REFUND');
  // Medusa validates the refundable amount before its idempotency lookup.
  // Never submit the refund twice. Reconcile an interrupted posting separately.
  if (!previous.length) {
    await refundPaymentWorkflow(container).run({ input: {
      payment_id: paymentId, amount: 1000, idempotency_key: key, note: 'Synthetic POS return',
    } });
  }
  const posted = await refunds();
  if (posted.length !== 1 || posted[0].idempotency_key !== key || Number(posted[0].amount) !== 1000)
    throw Error('DEMO_REFUND_NOT_RECORDED');
  return { returnId: return_id };
}
