import { receiptCopy } from '../receipt-copy';
const source = { sale: 'ord-test', customer: 'buyer-01', clerk: 'cashier-01', amount: 100000, location: 'site-01' };
const original = { ...source, quantity: 1, currency: 'ils', type: 'demo-only' };
it('offline printer accepts no job, reconnect sends one copy for the same sale', async () => {
  let online = false;
  const read = jest.fn(async () => original),
    printCopy = jest.fn();
  const run = receiptCopy(source, read, { reconnect: async () => online, printCopy });
  expect(await run()).toBeNull();
  expect(read).not.toHaveBeenCalled();
  online = true;
  const results = await Promise.all([run(), run()]);
  expect(results).toEqual([{ label: 'DEMO COPY', sale: source.sale, amount: source.amount, quantity: 1 }, null]);
  expect(await run()).toBeNull();
  expect(printCopy).toHaveBeenCalledTimes(1);
});
it('lost print acknowledgement does not automatically send a second copy', async () => {
  const printCopy = jest.fn(async () => {
    throw new Error('interrupted');
  });
  const run = receiptCopy(source, async () => original, { reconnect: async () => true, printCopy });
  expect(await run()).toBeNull();
  expect(await run()).toBeNull();
  expect(printCopy).toHaveBeenCalledTimes(1);
});
for (const key of Object.keys(original)) {
  it('wrong ' + key + ' prevents reprint', async () => {
    const printCopy = jest.fn();
    const run = receiptCopy(source, async () => ({ ...original, [key]: key === 'quantity' ? 2 : 'wrong' }), {
      reconnect: async () => true,
      printCopy,
    });
    expect(await run()).toBeNull();
    expect(printCopy).not.toHaveBeenCalled();
  });
}
