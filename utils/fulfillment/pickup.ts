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
