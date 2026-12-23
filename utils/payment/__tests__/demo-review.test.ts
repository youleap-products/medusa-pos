import { demoReview } from '../demo-review';

const context = { origin: 'http://127.0.0.1:19125', draft: 'order_123', clerk: 'operator-1', location: 'counter-1' };
const attempt = '41446b14-e846-432c-9a43-4902cd2f9935';
const lookup = 'dbc96fd0-ee24-43f0-b04e-d20526737c1f';
const response = {
  draft: context.draft,
  clerk: context.clerk,
  location: context.location,
  attempt,
  method: 'card',
  operation: 'take',
  amount: 45000,
  state: 'approved',
  ledger: 'unposted',
  status: 'draft',
};
function fixture() {
  let value: string | null = null;
  const store = {
    get: jest.fn(async (_key: string) => value),
    set: jest.fn(async (_key: string, text: string) => {
      value = text;
    }),
    delete: jest.fn(async (_key: string) => {
      value = null;
    }),
  };
  const journal = demoReview(store, context);
  return { store, journal, remember: () => journal.remember(attempt, lookup, 'take', 'card', 45000), raw: () => value };
}
describe('isolated checkout review', () => {
  it('stores only a read reference, reloads without a write session and never clears by reading', async () => {
    const { store, journal, remember, raw } = fixture();
    expect(await journal.blocked()).toBe(false);
    await remember();
    const saved = raw();
    expect(JSON.parse(saved!)).toEqual({
      ...context,
      attempt,
      lookup,
      operation: 'take',
      method: 'card',
      amount: 45000,
    });
    const reopened = demoReview(store, context);
    expect(await reopened.blocked()).toBe(true);
    const read = jest.fn(async () => ({ ...response, uid: 'do-not-display', session: 'do-not-display' }));
    expect(await reopened.read(read)).toEqual({
      action: 'Card payment',
      amount: 45000,
      result: 'Approved in simulator',
      posting: 'No entry in the demo ledger',
      order: 'Draft open',
    });
    expect(read).toHaveBeenCalledWith('/admin/orders/order_123/pos-demo-claim', {
      'X-Pos-Review-Attempt': attempt,
      'X-Pos-Review-Key': lookup,
      'X-Pos-Review-Location': context.location,
    });
    await reopened.clear();
    expect(raw()).toBe(saved);
    expect(store.delete).not.toHaveBeenCalled();
    expect(store.set).toHaveBeenCalledTimes(1);
  });
  it.each([
    { draft: 'order_999' },
    { clerk: 'operator-2' },
    { location: 'counter-2' },
    { origin: 'http://127.0.0.1:19127' },
  ])('keeps different context blocked without sending a lookup (%#)', async (patch) => {
    const { store, remember } = fixture();
    await remember();
    const read = jest.fn();
    const next = demoReview(store, { ...context, ...patch });
    expect(await next.blocked()).toBe(true);
    await expect(next.read(read)).resolves.toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it.each([
    { clerk: 'other' },
    { attempt: lookup },
    { amount: '45000' },
    { amount: 45001 },
    { location: 'elsewhere' },
    { draft: 'order_999' },
    { method: 'cash' },
    { operation: 'remove' },
    { ledger: 'unexpected' },
    { ledger: 'paid' },
    { status: 'completed' },
    { state: '__proto__' },
    { status: 'deleted' },
    { state: 'APPROVED' },
  ])('never displays mismatched server information (%#)', async (patch) => {
    const { journal, remember } = fixture();
    await remember();
    expect(await journal.read(async () => ({ ...response, ...patch }))).toBeNull();
    expect(await journal.blocked()).toBe(true);
  });
  it.each([null, undefined, {}, [], true, 404])(
    'does not interpret an absent result as approval (%#)',
    async (value) => {
      const { journal, remember } = fixture();
      await remember();
      await expect(journal.read(async () => value)).resolves.toBeNull();
      expect(await journal.blocked()).toBe(true);
    },
  );
  it.each(['reserved', 'unknown', 'review', 'declined', 'approved'])(
    'leaves a read-only report for state %s',
    async (state) => {
      const { journal, remember } = fixture();
      await remember();
      const status = await journal.read(async () => ({ ...response, state }));
      expect(status?.result).toBeDefined();
      expect(await journal.blocked()).toBe(true);
    },
  );
  it('recognizes a posted amount without claiming completion', async () => {
    const { journal, remember } = fixture();
    await remember();
    expect(await journal.read(async () => ({ ...response, status: 'pending', ledger: 'paid' }))).toMatchObject({
      posting: 'Payment recorded in the demo ledger',
      order: 'Order pending',
    });
  });
  it('drops late status if a newer action was stored during read', async () => {
    const { journal, remember } = fixture();
    await remember();
    const result = await journal.read(async () => {
      await journal.remember(lookup, attempt, 'remove', 'card', 45000);
      return response;
    });
    expect(result).toBeNull();
  });
  it('cannot replace a bookmark on reopening or clear another record', async () => {
    const { journal, remember, store, raw } = fixture();
    await remember();
    await expect(demoReview(store, context).remember(lookup, attempt, 'remove', 'card', 45000)).rejects.toThrow();
    await store.set('fake', 'newer');
    await journal.clear();
    expect(raw()).toBe('newer');
  });
  it('declines to proceed when storage is read-only or corrupt', async () => {
    const { journal, store, remember } = fixture();
    store.set.mockImplementationOnce(async () => {});
    await expect(remember()).rejects.toThrow();
    await store.set('fake', '{');
    expect(await journal.blocked()).toBe(true);
    const request = jest.fn();
    expect(await journal.read(request)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
  it('stays blocked on a failed storage read or connectivity problem', async () => {
    const { journal, store, remember } = fixture();
    store.get.mockRejectedValueOnce(Error('offline'));
    expect(await journal.blocked()).toBe(true);
    await remember();
    const read = jest.fn(async () => {
      throw Error('offline');
    });
    expect(await journal.read(read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(await journal.blocked()).toBe(true);
  });
  it('forbids non-local servers and an attempt used as its own read key', async () => {
    const { journal, store } = fixture();
    await expect(journal.remember(attempt, attempt, 'take', 'card', 1)).rejects.toThrow();
    await expect(
      demoReview(store, { ...context, origin: 'https://example.invalid' }).remember(attempt, lookup, 'take', 'cash', 1),
    ).rejects.toThrow();
    expect(store.set).not.toHaveBeenCalled();
  });
});

describe('final attempt for the original completed order', () => {
  const last = { method: 'card' as const, ref: attempt, amount: 45000 };
  const verified = { ...response, ledger: 'paid', status: 'completed' };
  test.each([
    { ledger: 'unposted' },
    { status: 'pending' },
    { state: 'unknown' },
    { state: 'declined' },
    { attempt: lookup },
    { amount: 1 },
    { clerk: 'other' },
    { location: 'site' },
    { method: 'cash' },
    { operation: 'remove' },
  ])('mismatch %p', async (patch) => {
    const f = fixture();
    await f.remember();
    await expect(f.journal.matchedTicket([last], async () => ({ ...verified, ...patch }))).rejects.toThrow();
    expect(f.store.delete).not.toHaveBeenCalled();
  });
  test('changed before clear', async () => {
    const f = fixture();
    await f.remember();
    const ticket = await f.journal.matchedTicket([last], async () => verified);
    expect(await ticket.same()).toBe(true);
    await f.store.set('key', 'new');
    expect(await ticket.same()).toBe(false);
    await expect(ticket.clear()).rejects.toThrow();
    expect(f.raw()).toBe('new');
  });
  test('a different tender and cashier cannot use the ticket', async () => {
    const f = fixture();
    await f.remember();
    const read = jest.fn(async () => verified);
    await expect(f.journal.matchedTicket([{ ...last, ref: lookup }], read)).rejects.toThrow();
    await expect(demoReview(f.store, { ...context, clerk: 'new' }).matchedTicket([last], read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(f.store.delete).not.toHaveBeenCalled();
  });
  test('clear only the verified ticket', async () => {
    const f = fixture();
    await f.remember();
    const ticket = await f.journal.matchedTicket([last], async () => verified);
    expect(f.store.delete).not.toHaveBeenCalled();
    await ticket.clear();
    expect(f.raw()).toBeNull();
  });
});
