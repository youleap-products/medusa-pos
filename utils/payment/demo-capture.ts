import { practiceLineTotal } from '../catalog/migration-practice';
import { z } from 'zod/v4';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const uuid = z.uuid();
const amount = z.number().int().min(1).max(300000);
const item = z.strictObject({ id: key, quantity: z.number().int().min(1).max(3) });
const part = z.strictObject({ method: z.enum(['cash', 'card']), ref: uuid, amount });
const identity = z.strictObject({
  sale: key,
  clerk: key,
  location: key,
  customer: key,
  pickup: key,
  collection: key,
  payment: key,
  amount,
  lines: z.array(item).min(1).max(3),
});
const schema = identity.extend({
  shift: uuid,
  capture: key,
  parts: z.array(part).min(1).max(8),
  state: z.enum(['captured', 'posted', 'closing', 'completed']),
});
export type CaptureIdentity = z.infer<typeof identity>;
export type CaptureProof = z.infer<typeof schema>;
type Action = 'match' | 'finish';
type Command = Omit<CaptureProof, 'state'> & { action: Action; confirm: true };
type IO = { current: () => Promise<boolean>; read: () => Promise<unknown>; write: (body: Command) => Promise<unknown> };

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw Error('Check the original order and payment before proceeding.');
}
export function capturePath(sale: string) {
  return '/admin/orders/' + key.parse(sale) + '/pos-demo-capture';
}
function shape(input: CaptureIdentity) {
  const id = identity.parse(input);
  id.lines.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  requireMatch(new Set(id.lines.map((x) => x.id)).size === id.lines.length);
  requireMatch(practiceLineTotal(id.lines.reduce((a, x) => a + x.quantity, 0), id.amount));
  return id;
}
function proof(raw: unknown, scope: CaptureIdentity) {
  const { state, shift, parts, capture, ...rawId } = schema.parse(raw);
  const id = shape(rawId);
  requireMatch(JSON.stringify(id) === JSON.stringify(shape(scope)));
  requireMatch(new Set(parts.map((x) => x.ref)).size === parts.length);
  requireMatch(parts.reduce((a, p) => a + p.amount, 0) === id.amount);
  return { ...id, shift, capture, parts, state };
}
const sending = new Set<string>();
export async function checkCapture(scope: CaptureIdentity, io: IO, approved?: CaptureProof): Promise<CaptureProof> {
  const snapshot = shape(scope);
  const read = async () => {
    requireMatch(await io.current());
    const found = proof(await io.read(), snapshot);
    requireMatch(await io.current());
    return found;
  };
  if (!approved) return read();
  const { state, ...bound } = proof(approved, snapshot);
  requireMatch(state === 'captured' || state === 'posted');
  const action = state === 'captured' ? 'match' : 'finish';
  requireMatch(!sending.has(bound.sale));
  sending.add(bound.sale);
  try {
    const verify = async () => {
      const { state: latest, ...id } = await read();
      requireMatch(JSON.stringify(bound) === JSON.stringify(id));
      return latest;
    };
    const current = await verify();
    // Even if a second station has already matched, never escalate an
    // approval to the next operation.
    if (current !== state) {
      requireMatch(current === 'completed' || (state === 'captured' && current === 'posted'));
      return { ...bound, state: current };
    }
    requireMatch(await io.current());
    try {
      await io.write({ ...bound, confirm: true, action });
    } catch {
      // Only a new GET for the same evidence can confirm a lost response.
    }
    const latest = await verify();
    requireMatch(latest === 'completed' || (state === 'captured' && latest === 'posted'));
    return { ...bound, state: latest };
  } finally {
    sending.delete(bound.sale);
  }
}
