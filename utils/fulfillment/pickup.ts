type PickupRequest = {
  orderId: string;
  confirmedLocationId: string | undefined;
  currentLocationId: string | undefined;
  readLocation: () => Promise<string | null>;
  prepare: () => Promise<(locationId: string) => Promise<unknown>>;
};

const pending = new Set<string>();
const uncertain = new Set<string>();

export class PickupUnconfirmedError extends Error {
  constructor() {
    super('Check the existing fulfillment and stock movement with a manager before proceeding. Do not submit again.');
  }
}

// Shared across mounted screens in this JS runtime. The server still has to
// authorize the warehouse and handle concurrent registers and restarts.
export async function submitPickup(request: PickupRequest): Promise<void> {
  const { orderId, confirmedLocationId, currentLocationId, readLocation, prepare } = request;
  if (uncertain.has(orderId)) throw new PickupUnconfirmedError();
  if (pending.has(orderId)) throw new Error('Fulfillment is already in progress for this order.');
  if (!confirmedLocationId?.trim() || confirmedLocationId !== currentLocationId) {
    throw new Error('Check the register stock location and confirm again.');
  }

  pending.add(orderId);
  try {
    const dispatch = await prepare();
    // Re-read persisted settings after the network lookup, just before dispatch.
    if ((await readLocation()) !== confirmedLocationId) {
      throw new Error('Stock location changed or is missing. Check register settings.');
    }
    try {
      await dispatch(confirmedLocationId);
    } catch {
      // Even a timeout may follow a successful write. Never replay it automatically.
      uncertain.add(orderId);
      throw new PickupUnconfirmedError();
    }
  } finally {
    pending.delete(orderId);
  }
}

type PickupLine = {
  id: string;
  variant_id?: string | null;
  quantity: number;
  detail?: { fulfilled_quantity?: number | null } | null;
};

type PickupOrder = {
  id: string;
  customer_id?: string | null;
  status: string;
  payment_status: string;
  currency_code: string;
  metadata?: Record<string, unknown> | null;
  items?: PickupLine[] | null;
};

export function snapshotPickup(order: PickupOrder, clerk: string, server: string) {
  return {
    id: order.id,
    customer: order.customer_id,
    status: order.status,
    payment: order.payment_status,
    shipping: order.metadata?.pos_shipping_option_id,
    currency: order.currency_code,
    clerk,
    server,
    lines: (order.items ?? []).map(({ id, variant_id, quantity, detail }) => ({
      id,
      variant_id,
      quantity,
      fulfilled: detail?.fulfilled_quantity,
    })),
  };
}

export type PickupConfirmation = ReturnType<typeof snapshotPickup>;

export function verifyPickup(confirmed: PickupConfirmation, order: PickupOrder, clerk: string, server: string) {
  const fresh = snapshotPickup(order, clerk, server);
  const byId = new Map(confirmed.lines.map((line) => [line.id, line]));
  if (
    !clerk ||
    !server ||
    confirmed.clerk !== clerk ||
    confirmed.server !== server ||
    !fresh.id ||
    fresh.id !== confirmed.id ||
    confirmed.customer !== fresh.customer ||
    confirmed.status !== fresh.status ||
    confirmed.payment !== fresh.payment ||
    confirmed.shipping !== fresh.shipping ||
    confirmed.currency !== fresh.currency ||
    byId.size !== confirmed.lines.length ||
    byId.size !== fresh.lines.length ||
    fresh.lines.some((line) => {
      const before = byId.get(line.id);
      return (
        !before ||
        before.variant_id !== line.variant_id ||
        before.quantity !== line.quantity ||
        before.fulfilled !== line.fulfilled ||
        !Number.isSafeInteger(line.fulfilled)
      );
    })
  )
    throw new Error('Order or register changed. Check the order before pickup.');
  return preparePickupItems(order.id, order.items ?? []);
}

// A successful write can reach the register before the new quantities reach a
// subsequent order read. Keep the per-line high-water marks across screens.
const acknowledged = new Map<string, Map<string, number>>();

export function preparePickupItems(orderId: string, lines: PickupLine[]) {
  const previous = acknowledged.get(orderId);
  const items: { id: string; quantity: number }[] = [];
  const next = new Map<string, number>(previous);
  const seen = new Set<string>();
  if (!orderId.trim() || !Array.isArray(lines) || !lines.length) throw new PickupUnconfirmedError();
  for (const line of lines) {
    if (!line || typeof line.id !== 'string' || !line.id || line.id.trim() !== line.id || seen.has(line.id)) {
      throw new PickupUnconfirmedError();
    }
    seen.add(line.id);
    const fulfilled = line.detail?.fulfilled_quantity ?? 0;
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0 ||
      !Number.isSafeInteger(fulfilled) ||
      fulfilled < 0 ||
      fulfilled > line.quantity
    ) {
      throw new PickupUnconfirmedError();
    }
    if (fulfilled < (previous?.get(line.id) ?? 0)) {
      throw new PickupUnconfirmedError();
    }
    next.set(line.id, line.quantity);
    const quantity = line.quantity - fulfilled;
    if (quantity > 0) {
      items.push({ id: line.id, quantity });
    }
  }
  if (previous && Array.from(previous.keys()).some((id) => !seen.has(id))) throw new PickupUnconfirmedError();
  if (!items.length) throw new Error('No items left to fulfill');

  return {
    items,
    acknowledge: () => {
      for (const [id, count] of acknowledged.get(orderId) ?? []) {
        next.set(id, Math.max(count, next.get(id) ?? 0));
      }
      acknowledged.set(orderId, next);
    },
  };
}
