import { dehydrate, onlineManager, QueryClient } from '@tanstack/react-query';
import { draftOrderStorage, orderCompletionStorage } from '../../storage';
import { KEYS } from '../../storage/keys';
import { kv } from '../../storage/kv';
import {
  currentCheckoutRecoveryQuery,
  pendingOrderCompletionQuery,
  reconciliationOrderStatusQuery,
  shouldDehydrateCheckoutQuery,
} from '../order-completion-query';

jest.mock('../../storage/kv', () => ({
  kv: { get: jest.fn(), set: jest.fn(), delete: jest.fn() },
}));

const get = jest.mocked(kv.get);
const set = jest.mocked(kv.set);
const remove = jest.mocked(kv.delete);
const store = 'https://store.example';
const operator = 'operator-one';

beforeEach(() => {
  const values = new Map<string, string>();
  get.mockImplementation(async (key) => values.get(key) ?? null);
  set.mockImplementation(async (key, value) => { values.set(key, value); });
  remove.mockImplementation(async (key) => { values.delete(key); });
});

test('reads a pending reference after reopening the same draft and keeps other drafts independent', async () => {
  const original = orderCompletionStorage('draft_one');
  await original.markPending();
  await original.recordOrderId('order_one');

  const reopened = orderCompletionStorage('draft_one');
  await expect(reopened.read()).resolves.toEqual({ orderId: 'order_one' });
  await expect(reopened.isPending()).resolves.toBe(true);
  await expect(orderCompletionStorage('draft_two').read()).resolves.toBeNull();
  await reopened.clear();
  await expect(original.read()).resolves.toBeNull();
});

test.each(['pending', 'unknown-old-value', 'order:   ', 'tenders-posted:   '])('keeps a pending guard with no known order for %p', async (value) => {
  get.mockResolvedValue(value);
  const recovery = orderCompletionStorage('draft_one');
  await expect(recovery.read()).resolves.toEqual({});
  await expect(recovery.isPending()).resolves.toBe(true);
});

test('rediscovers acknowledged tender posting without clearing the recovery guard', async () => {
  const recovery = orderCompletionStorage('draft_one');
  await recovery.markPending();
  await recovery.recordOrderId('order_one');
  await recovery.recordTenderPosting('order_one');

  const reopened = orderCompletionStorage('draft_one');
  await expect(reopened.read()).resolves.toEqual({ orderId: 'order_one', tendersPosted: true });
  await expect(reopened.isPending()).resolves.toBe(true);
});

test('requires read-back of the converted order reference before recording payment', async () => {
  const recovery = orderCompletionStorage('draft_one');
  await recovery.markPending();
  set.mockResolvedValue(undefined);

  await expect(recovery.recordOrderId('order_one')).rejects.toThrow('Could not save checkout recovery state');
  await expect(recovery.read()).resolves.toEqual({});
});

test('reads the recovery marker when checkout reopens offline', async () => {
  const storage = orderCompletionStorage('draft_offline');
  await storage.recordTenderPosting('order_offline');
  const client = new QueryClient();
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);

  try {
    await expect(client.fetchQuery(pendingOrderCompletionQuery('draft_offline'))).resolves.toEqual({
      orderId: 'order_offline',
      tendersPosted: true,
    });
  } finally {
    client.clear();
    onlineManager.setOnline(wasOnline);
  }
});

test('surfaces a recovery storage error immediately while offline', async () => {
  const client = new QueryClient();
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);
  get.mockRejectedValueOnce(new Error('Recovery storage unavailable'));

  try {
    const options = pendingOrderCompletionQuery('draft_storage_error');
    await expect(client.fetchQuery(options)).rejects.toThrow('Recovery storage unavailable');
    expect(client.getQueryState(options.queryKey)?.status).toBe('error');
  } finally {
    client.clear();
    onlineManager.setOnline(wasOnline);
  }
});

test('finds the interrupted checkout from the cart before Medusa is reachable', async () => {
  await draftOrderStorage.set('draft_offline');
  await orderCompletionStorage('draft_offline').recordOrderId('order_offline');
  const client = new QueryClient();
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);

  try {
    await expect(client.fetchQuery(currentCheckoutRecoveryQuery)).resolves.toBe('draft_offline');
  } finally {
    client.clear();
    onlineManager.setOnline(wasOnline);
  }
});

test('does not route the cart to recovery for a different draft', async () => {
  await draftOrderStorage.set('current_draft');
  await orderCompletionStorage('different_draft').markPending();
  const client = new QueryClient();

  try {
    await expect(client.fetchQuery(currentCheckoutRecoveryQuery)).resolves.toBeNull();
  } finally {
    client.clear();
  }
});

test('finds the current checkout for reconciliation when its marker cannot be read', async () => {
  get.mockImplementation(async key => {
    if (key === KEYS.DRAFT_ORDER_ID) return 'draft_needs_review';
    throw new Error('Recovery storage unavailable');
  });
  const client = new QueryClient();

  try {
    await expect(client.fetchQuery(currentCheckoutRecoveryQuery)).resolves.toBe('draft_needs_review');
  } finally {
    client.clear();
  }
});

test('clearing a resolved draft keeps a different active cart', async () => {
  await draftOrderStorage.set('new_cart');

  await draftOrderStorage.clearIfCurrent('previous_cart');
  await expect(draftOrderStorage.get()).resolves.toBe('new_cart');
  await draftOrderStorage.clearIfCurrent('new_cart');
  await expect(draftOrderStorage.get()).resolves.toBeNull();
});

test('switching carts waits for earlier cleanup of the active cart', async () => {
  await draftOrderStorage.set('previous_cart');
  const deletePointer = remove.getMockImplementation()!;
  let finishDelete!: () => void;
  const pendingDelete = new Promise<void>(resolve => { finishDelete = resolve; });
  let beginDelete!: () => void;
  const deletionStarted = new Promise<void>(resolve => { beginDelete = resolve; });
  remove.mockImplementationOnce(async key => {
    beginDelete();
    await pendingDelete;
    await deletePointer(key);
  });

  const cleanup = draftOrderStorage.clearIfCurrent('previous_cart');
  await deletionStarted;
  const switchCart = draftOrderStorage.set('new_cart');
  finishDelete();
  await Promise.all([cleanup, switchCart]);

  await expect(draftOrderStorage.get()).resolves.toBe('new_cart');
});

test('reads order and payment statuses separately without releasing reconciliation', async () => {
  const client = new QueryClient();
  const readOrder = jest.fn().mockResolvedValue({
    order: { id: 'order_recovery', status: 'completed', payment_status: 'partially_captured' },
  });
  const recovery = orderCompletionStorage('draft_recovery');
  await recovery.recordOrderId('order_recovery');

  try {
    await expect(client.fetchQuery(reconciliationOrderStatusQuery('order_recovery', store, operator, readOrder))).resolves.toEqual({
      orderStatus: 'Completed',
      paymentStatus: 'Partially captured',
    });
    expect(readOrder).toHaveBeenCalledTimes(1);
    expect(readOrder).toHaveBeenCalledWith('order_recovery');
    await expect(recovery.isPending()).resolves.toBe(true);
  } finally {
    client.clear();
  }
});

test.each([
  {},
  { order: { id: 'different_order', status: 'completed', payment_status: 'captured' } },
  { order: { id: 'order_recovery', status: 'unknown', payment_status: 'unknown' } },
])('withholds an unverified order status for %p', async (response) => {
  const client = new QueryClient();
  const readOrder = jest.fn().mockResolvedValue(response);

  try {
    await expect(client.fetchQuery(reconciliationOrderStatusQuery('order_recovery', store, operator, readOrder))).resolves.toBeNull();
  } finally {
    client.clear();
  }
});

test.each([undefined, 'unrecognized'])('does not infer payment status from a completed order when payment is %p', async (payment_status) => {
  const client = new QueryClient();
  const readOrder = jest.fn().mockResolvedValue({ order: { id: 'order_recovery', status: 'completed', payment_status } });

  try {
    await expect(client.fetchQuery(reconciliationOrderStatusQuery('order_recovery', store, operator, readOrder))).resolves.toEqual({
      orderStatus: 'Completed',
      paymentStatus: undefined,
    });
  } finally {
    client.clear();
  }
});

test('shows the known payment status independently of an absent order status', async () => {
  const client = new QueryClient();
  const readOrder = jest.fn().mockResolvedValue({ order: { id: 'order_recovery', payment_status: 'awaiting' } });

  try {
    await expect(client.fetchQuery(reconciliationOrderStatusQuery('order_recovery', store, operator, readOrder))).resolves.toEqual({
      orderStatus: undefined,
      paymentStatus: 'Awaiting payment',
    });
  } finally {
    client.clear();
  }
});

test('does not fetch an order when only the draft reference is known', async () => {
  const client = new QueryClient();
  const readOrder = jest.fn();
  const options = reconciliationOrderStatusQuery(undefined, store, operator, readOrder);

  try {
    expect(options.enabled).toBe(false);
    await expect(client.fetchQuery(options)).resolves.toBeNull();
    expect(readOrder).not.toHaveBeenCalled();
  } finally {
    client.clear();
  }
});

test('isolates reconciliation reads for the same order ID by store and signed-in operator', async () => {
  const client = new QueryClient();
  const orderId = 'order_shared_id';
  const readFirst = jest.fn().mockResolvedValue({ order: { id: orderId, payment_status: 'captured' } });
  const readSecond = jest.fn().mockRejectedValue(new Error('Access denied'));
  const first = reconciliationOrderStatusQuery(orderId, store, operator, readFirst);
  const otherOperator = reconciliationOrderStatusQuery(orderId, store, 'operator-two', readSecond);
  const otherStore = reconciliationOrderStatusQuery(orderId, 'https://other-store.example', operator, readSecond);

  try {
    await expect(client.fetchQuery(first)).resolves.toMatchObject({ paymentStatus: 'Captured' });
    await expect(client.fetchQuery(otherOperator)).rejects.toThrow('Access denied');
    await expect(client.fetchQuery(otherStore)).rejects.toThrow('Access denied');
    expect(client.getQueryData(otherOperator.queryKey)).toBeUndefined();
    expect(client.getQueryData(otherStore.queryKey)).toBeUndefined();
  } finally {
    client.clear();
  }
});

test('persists ordinary query data without storing reconciliation results on disk', () => {
  const client = new QueryClient();
  const orderId = 'order_shared_id';
  const recovery = reconciliationOrderStatusQuery(orderId, store, operator, jest.fn());
  const legacyRecoveryKey = ['orders', 'pos-reconciliation', orderId];
  const settingsKey = ['settings'];
  client.setQueryData(recovery.queryKey, { orderStatus: undefined, paymentStatus: 'Captured' });
  client.setQueryData(legacyRecoveryKey, { paymentStatus: 'Captured' });
  client.setQueryData(settingsKey, { colorScheme: 'dark' });

  try {
    const snapshot = dehydrate(client, { shouldDehydrateQuery: shouldDehydrateCheckoutQuery });
    expect(snapshot.queries.map(query => query.queryKey)).toEqual([settingsKey]);
  } finally {
    client.clear();
  }
});
