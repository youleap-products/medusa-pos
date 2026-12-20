import { addVerifiedScan } from '../scan-cart';

function setup(fresh = false) {
  const state = {
    active: fresh ? null : 'draft',
    confirmed: 'draft',
    id: 'draft',
    channel: 'register',
    before: [2, 3],
    after: fresh ? [1] : [2, 4],
    adds: 0,
    reads: 0,
    failRead: false,
    switchOnRead: false,
    failAdd: false,
  };
  const scan = () =>
    addVerifiedScan('ring', 'register', {
      activeId: async () => state.active,
      read: async (id) => {
        expect(id).toBe('draft');
        state.reads++;
        if (state.switchOnRead) state.active = 'other';
        if (state.failRead && state.adds) throw new Error('offline');
        const quantities = state.adds ? state.after : state.before;
        return {
          id: state.id,
          sales_channel_id: state.channel,
          items: [
            { id: 'other', variant_id: 'other', quantity: 4 },
            ...quantities.map((quantity, i) => ({ id: String(i), variant_id: 'ring', quantity })),
          ],
        };
      },
      add: async () => {
        state.adds++;
        if (state.failAdd) throw new Error('timeout');
        state.active = 'draft';
        return state.confirmed;
      },
    });
  return { state, scan };
}

it('checks the newly created cart on the server exactly once', async () => {
  const { state, scan } = setup(true);
  await scan();
  expect(state.adds).toBe(1);
  expect(state.reads).toBe(1);
});

it('counts all lines of the selected variant before and after a single add', async () => {
  const { state, scan } = setup();
  await scan();
  expect(state.adds).toBe(1);
  expect(state.reads).toBe(2);
});

it('rejects a stale channel, wrong draft or switched active cart before writing', async () => {
  for (const change of [{ channel: 'other' }, { id: 'other' }, { switchOnRead: true }]) {
    const { state, scan } = setup();
    Object.assign(state, change);
    await expect(scan()).rejects.toThrow();
    expect(state.adds).toBe(0);
  }
});

it('withholds success on missing, unchanged, doubled or invalid quantities without retrying', async () => {
  for (const after of [[], [5], [4, 3], [5.5, 0.5], [0, 6]]) {
    const { state, scan } = setup();
    state.after = after;
    await expect(scan()).rejects.toThrow();
    expect(state.adds).toBe(1);
  }
});

it('withholds success if the first write is uncertain or its saved draft cannot be verified', async () => {
  for (const change of [
    { failAdd: true },
    { failRead: true },
    { after: [] },
    { confirmed: '' },
    { confirmed: 'other' },
    { id: 'other' },
    { channel: 'other' },
    { switchOnRead: true },
  ]) {
    const { state, scan } = setup(true);
    Object.assign(state, change);
    await expect(scan()).rejects.toThrow();
    expect(state.adds).toBe(1);
  }
});
