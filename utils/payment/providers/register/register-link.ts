import type { PaymentResult } from '../../types';

// A single terminal request is bound to the reservation granted by the register server.
// Adapters never receive a PAN, a user profile or an arbitrary endpoint.
export const simulator = 'register-01-mock';
export type Command = Readonly<{
  terminal: string;
  draft: string;
  attempt: string;
  operation: 'take' | 'remove';
  amount: number;
  currency: 'ils';
  ref: string;
  original: string | null;
  clerk: string;
  location: string;
  customer: string;
  shift: string;
}>;
export interface RegisterTransport {
  send(command: Command): Promise<unknown>;
  read(attempt: string): Promise<unknown>;
}
const uid = (v: unknown): v is string => typeof v === 'string' && /^mock-uid-[0-9]{1,24}$/.test(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const uncertain = (): PaymentResult => ({ success: false, errorCode: 'REVIEW', errorCategory: 'comm' });
type Reply = Command & { result: 'approved' | 'declined'; uid: string | null };
const valid = (cmd: Command) => {
  const fields = [
    'terminal',
    'draft',
    'attempt',
    'operation',
    'amount',
    'currency',
    'ref',
    'original',
    'clerk',
    'location',
    'customer',
    'shift',
  ];
  return (
    Object.keys(cmd).length === fields.length &&
    fields.every((k) => Object.prototype.hasOwnProperty.call(cmd, k)) &&
    [cmd.draft, cmd.clerk, cmd.location, cmd.customer].every((s) => typeof s === 'string' && !!s && s.trim() === s) &&
    cmd.terminal === simulator &&
    cmd.currency === 'ils' &&
    uuid(cmd.shift) &&
    uuid(cmd.attempt) &&
    uuid(cmd.ref) &&
    Number.isSafeInteger(cmd.amount) &&
    cmd.amount > 0 &&
    (cmd.operation === 'take'
      ? cmd.ref === cmd.attempt && cmd.original === null
      : cmd.operation === 'remove' && cmd.ref !== cmd.attempt && uid(cmd.original))
  );
};

function matches(reply: unknown, cmd: Command): reply is Reply {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return false;
  const obj = reply as Record<string, unknown>;
  if (
    Object.keys(obj).length !== Object.keys(cmd).length + 2 ||
    !Object.entries(cmd).every(([key, v]) => obj[key] === v)
  )
    return false;
  return obj.result === 'approved'
    ? uid(obj.uid) && (!cmd.original || obj.uid === cmd.original)
    : obj.result === 'declined' && obj.uid === null;
}

async function bounded(fn: () => Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Only a simulator may use this implementation. A lost dispatch acknowledgement
// can be resolved by reading the *same* immutable event. No resubmission or fallback.
export function reservedTerminal(input: Command, io: RegisterTransport, timeout = 6000) {
  const cmd = Object.freeze({ ...input });
  let started = false;
  async function dispatch(): Promise<PaymentResult> {
    if (started || !valid(cmd)) return uncertain();
    started = true;
    let ack: unknown;
    try {
      ack = await bounded(() => io.send(cmd), timeout);
    } catch {
      /* read back below */
    }
    if (ack !== undefined && ack !== null && !matches(ack, cmd)) return uncertain();
    try {
      const event = await bounded(() => io.read(cmd.attempt), timeout);
      if (!matches(event, cmd)) return uncertain();
      if (matches(ack, cmd) && (ack.uid !== event.uid || ack.result !== event.result)) return uncertain();
      if (event.result === 'declined') return { success: false, errorCode: 'MOCK_DECLINE', errorCategory: 'card' };
      return { success: true, uid: event.uid!, cardName: 'Simulation' };
    } catch {
      return uncertain();
    }
  }
  return {
    charge: async ({ amount, orderId }: { amount: number; orderId: string }) =>
      cmd.operation === 'take' && amount === cmd.amount && orderId === cmd.attempt.replace(/-/g, '').slice(-19)
        ? dispatch()
        : uncertain(),
    cancel: async (original: string, amount: number) =>
      cmd.operation === 'remove' && original === cmd.original && amount === cmd.amount ? dispatch() : uncertain(),
    // The journal must not recover one reservation using another reservation's status.
    getStatus: async () => uncertain(),
  };
}
