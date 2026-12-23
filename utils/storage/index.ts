import { KEYS } from './keys';
import { kv } from './kv';

// Per-concern typed stores. Call sites import these — never `kv` or `KEYS` directly.
// Each store owns its keys, knows its shape, and is the only place that has to
// change if the underlying storage backend is swapped or a key is renamed.

// ─── Auth ───────────────────────────────────────────────────────────────────

export type AuthState = {
  medusaUrl: string | null;
  email: string | null;
  // JWT, despite the legacy 'apiKey' storage key.
  apiKey: string | null;
};

export const authStorage = {
  async load(): Promise<AuthState> {
    const [medusaUrl, email, apiKey] = await Promise.all([
      kv.get(KEYS.MEDUSA_URL),
      kv.get(KEYS.USER_EMAIL),
      kv.get(KEYS.API_KEY),
    ]);
    return { medusaUrl, email, apiKey };
  },

  async save(state: { medusaUrl: string; email: string; apiKey: string }): Promise<void> {
    await Promise.all([
      kv.set(KEYS.MEDUSA_URL, state.medusaUrl),
      kv.set(KEYS.USER_EMAIL, state.email),
      kv.set(KEYS.API_KEY, state.apiKey),
    ]);
  },

  async clearSession(): Promise<void> {
    // Only the JWT is cleared on logout — shopUrl + email survive so the
    // login screen can pre-fill on the next attempt.
    await kv.delete(KEYS.API_KEY);
  },

  async clearAll(): Promise<void> {
    await Promise.all([kv.delete(KEYS.MEDUSA_URL), kv.delete(KEYS.USER_EMAIL), kv.delete(KEYS.API_KEY)]);
  },
};

// ─── Caspit payment terminal ────────────────────────────────────────────────

export type CaspitConfig = {
  terminalId: string | null;
  verified: boolean;
};

// Old 'true' values could be set without a Shva check. Keep the ID and let the
// operator re-verify. An interrupted save must not transfer another ID's badge.
function commTestMarker(id: string): string {
  return `comm-003-v2:${id}`;
}

export const caspitStorage = {
  async loadConfig(): Promise<CaspitConfig> {
    const [terminalId, verifiedRaw] = await Promise.all([
      kv.get(KEYS.CASPIT_TERMINAL_ID),
      kv.get(KEYS.CASPIT_VERIFIED),
    ]);
    return { terminalId, verified: !!terminalId && verifiedRaw === commTestMarker(terminalId) };
  },

  async saveConfig(terminalId: string, verified: boolean): Promise<void> {
    await Promise.all([
      kv.set(KEYS.CASPIT_TERMINAL_ID, terminalId),
      kv.set(KEYS.CASPIT_VERIFIED, verified ? commTestMarker(terminalId) : 'false'),
    ]);
  },

  async clear(): Promise<void> {
    await Promise.all([kv.delete(KEYS.CASPIT_TERMINAL_ID), kv.delete(KEYS.CASPIT_VERIFIED)]);
  },
};

// ─── Operational settings (region / sales channel / stock location) ─────────

export type OperationalSettings = {
  sales_channel_id: string | null;
  stock_location_id: string | null;
  region_id: string | null;
};

export const settingsStorage = {
  async load(): Promise<OperationalSettings> {
    const [sales_channel_id, stock_location_id, region_id] = await Promise.all([
      kv.get(KEYS.SALES_CHANNEL_ID),
      kv.get(KEYS.STOCK_LOCATION_ID),
      kv.get(KEYS.REGION_ID),
    ]);
    return { sales_channel_id, stock_location_id, region_id };
  },

  async save(partial: { sales_channel_id?: string; stock_location_id?: string; region_id?: string }): Promise<void> {
    await Promise.all([
      partial.sales_channel_id !== undefined && kv.set(KEYS.SALES_CHANNEL_ID, partial.sales_channel_id),
      partial.stock_location_id !== undefined && kv.set(KEYS.STOCK_LOCATION_ID, partial.stock_location_id),
      partial.region_id !== undefined && kv.set(KEYS.REGION_ID, partial.region_id),
    ]);
  },

  async clear(): Promise<void> {
    await Promise.all([kv.delete(KEYS.SALES_CHANNEL_ID), kv.delete(KEYS.STOCK_LOCATION_ID), kv.delete(KEYS.REGION_ID)]);
  },
};

// ─── Draft order ────────────────────────────────────────────────────────────

let draftPointerWrites = Promise.resolve();

function writeDraftPointer(write: () => Promise<void>): Promise<void> {
  const result = draftPointerWrites.then(write);
  draftPointerWrites = result.catch(() => {});
  return result;
}

export const draftOrderStorage = {
  get(): Promise<string | null> {
    return draftPointerWrites.then(() => kv.get(KEYS.DRAFT_ORDER_ID));
  },
  set(id: string): Promise<void> {
    return writeDraftPointer(() => kv.set(KEYS.DRAFT_ORDER_ID, id));
  },
  setIfEmpty(id: string): Promise<void> {
    return writeDraftPointer(async () => {
      if (!id || id.trim() !== id) throw new Error('Invalid draft.');
      const current = await kv.get(KEYS.DRAFT_ORDER_ID);
      if (current !== null && current !== id) throw new Error('Draft already exists.');
      if (current === null) await kv.set(KEYS.DRAFT_ORDER_ID, id);
      if ((await kv.get(KEYS.DRAFT_ORDER_ID)) !== id) throw new Error('Could not verify the cart.');
    });
  },
  clear(): Promise<void> {
    return writeDraftPointer(() => kv.delete(KEYS.DRAFT_ORDER_ID));
  },
  clearIfCurrent(id: string): Promise<void> {
    return writeDraftPointer(async () => {
      if ((await kv.get(KEYS.DRAFT_ORDER_ID)) === id) await kv.delete(KEYS.DRAFT_ORDER_ID);
    });
  },
};

// A single marker per draft, carrying only the confirmed order reference when known.
// It survives app restarts and is separate from the current cart pointer.
export function orderCompletionStorage(draftOrderId: string) {
  const key = `${KEYS.POS_PENDING_ORDER_COMPLETION}.${draftOrderId}`;

  async function save(value: string): Promise<void> {
    await kv.set(key, value);
    // The web adapter can be unavailable. Only proceed with a verified marker.
    if ((await kv.get(key)) !== value) throw new Error('Could not save checkout recovery state.');
  }

  return {
    async read(): Promise<{ orderId?: string; tendersPosted?: true } | null> {
      const value = await kv.get(key);
      if (value === null) return null;
      if (value.startsWith('tenders-posted:')) {
        const orderId = value.slice('tenders-posted:'.length).trim();
        return orderId ? { orderId, tendersPosted: true } : {};
      }
      const orderId = value.startsWith('order:') ? value.slice('order:'.length).trim() : '';
      // Older markers and unrecognized nonempty states still block retries.
      return orderId ? { orderId } : {};
    },
    async isPending(): Promise<boolean> {
      return (await kv.get(key)) !== null;
    },
    markPending(): Promise<void> {
      return save('pending');
    },
    recordOrderId(orderId: string): Promise<void> {
      return save(`order:${orderId}`);
    },
    recordTenderPosting(orderId: string): Promise<void> {
      return save(`tenders-posted:${orderId}`);
    },
    clear(): Promise<void> {
      return kv.delete(key);
    },
  };
}

// ─── Hardware (printer / cash drawer toggles, JSON-serialized blob) ─────────

export const hardwareStorage = {
  async loadRaw(): Promise<string | null> {
    return kv.get(KEYS.HARDWARE_SETTINGS);
  },
  async saveRaw(serialized: string): Promise<void> {
    await kv.set(KEYS.HARDWARE_SETTINGS, serialized);
  },
};

// Keep unconfirmed demo attempts across logout and reconnect. Re-entry requires
// a fresh server snapshot for this exact order and cashier before removal.
export function demoRefundStorage(sale: string) {
  return demoMovementStorage(sale, KEYS.POS_DEMO_REFUND);
}

export function demoReturnStorage(sale: string) {
  return demoMovementStorage(sale, KEYS.POS_DEMO_RETURN);
}

function demoMovementStorage(sale: string, prefix: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sale)) throw Error('Missing order identity');
  const key = prefix + '.' + sale;
  return {
    get: () => kv.get(key),
    save: (value: string) => kv.set(key, value),
    async clearIf(value: string) {
      if ((await kv.get(key)) !== value) throw Error('Movement journal changed');
      await kv.delete(key);
    },
  };
}
