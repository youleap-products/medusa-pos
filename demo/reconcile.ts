import type { MedusaContainer } from '@medusajs/framework/types';
import { Modules } from '@medusajs/framework/utils';
import { getOrderDetailWorkflow } from '@medusajs/medusa/core-flows';

type Sale = {
  orderId: string; locationId: string; inventoryItemId: string; variantId: string;
  customerId: string; lineItemId: string; paymentId: string; fulfillmentId: string;
  salesChannelId: string; regionId: string;
};

function units(value: unknown, scale = 1) {
  const amount = Number(value);
  const result = Math.round(amount * scale);
  if (value == null || value === '' || result < 0 || !Number.isSafeInteger(result) || result / scale !== amount)
    throw Error('INVALID_DEMO_CYCLE_VALUE');
  return result;
}

// Read Medusa's persisted order, inventory and payment records independently of
// the workflow responses. A requested return alone never counts as a receipt.
export async function readCycle(container: MedusaContainer, sale: Sale) {
  const { result: order } = await getOrderDetailWorkflow(container).run({
    input: {
      order_id: sale.orderId, filters: { is_draft_order: false },
      fields: [
        'id', 'currency_code', 'customer_id', 'sales_channel_id', 'region_id',
        'fulfillments.id', 'fulfillments.canceled_at', 'items.id', 'items.variant_id', 'items.quantity', 'items.detail.fulfilled_quantity',
        'items.detail.return_received_quantity', 'payment_collections.payments.id',
      ],
    },
  });
  const line = order.items?.[0];
  const payments = order.payment_collections?.flatMap(c => c.payments ?? []);
  if (order.id !== sale.orderId || order.currency_code !== 'ils' || order.customer_id !== sale.customerId ||
      order.region_id !== sale.regionId || order.sales_channel_id !== sale.salesChannelId ||
      order.items?.length !== 1 || line.id !== sale.lineItemId || line.variant_id !== sale.variantId ||
      units(line.quantity) !== 1 || !order.fulfillments?.some(f => f.id === sale.fulfillmentId && !f.canceled_at) ||
      payments?.length !== 1 || payments[0].id !== sale.paymentId) throw Error('UNEXPECTED_DEMO_CYCLE_ORDER');

  const level = await container.resolve(Modules.INVENTORY)
    .retrieveInventoryLevelByItemAndLocation(sale.inventoryItemId, sale.locationId);
  if (level.inventory_item_id !== sale.inventoryItemId || level.location_id !== sale.locationId)
    throw Error('UNEXPECTED_DEMO_CYCLE_STOCK');

  const payment = await container.resolve(Modules.PAYMENT)
    .retrievePayment(sale.paymentId, { relations: ['captures', 'refunds'] });
  if (payment.currency_code !== 'ils' || payment.provider_id !== 'pp_system_default' ||
      !Array.isArray(payment.captures) || !Array.isArray(payment.refunds) ||
      payment.refunds.some(r => r.status !== 'succeeded')) throw Error('UNSETTLED_DEMO_CYCLE_PAYMENT');

  return {
    stocked: units(level.stocked_quantity),
    reserved: units(level.reserved_quantity),
    capturedAgorot: payment.captures.reduce((sum, row) => sum + units(row.amount, 100), 0),
    refundedAgorot: payment.refunds.reduce((sum, row) => sum + units(row.amount, 100), 0),
    fulfilled: units(line.detail?.fulfilled_quantity),
    returned: units(line.detail?.return_received_quantity),
  };
}
