type ScanDraft = {
  id: string;
  sales_channel_id?: string | null;
  items?: { id: string; variant_id?: string | null; quantity: number }[] | null;
};

type ScanCart = {
  activeId: () => Promise<string | null>;
  read: (id: string) => Promise<ScanDraft>;
  add: () => Promise<string | undefined>;
};

function variantQuantity(draft: ScanDraft, id: string, channel: string, variant: string) {
  if (draft.id !== id || draft.sales_channel_id !== channel || !Array.isArray(draft.items)) {
    throw new Error('Cannot verify the register cart.');
  }
  let quantity = 0;
  const seen = new Set<string>();
  for (const item of draft.items) {
    if (!item.id || seen.has(item.id) || item.variant_id === undefined) {
      throw new Error('Incomplete cart lines.');
    }
    seen.add(item.id);
    if (item.variant_id !== variant) continue;
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0 || !Number.isSafeInteger(quantity + item.quantity)) {
      throw new Error('Invalid cart quantity.');
    }
    quantity += item.quantity;
  }
  return quantity;
}

// confirmEdit returns a preview. Only report success after rereading the saved draft.
// No retries: the write may have succeeded even if the following read fails.
export async function addVerifiedScan(variant: string, channel: string, cart: ScanCart) {
  const initial = await cart.activeId();
  let before = 0;
  if (initial !== null) {
    if (!initial || initial.trim() !== initial) throw new Error('Invalid cart ID.');
    before = variantQuantity(await cart.read(initial), initial, channel, variant);
    if (!Number.isSafeInteger(before + 1)) throw new Error('Invalid cart quantity.');
  }
  if ((await cart.activeId()) !== initial) throw new Error('Active cart changed.');

  const confirmed = await cart.add();
  if (!confirmed || confirmed.trim() !== confirmed || (initial !== null && initial !== confirmed)) {
    throw new Error('Unconfirmed cart ID.');
  }
  if ((await cart.activeId()) !== confirmed) throw new Error('Active cart changed.');
  const after = variantQuantity(await cart.read(confirmed), confirmed, channel, variant);
  if ((await cart.activeId()) !== confirmed || after !== before + 1) {
    throw new Error('Check the active cart quantity.');
  }
}
