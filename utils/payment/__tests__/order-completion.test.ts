import { createOrderCompletion } from '../order-completion';

const prepare = async () => {};
const convert = async () => 'confirmed-order-id';

test('passes the confirmed order to payment recording and refuses a second completion', async () => {
  const run = createOrderCompletion();
  const finish = jest.fn().mockResolvedValue(undefined);

  await run(prepare, convert, finish);
  await expect(run(prepare, convert, finish)).rejects.toThrow('already completed');
  expect(finish).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledWith('confirmed-order-id');
});

test('prevents a concurrent completion while preparation is pending', async () => {
  const run = createOrderCompletion();
  const finish = jest.fn().mockResolvedValue(undefined);
  let release!: () => void;
  const first = run(() => new Promise<void>((resolve) => { release = resolve; }), convert, finish);

  await expect(run(prepare, convert, finish)).rejects.toThrow('already in progress');
  release();
  await first;
  expect(finish).toHaveBeenCalledTimes(1);
});

test('allows a new attempt after a failure before conversion', async () => {
  const run = createOrderCompletion();
  const failure = new Error('Draft amount changed');
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(run(() => Promise.reject(failure), convert, finish)).rejects.toBe(failure);
  expect(finish).not.toHaveBeenCalled();
  await run(prepare, convert, finish);
  expect(finish).toHaveBeenCalledTimes(1);
});

test.each([undefined, '   '])('never posts payment without a confirmed order ID (%p)', async (orderId) => {
  const run = createOrderCompletion();
  const finish = jest.fn().mockResolvedValue(undefined);
  const missingId = jest.fn().mockResolvedValue(orderId);

  await expect(run(prepare, missingId, finish)).rejects.toThrow('Do not charge again');
  await expect(run(prepare, missingId, finish)).rejects.toThrow('Reconcile this order');
  expect(finish).not.toHaveBeenCalled();
  expect(missingId).toHaveBeenCalledTimes(1);
});

test('a lost conversion response blocks another conversion', async () => {
  const run = createOrderCompletion();
  const timeout = jest.fn().mockRejectedValue(new Error('timeout'));
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(run(prepare, timeout, finish)).rejects.toThrow('Reconcile this order');
  await expect(run(prepare, timeout, finish)).rejects.toThrow('Reconcile this order');
  expect(timeout).toHaveBeenCalledTimes(1);
  expect(finish).not.toHaveBeenCalled();
});

test.each([404, 500])('posting error %s leaves checkout for reconciliation', async (status) => {
  const run = createOrderCompletion();
  const finish = jest.fn().mockRejectedValue({ status });

  await expect(run(prepare, convert, finish)).rejects.toThrow('Do not charge again');
  await expect(run(prepare, convert, finish)).rejects.toThrow('Reconcile this order');
  expect(finish).toHaveBeenCalledTimes(1);
});
