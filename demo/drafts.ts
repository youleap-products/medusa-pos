// Standalone synthetic store only. Invoked after catalog and customer setup.
import { writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, OrderStatus } from '@medusajs/framework/utils';
import { createOrderWorkflow, getOrderDetailWorkflow } from '@medusajs/medusa/core-flows';

type Branch = { branchId: string; locationId: string; salesChannelId: string };
type Context = { regionId: string; branches: Branch[]; ringSku: string };
const email = 'pos-demo-0001@example.invalid';
const fields = [
  'id', 'status', 'total', 'currency_code', 'sales_channel_id', 'customer_id',
  'items.id', 'items.unit_price', 'items.quantity', 'items.variant_id',
];

export async function seedDrafts(container: MedusaContainer, { regionId, branches, ringSku }: Context) {
  if (!regionId || !branches.length || ringSku !== 'DEMO-0001' ||
      new Set(branches.map(b => b.branchId)).size !== branches.length ||
      new Set(branches.map(b => b.salesChannelId)).size !== branches.length) {
    throw Error('Invalid demo draft scope');
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data: variants } = await query.graph({
    entity: 'variant', fields: ['id'], filters: { sku: ringSku },
  });
  const { data: customers } = await query.graph({
    entity: 'customer', fields: ['id'], filters: { email },
  });
  if (variants.length !== 1 || !variants[0]?.id || customers.length !== 1 || !customers[0]?.id) {
    throw Error('Expected exactly one synthetic ring variant and customer');
  }
  const variantId = variants[0].id;
  const customerId = customers[0].id;
  const snapshots = [];
  for (const {branchId, locationId, salesChannelId} of branches) {
    const { data: locations } = await query.graph({
      entity: 'stock_location', fields: ['id', 'sales_channels.id', 'sales_channels.is_disabled'],
      filters: { id: locationId },
    });
    const linked = locations[0]?.sales_channels?.some(
      (sc: { id?: string; is_disabled?: boolean } | null) => sc?.id === salesChannelId && sc.is_disabled === false
    );
    if (!linked) throw Error('Missing active sales channel for demo branch ' + branchId);

    // Preserve existing orders, including any converted by a tester. Only reuse
    // this branch's own open, unmodified fixture. Never copy an unrelated draft.
    const marker = 'you-pos-demo-ring-v1-' + branchId;
    const { data: candidates } = await query.graph({
      entity: 'order', fields: ['id', 'metadata'],
      filters: { customer_id: customerId, sales_channel_id: salesChannelId, is_draft_order: true },
    });
    const matches = candidates.filter(row => row.metadata?.pos_demo_seed === marker);
    if (matches.length > 1) throw Error('Duplicate demo drafts in ' + branchId);
    let draftId = matches[0]?.id;
    if (!draftId) {
      // Match Medusa 2.25.2's POST /admin/draft-orders, including BOTH draft flags.
      const input = {
        status: OrderStatus.DRAFT, is_draft_order: true, no_notification: true,
        currency_code: 'ils', region_id: regionId, customer_id: customerId, email,
        sales_channel_id: salesChannelId, metadata: { pos_demo_seed: marker },
        items: [{
          title: 'Demo ring', variant_id: variantId, quantity: 1, unit_price: 1000,
          is_tax_inclusive: true, requires_shipping: false, is_discountable: false,
        }],
      };
      const { result } = await createOrderWorkflow(container).run({ input });
      draftId = result.id;
    }

    // Re-read through the GET /admin/draft-orders/:id workflow, after tax and adjustment hooks.
    const { result: order } = await getOrderDetailWorkflow(container).run({
      input: { order_id: draftId, filters: { is_draft_order: true }, fields },
    });
    const item = order.items?.[0];
    if (order.id !== draftId || order.status !== OrderStatus.DRAFT || order.customer_id !== customerId ||
        order.sales_channel_id !== salesChannelId || order.currency_code !== 'ils' ||
        Number(order.total) !== 1000 || order.items?.length !== 1 || !item?.id ||
        item.variant_id !== variantId || Number(item.quantity) !== 1 || Number(item.unit_price) !== 1000) {
      throw Error('Unexpected demo draft data in ' + branchId + '. No duplicate was created.');
    }
    snapshots.push({
      branchId, locationId, salesChannelId, draftId, customerId, currency: 'ILS' as const,
      totalAgorot: Math.round(Number(order.total) * 100),
      lines: [{ id: item.id, quantity: Number(item.quantity), unitAgorot: Math.round(Number(item.unit_price) * 100) }],
    });
  }

  const manifest = { branches: snapshots };
  const path = resolve('demo-drafts.json');
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  return manifest;
}
