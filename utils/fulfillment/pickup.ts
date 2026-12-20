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
  quantity: number;
  detail?: { fulfilled_quantity?: number | null } | null;
};

// A successful write can reach the register before the new quantities reach a
// subsequent order read. Keep the per-line high-water marks across screens.
const acknowledged = new Map<string, Map<string, number>>();

export function preparePickupItems(orderId: string, lines: PickupLine[]) {
  const previous = acknowledged.get(orderId);
  const items: { id: string; quantity: number }[] = [];
  const next = new Map<string, number>(previous);
  for (const line of lines) {
    const fulfilled = line.detail?.fulfilled_quantity ?? 0;
    if (fulfilled < (previous?.get(line.id) ?? 0)) {
      throw new PickupUnconfirmedError();
    }
    const quantity = line.quantity - fulfilled;
    if (quantity > 0) {
      items.push({ id: line.id, quantity });
      next.set(line.id, line.quantity);
    }
  }
  if (!items.length) throw new Error('No items left to fulfill');

  return {
    items,
    acknowledge: () => {
      acknowledged.set(orderId, next);
    },
  };
}
