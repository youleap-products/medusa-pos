import { requestDemoClaim } from '../demo-claim';
const part = { method: 'card' as const, amount: 60000 };
const accept = { granted: true, draft: 'd', session: 'lane', operation: 'take', count: 1, ...part };
const run = (send: () => Promise<unknown>) => requestDemoClaim(send, 'd', 'lane', 'shop', [], 'take', part);

it('requires a matching preflight response before changing a tender', async () => {
  await expect(run(async () => accept)).resolves.toBe(true);
});
it.each([null, {}, { ...accept, granted: 'true' }, { ...accept, count: 2 }, { ...accept, amount: 40000 },
  { ...accept, session: 'other' }, { ...accept, draft: 'other' }, { ...accept, operation: 'remove' },
  { ...accept, method: 'cash' }])('blocks an absent or mismatched claim (%#)', async reply => {
  await expect(run(async () => reply)).resolves.toBe(false);
});
it.each([404, 409, 503, 'timeout'])('does not repeat an unconfirmed request (%s)', async status => {
  const send = jest.fn(async () => { throw { status }; });
  await expect(run(send)).resolves.toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});
it('omits card details and validates the remaining count during removal', async () => {
  const send = jest.fn(async (_body: Record<string, unknown>) => ({ ...accept, operation: 'remove', count: 0 }));
  const tender = { ...part, pan: 'fake', caspit_uid: 'private' };
  expect(await requestDemoClaim(send, 'd', 'lane', 'shop', [tender], 'remove', tender)).toBe(true);
  expect(send.mock.calls[0][0]).toEqual({ session: 'lane', location: 'shop', previous: [part], operation: 'remove', part });
});
