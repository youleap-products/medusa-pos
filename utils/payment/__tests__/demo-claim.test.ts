import { requestDemoClaim, sealDemoSale } from '../demo-claim';

const ctx = { draft: 'd', session: 'lane', location: 'shop' };
const part = { method: 'card' as const, amount: 60000 };
const common = { ...ctx, operation: 'take', attempt: 'new' };
const accept = { ...common, granted: true, count: 0, ...part, ref: 'new' };
const ok = { ...common, recorded: true, count: 1, outcome: 'approved', uid: 'mock-uid-123' };
const paid = { ...part, demoRef: 'new', caspit_uid: ok.uid, pan: 'omit me' };
const run = (send: (body: Record<string, unknown>) => Promise<unknown>) =>
  requestDemoClaim(send, ctx, 'new', [], 'take', part);

it('reserves without a tender and acknowledges the exact terminal result once', async () => {
  const send = jest.fn().mockResolvedValueOnce(accept).mockResolvedValueOnce(ok);
  const claim = await run(send);
  expect(claim?.ref).toBe('new');
  expect(send.mock.calls[0][0]).toEqual({
    phase: 'reserve',
    session: 'lane',
    location: 'shop',
    attempt: 'new',
    operation: 'take',
    previous: [],
    part: { ...part, ref: 'new' },
  });
  expect(await claim?.report({ success: true, uid: ok.uid, pan: 'omit me' })).toBe(true);
  expect(await claim?.report({ success: true, uid: ok.uid })).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).not.toHaveProperty('pan');
});

it.each([
  null,
  {},
  { ...accept, granted: 'true' },
  { ...accept, count: 1 },
  { ...accept, amount: 40000 },
  { ...accept, session: 'other' },
  { ...accept, draft: 'other' },
  { ...accept, operation: 'remove' },
  { ...accept, location: 'different' },
  { ...accept, attempt: 'old' },
  { ...accept, ref: 'old' },
  { ...accept, method: 'cash' },
])('blocks absent or mismatched reservation (%#)', async (reply) => {
  await expect(run(async () => reply)).resolves.toBeNull();
});
it.each([404, 409, 503, 'timeout'])('does not repeat an unconfirmed reservation (%s)', async (status) => {
  const send = jest.fn(async () => {
    throw { status };
  });
  await expect(run(send)).resolves.toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
});
it.each([
  null,
  { ...ok, recorded: false },
  { ...ok, uid: 'mock-uid-456' },
  { ...ok, outcome: 'declined' },
  { ...ok, count: 0 },
  { ...ok, session: 'other' },
  { ...ok, attempt: 'old' },
  { ...ok, draft: 'other' },
  { ...ok, operation: 'remove' },
])('never commits an ambiguous acknowledgement (%#)', async (reply) => {
  const send = jest.fn().mockResolvedValueOnce(accept).mockResolvedValueOnce(reply);
  const claim = await run(send);
  expect(await claim?.report({ success: true, uid: ok.uid })).toBe(false);
});
it('does not repeat a dispatch or result on network loss', async () => {
  const send = jest.fn().mockResolvedValueOnce(accept).mockRejectedValueOnce({ status: 404 });
  const claim = await run(send);
  expect(await claim?.report({ success: true, uid: ok.uid })).toBe(false);
  expect(await claim?.report({ success: true, uid: ok.uid })).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});
it('recognizes only explicit negative mock evidence as a decline', async () => {
  const send = jest
    .fn()
    .mockResolvedValueOnce(accept)
    .mockResolvedValueOnce({
      ...common,
      recorded: true,
      count: 0,
      outcome: 'declined',
    });
  const claim = await run(send);
  expect(await claim?.report({ success: false, errorCode: 'MOCK_DECLINE' })).toBe(true);
  expect(send.mock.calls[1][0].code).toBe('MOCK_DECLINE');
});
it.each([
  { success: true },
  { success: true, uid: 'foreign-reference' },
  { success: false },
  { success: false, errorCode: 'REVIEW' },
  { success: false, errorCode: 'MOCK_DECLINE', uid: 'mock-uid-7' },
])('keeps uncertain results blocked and omits unexpected references (%#)', async (result) => {
  const send = jest.fn().mockResolvedValueOnce(accept).mockResolvedValueOnce(ok);
  const claim = await run(send);
  expect(await claim?.report(result)).toBe(false);
  expect(send.mock.calls[1][0].outcome).toBe('unknown');
  expect(send.mock.calls[1][0].uid).toBeUndefined();
});
it('requires the exact staged card for its void and never sends a PAN', async () => {
  const send = jest
    .fn()
    .mockResolvedValueOnce({ ...accept, operation: 'remove', attempt: 'cancel', count: 1, uid: ok.uid });
  const remove = (item: typeof paid) => requestDemoClaim(send, ctx, 'cancel', [paid], 'remove', item);
  expect(await remove({ ...paid, caspit_uid: 'mock-uid-22' })).toBeNull();
  expect(await remove({ ...paid, demoRef: 'other' })).toBeNull();
  expect(send).not.toHaveBeenCalled();
  const claim = await remove(paid);
  expect(send.mock.calls[0][0].part).toEqual({ ...part, ref: 'new', uid: ok.uid });
  expect(await claim?.report({ success: true, uid: 'mock-uid-22' })).toBe(false);
  expect(send.mock.calls[1][0].outcome).toBe('unknown');
});
it('never converts before verifying the split and the cart owner', async () => {
  const reply = { ...ctx, sealed: true, amount: part.amount, count: 1 };
  expect(await sealDemoSale(async () => reply, ctx, [paid])).toBe(true);
  expect(await sealDemoSale(async () => reply, ctx, [part])).toBe(false);
  expect(await sealDemoSale(async () => reply, ctx, [{ ...paid, amount: 1 }])).toBe(false);
  expect(await sealDemoSale(async () => reply, { ...ctx, session: 'other' }, [paid])).toBe(false);
  expect(
    await sealDemoSale(
      async () => {
        throw new Error('offline');
      },
      ctx,
      [paid],
    ),
  ).toBe(false);
});
