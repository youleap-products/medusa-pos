import { type Command, reservedTerminal, simulator } from '../providers/register/register-link';
import { attemptGuard } from '../attempts';
const a = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const b = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const ticket: Command = {
  draft: 'draft1',
  clerk: 'c1',
  customer: 'cu1',
  location: 'l1',
  shift: b,
  terminal: simulator,
  currency: 'ils',
  amount: 60000,
  attempt: a,
  operation: 'take',
  ref: a,
  original: null,
};
const answer = { ...ticket, result: 'approved', uid: 'mock-uid-101' };
const card = { amount: 60000, orderId: a.replace(/-/g, '').slice(-19) };
const hold = { success: false, errorCode: 'REVIEW' };
function fixture(reply: unknown, record: unknown) {
  const send = jest.fn(async () => reply),
    read = jest.fn(async () => record);
  return { send, read, terminal: reservedTerminal(ticket, { send, read }, 25) };
}
it('only issues once after an explicit admission even if the acknowledgement is lost', async () => {
  const { terminal, send, read } = fixture(undefined, answer);
  const results = await Promise.all([terminal.charge(card), terminal.charge(card)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(a);
  expect(results[0]).toMatchObject({ success: true, uid: answer.uid });
  expect(results[1]).toMatchObject(hold);
  expect(await terminal.charge(card)).toMatchObject(hold);
  expect(await terminal.cancel(answer.uid, card.amount)).toMatchObject(hold);
});
it('rejects a changed amount and unbound cancellation before dispatch', async () => {
  const { terminal, send } = fixture(answer, answer);
  expect(await terminal.charge({ ...card, orderId: "other" })).toMatchObject(hold);
  expect(await terminal.charge({ ...card, amount: 1 })).toMatchObject(hold);
  expect(await terminal.cancel(answer.uid, card.amount)).toMatchObject(hold);
  expect(send).not.toHaveBeenCalled();
});
it('lost response and 404 leave the marker across remount, never retry', async () => {
  const events = new Map<string, string>();
  const store = {
    get: async (k: string) => events.get(k) ?? null,
    set: async (k: string, v: string) => {
      events.set(k, v);
    },
    delete: async (k: string) => {
      events.delete(k);
    },
  };
  const send = jest.fn(async () => {
    throw Error('network');
  });
  const read = jest.fn(async () => {
    throw Error('404');
  });
  const journal = () => attemptGuard(store, reservedTerminal(ticket, { send, read }), () => card.orderId);
  expect(await journal().tender('sale', [], card.amount, 'card')).toMatchObject(hold);
  await expect(journal().tender('sale', [], card.amount, 'card')).rejects.toThrow('Reconciliation');
  await expect(journal().tender('sale', [], 1, 'cash')).rejects.toThrow('Reconciliation');
  expect(await journal().matches('sale', [])).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});
it('late positive acknowledgement cannot bypass an unavailable read', async () => {
  jest.useFakeTimers();
  try {
    let wake!: (v: unknown) => void;
    const send = jest.fn(
      () =>
        new Promise((resolve) => {
          wake = resolve;
        }),
    );
    const read = jest.fn(async () => null);
    const t = reservedTerminal(ticket, { send, read }, 20);
    const p = t.charge(card);
    await jest.advanceTimersByTimeAsync(30);
    expect(await p).toMatchObject(hold);
    wake(answer);
    expect(await t.charge(card)).toMatchObject(hold);
    expect(send).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});
it('decline requires a consistent terminal record', async () => {
  const declined = { ...ticket, result: 'declined', uid: null };
  expect(await fixture(declined, declined).terminal.charge(card)).toMatchObject({
    success: false,
    errorCategory: 'card',
    errorCode: 'MOCK_DECLINE',
  });
  expect(await fixture(answer, declined).terminal.charge(card)).toMatchObject(hold);
  expect(await fixture(declined, answer).terminal.charge(card)).toMatchObject(hold);
});
for (const key of Object.keys(answer)) {
  it('rejects divergent ' + key + ' in reply or readback', async () => {
    const swapped = { ...answer, [key]: key === 'uid' ? 'mock-uid-102' : 'changed' };
    expect(await fixture(answer, swapped).terminal.charge(card)).toMatchObject(hold);
    expect(await fixture(swapped, answer).terminal.charge(card)).toMatchObject(hold);
  });
}
it.each([null, undefined, {}, [], { ...answer, pan: 'unexpected' }, { ...answer, uid: 'foreign' }])(
  'does not trust incomplete record %#',
  async (record) => {
    expect(await fixture(answer, record).terminal.charge(card)).toMatchObject(hold);
  },
);
it('void requires the exact original approval and same amount', async () => {
  const cmd: Command = { ...ticket, attempt: b, operation: 'remove', original: answer.uid };
  const ok = { ...cmd, result: 'approved', uid: cmd.original };
  const send = jest.fn(async () => ok);
  const t = reservedTerminal(cmd, { send, read: async () => ok });
  expect(await t.charge(card)).toMatchObject(hold);
  expect(await t.cancel('mock-uid-2', card.amount)).toMatchObject(hold);
  expect(await t.cancel(answer.uid, 1)).toMatchObject(hold);
  expect(send).not.toHaveBeenCalled();
  expect(await t.cancel(answer.uid, card.amount)).toMatchObject({ success: true, uid: answer.uid });
  expect(await t.cancel(answer.uid, card.amount)).toMatchObject(hold);
  expect(send).toHaveBeenCalledTimes(1);
});
