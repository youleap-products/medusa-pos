// The optional loopback fixture only. The browser cannot create or consume an approval by itself.
export type ManagerContext = {
  draft: string;
  customer: string;
  clerk: string;
  location: string;
  amount: number;
  ref: string;
};
export type ManagerSend = (body: Record<string, unknown>) => Promise<unknown>;
type Phase = 'request' | 'approve' | 'reject';

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export async function managerResolution(
  send: ManagerSend,
  context: ManagerContext,
  phase: Phase,
  ticket?: { id: string; pin: string },
): Promise<{ id: string; state: 'approved' | 'pending' | 'denied' } | null> {
  const { draft, amount, clerk, ref, customer, location } = context;
  if (
    !draft ||
    !clerk ||
    !customer ||
    !location ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !validId(ref) ||
    !['request', 'approve', 'reject'].includes(phase) ||
    (phase === 'request' ? !!ticket : !ticket || !validId(ticket.id) || !/^\d{6}$/.test(ticket.pin))
  )
    return null;
  const part = {
    clerk,
    customer,
    location,
    ref,
    amount,
    action: 'remove-card',
    currency: 'ils',
    reason: 'change-payment-method',
  };
  try {
    const raw = await send({ ...part, phase, ...ticket });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const res = raw as Record<string, unknown>;
    const state = phase === 'request' ? 'pending' : phase === 'approve' ? 'approved' : 'denied';
    const id = res.id;
    if (!validId(id) || (ticket && ticket.id !== id)) return null;
    const expected = { ...part, draft, id, state };
    if (
      Object.keys(expected).length !== Object.keys(res).length ||
      Object.entries(expected).some(([k, v]) => res[k] !== v)
    )
      return null;
    return { id, state };
  } catch {
    return null;
  }
}
