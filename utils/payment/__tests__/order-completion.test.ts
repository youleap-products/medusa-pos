import { FetchError } from '@medusajs/js-sdk';
import { validateTenderCurrency, validateTenderTotal } from '../tender-total';
import {
  applyDraftTender,
  applyTenderChange,
  cancelDraftCheckout,
  chargeDraftCard,
  createCheckoutSubmitter,
  createOrderCompletion,
  editDraftCheckout,
  getOrderCompletionPresentation,
  OrderReconciliationRequired,
  requireCompletedOrder,
  requirePaidOrder,
  requireDraftOrderForCompletion,
  voidDraftCard,
} from '../order-completion';

const prepare = async () => {};
const convert = async () => ({ id: 'confirmed-order-id', total: 10 });

function createPendingMarker() {
  let pending = false;
  return {
    isPending: jest.fn(async () => pending),
    markPending: jest.fn(async () => { pending = true; }),
    recordOrderId: jest.fn(async (_orderId: string) => {}),
    recordTenderPosting: jest.fn(async (_orderId: string) => {}),
    clear: jest.fn(async () => { pending = false; }),
  };
}

test('arm the recovery marker before sending a card request, so a reopened checkout cannot charge again', async () => {
  const marker = createPendingMarker();
  const record = jest.fn();
  const secondCharge = jest.fn();
  let reopenedError: unknown;

  await expect(chargeDraftCard(marker, async () => {
    await applyDraftTender('reopened-after-charge', marker, secondCharge).catch((error) => { reopenedError = error; });
    throw new Error('Terminal disconnected');
  }, record)).rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(reopenedError).toBeInstanceOf(OrderReconciliationRequired);
  expect(secondCharge).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(await marker.isPending()).toBe(true);
});

test('no terminal request is sent if the recovery marker cannot be written', async () => {
  const marker = createPendingMarker();
  const charge = jest.fn();
  marker.markPending.mockRejectedValueOnce(new Error('Storage unavailable'));

  await expect(chargeDraftCard(marker, charge, jest.fn())).rejects.toThrow('Storage unavailable');
  expect(charge).not.toHaveBeenCalled();
});

test.each([{ success: true }, { success: true, uid: '  ' }, { success: false, errorCategory: 'comm' }] as const)(
  'keep recovery pending for an ambiguous terminal response %p', async (response) => {
    const marker = createPendingMarker();
    const record = jest.fn();

    await expect(chargeDraftCard(marker, async () => response, record)).rejects
      .toBeInstanceOf(OrderReconciliationRequired);

    expect(record).not.toHaveBeenCalled();
    expect(await marker.isPending()).toBe(true);
  },
);

test.each([null, { success: false, errorCategory: 'card' }] as const)(
  'leave checkout available when no charge was attempted or the card was declined %p', async (response) => {
    const marker = createPendingMarker();
    const record = jest.fn();

    await expect(chargeDraftCard(marker, async () => response, record)).resolves.toBe(response);

    expect(record).not.toHaveBeenCalled();
    expect(await marker.isPending()).toBe(false);
  },
);

test('accept a confirmed card tender before releasing its recovery marker', async () => {
  const marker = createPendingMarker();
  const approved = { success: true, uid: 'terminal-reference' };
  const record = jest.fn();

  await expect(chargeDraftCard(marker, async () => approved, record)).resolves.toEqual(approved);

  expect(record).toHaveBeenCalledWith(approved);
  expect(record.mock.invocationCallOrder[0]).toBeLessThan(marker.clear.mock.invocationCallOrder[0]);
  expect(await marker.isPending()).toBe(false);
});

test('a terminal approval after checkout closes remains available for reconciliation', async () => {
  const marker = createPendingMarker();

  await expect(chargeDraftCard(marker, async () => ({ success: true, uid: 'terminal-reference' }), () => {
    throw new Error('The checkout is no longer active');
  })).rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(await marker.isPending()).toBe(true);
});

test('keep the cashier in reconciliation if the storage adapter does not erase the marker', async () => {
  const marker = createPendingMarker();
  marker.clear.mockResolvedValueOnce(undefined);

  await expect(chargeDraftCard(marker, async () => ({ success: false, errorCategory: 'card' }), jest.fn()))
    .rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(await marker.isPending()).toBe(true);
});

test('a new checkout visit cannot charge while a void is unconfirmed', async () => {
  const marker = createPendingMarker();
  const retryPayment = jest.fn();
  const remove = jest.fn();

  await expect(voidDraftCard(marker, async () => {
    expect(await marker.isPending()).toBe(true);
    await expect(applyDraftTender('reopened-after-void', marker, retryPayment))
      .rejects.toBeInstanceOf(OrderReconciliationRequired);
    throw new Error('Void not confirmed');
  }, remove)).rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(retryPayment).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(await marker.isPending()).toBe(true);
});

test('a void does not reach the terminal without a durable recovery marker', async () => {
  const marker = createPendingMarker();
  const voidCard = jest.fn();
  marker.markPending.mockRejectedValueOnce(new Error('Storage unavailable'));

  await expect(voidDraftCard(marker, voidCard, jest.fn())).rejects.toThrow('Storage unavailable');
  expect(voidCard).not.toHaveBeenCalled();
});

test('remove the original tender before clearing the confirmed void marker', async () => {
  const marker = createPendingMarker();
  const remove = jest.fn();
  const voidCard = jest.fn(async () => {});

  await voidDraftCard(marker, voidCard, remove);

  expect(voidCard.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  expect(remove.mock.invocationCallOrder[0]).toBeLessThan(marker.clear.mock.invocationCallOrder[0]);
  expect(await marker.isPending()).toBe(false);
});

test('a confirmed void after the cashier leaves still requires reconciliation', async () => {
  const marker = createPendingMarker();

  await expect(voidDraftCard(marker, async () => {}, () => {
    throw new Error('Checkout was closed during the request');
  })).rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(await marker.isPending()).toBe(true);
});

test('accepts the intended active draft and keeps the fields used for payment validation', () => {
  const draft = { id: 'current-draft', status: 'draft', total: 10, currency_code: 'ils' };
  expect(requireDraftOrderForCompletion(draft.id, { draft_order: draft })).toBe(draft);
});

test.each([
  ['another active draft with the same total', { draft_order: { id: 'other-draft', status: 'draft', total: 10 } }],
  ['another converted draft', { draft_order: { id: 'other-draft', status: 'completed' } }],
  ['a draft without an ID', { draft_order: { status: 'draft' } }],
  ['a draft without a status', { draft_order: { id: 'current-draft' } }],
  ['a missing draft', {}],
] as const)('stops conversion and records no order ID when the server returns %s', async (_name, response) => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('current-draft', marker);
  const convertDraft = jest.fn(convert);
  const finish = jest.fn();

  await expect(run(async () => {
    requireDraftOrderForCompletion<{ id?: string; status?: string }>('current-draft', response);
  }, convertDraft, finish)).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: undefined });
  expect(convertDraft).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  expect(marker.recordOrderId).not.toHaveBeenCalled();
  expect(await marker.isPending()).toBe(true);
});

test('keeps the intended order ID for reconciliation when the same draft is already converted', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('current-draft', marker);
  const convertDraft = jest.fn(convert);

  await expect(run(async () => {
    requireDraftOrderForCompletion('current-draft', { draft_order: { id: 'current-draft', status: 'completed' } });
  }, convertDraft, jest.fn())).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'current-draft' });
  expect(convertDraft).not.toHaveBeenCalled();
  expect(marker.recordOrderId).toHaveBeenCalledWith('current-draft');
});

test('a second tap keeps the first checkout submission and its confirmation', async () => {
  const submitter = createCheckoutSubmitter();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const complete = jest.fn(() => pending);

  const first = submitter.submit(complete, []);
  expect(submitter.blocksTenderChanges()).toBe(true);
  await expect(submitter.submit(complete, [])).resolves.toBe(false);
  expect(complete).toHaveBeenCalledTimes(1);
  finish();
  await expect(first).resolves.toBe(true);
  await expect(submitter.submit(complete, [])).resolves.toBe(false);
  expect(submitter.blocksTenderChanges()).toBe(true);
  expect(complete).toHaveBeenCalledTimes(1);
});

test('a failed checkout submission leaves the completion guard available for a later attempt', async () => {
  const submitter = createCheckoutSubmitter();
  const complete = jest.fn().mockRejectedValueOnce(new Error('Refresh required')).mockResolvedValueOnce(undefined);

  await expect(submitter.submit(complete, [])).resolves.toBe(false);
  expect(submitter.blocksTenderChanges()).toBe(false);
  await expect(submitter.submit(complete, [])).resolves.toBe(true);
  expect(submitter.blocksTenderChanges()).toBe(true);
});

test.each([true, false])('blocks edits when recovery is pending (%p) or cannot be read', async (hasMarker) => {
  const marker = createPendingMarker();
  if (hasMarker) await marker.markPending();
  else marker.isPending.mockRejectedValueOnce(new Error('Recovery storage unavailable'));
  const edit = jest.fn();

  await expect(editDraftCheckout('guarded-edit', marker, edit)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(edit).not.toHaveBeenCalled();
});

test('does not edit a draft while checkout finalization is running', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('locked-edit', marker);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const completion = run(() => pending, convert, jest.fn());
  const edit = jest.fn();

  try {
    await expect(editDraftCheckout('locked-edit', marker, edit)).rejects.toThrow('already in progress');
    expect(edit).not.toHaveBeenCalled();
    await expect(editDraftCheckout('other-draft', createPendingMarker(), async () => 'updated')).resolves.toBe('updated');
  } finally {
    release();
    await completion;
  }
});

test.each([true, false])('keeps hardware idle when payment recovery is pending (%p) or unknown', async (hasMarker) => {
  const marker = createPendingMarker();
  if (hasMarker) await marker.markPending();
  else marker.isPending.mockRejectedValueOnce(new Error('Recovery storage unavailable'));
  const apply = jest.fn();

  await expect(applyDraftTender('guarded-tender', marker, apply)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(apply).not.toHaveBeenCalled();
});

test('does not start the terminal or drawer while the same draft is being edited', async () => {
  const marker = createPendingMarker();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const edit = editDraftCheckout('edited-for-tender', marker, () => pending);
  const apply = jest.fn();

  try {
    await expect(applyDraftTender('edited-for-tender', marker, apply)).rejects.toThrow('Wait for cart updates');
    expect(apply).not.toHaveBeenCalled();
  } finally {
    release();
    await edit;
  }

  await applyDraftTender('edited-for-tender', marker, apply);
  expect(apply).toHaveBeenCalledTimes(1);
});

test('holds other actions for the same draft during tender hardware activity', async () => {
  const marker = createPendingMarker();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const tender = applyDraftTender('active-tender', marker, () => pending);
  const blockedAction = jest.fn();
  const complete = createOrderCompletion('active-tender', marker);

  try {
    await expect(editDraftCheckout('active-tender', marker, blockedAction)).rejects.toThrow('already in progress');
    await expect(cancelDraftCheckout('active-tender', marker, blockedAction, jest.fn())).rejects.toThrow('already in progress');
    await expect(complete(prepare, blockedAction, jest.fn())).rejects.toThrow('already in progress');
    await expect(applyDraftTender('active-tender', marker, blockedAction)).rejects.toThrow('already in progress');
    expect(blockedAction).not.toHaveBeenCalled();
    await expect(editDraftCheckout('unrelated-draft', createPendingMarker(), async () => 'updated')).resolves.toBe('updated');
  } finally {
    release();
    await tender;
  }
});

test('waits for all edits on a draft before allowing cancellation or finalization', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('editing-draft', marker);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const edit = editDraftCheckout('editing-draft', marker, () => pending);
  const completeDraft = jest.fn();
  const deleteDraft = jest.fn();

  try {
    await expect(editDraftCheckout('editing-draft', marker, async () => 'second edit')).resolves.toBe('second edit');
    await expect(cancelDraftCheckout('editing-draft', marker, deleteDraft, jest.fn())).rejects.toThrow('cart updates');
    await expect(run(prepare, completeDraft, jest.fn())).rejects.toThrow('cart updates');
    expect(deleteDraft).not.toHaveBeenCalled();
    expect(completeDraft).not.toHaveBeenCalled();
  } finally {
    release();
    await edit;
  }

  await expect(run(prepare, convert, jest.fn())).resolves.toBeUndefined();
});

test('a failed edit releases the guard for a subsequent checkout', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('failed-edit', marker);

  await expect(editDraftCheckout('failed-edit', marker, () => Promise.reject(new Error('Edit unavailable'))))
    .rejects.toThrow('Edit unavailable');

  await expect(run(prepare, convert, jest.fn())).resolves.toBeUndefined();
});

test('preserves the active cart until Medusa confirms cancellation', async () => {
  const clear = jest.fn();
  const deleteDraft = jest.fn(async () => {
    expect(clear).not.toHaveBeenCalled();
  });

  await cancelDraftCheckout('draft-to-cancel', createPendingMarker(), deleteDraft, clear);

  expect(deleteDraft).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledTimes(1);
});

test('keeps the draft accessible for reconciliation if cancellation returns 404', async () => {
  const marker = createPendingMarker();
  const deleteDraft = jest.fn().mockRejectedValue(new FetchError('Draft order missing', 'Not Found', 404));
  const clear = jest.fn();

  await expect(cancelDraftCheckout('possibly-converted-draft', marker, deleteDraft, clear))
    .rejects.toBeInstanceOf(OrderReconciliationRequired);

  expect(clear).not.toHaveBeenCalled();
  await expect(marker.isPending()).resolves.toBe(true);
});

test('keeps the draft available if cancellation fails temporarily', async () => {
  const marker = createPendingMarker();
  const failure = new FetchError('Try again later', 'Service Unavailable', 503);
  const deleteDraft = jest.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
  const clear = jest.fn();

  await expect(cancelDraftCheckout('retry-cancel-draft', marker, deleteDraft, clear)).rejects.toBe(failure);
  expect(clear).not.toHaveBeenCalled();
  await cancelDraftCheckout('retry-cancel-draft', marker, deleteDraft, clear);
  expect(clear).toHaveBeenCalledTimes(1);
});

test.each([true, false])('keeps cancellation blocked with pending status %p or a storage error', async (hasMarker) => {
  const marker = createPendingMarker();
  if (hasMarker) await marker.markPending();
  else marker.isPending.mockRejectedValueOnce(new Error('Recovery storage unavailable'));
  const deleteDraft = jest.fn();
  const clear = jest.fn();

  await expect(cancelDraftCheckout('guarded-draft', marker, deleteDraft, clear))
    .rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(deleteDraft).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

test('does not cancel a draft that is being completed on this device', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('completing-draft', marker);
  let release!: () => void;
  const preparing = new Promise<void>(resolve => { release = resolve; });
  const completion = run(() => preparing, convert, jest.fn());
  const deleteDraft = jest.fn();

  try {
    await expect(cancelDraftCheckout('completing-draft', marker, deleteDraft, jest.fn()))
      .rejects.toThrow('already in progress');
    expect(deleteDraft).not.toHaveBeenCalled();
  } finally {
    release();
    await completion;
  }
});

test('passes the confirmed order to payment recording and refuses a second completion', async () => {
  const run = createOrderCompletion('draft-one', createPendingMarker());
  const finish = jest.fn().mockResolvedValue(undefined);

  await run(prepare, convert, finish);
  await expect(run(prepare, convert, finish)).rejects.toThrow('already completed');
  expect(finish).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledWith({ id: 'confirmed-order-id', total: 10 }, expect.any(Function));
});

test('prevents a concurrent completion while preparation is pending', async () => {
  const run = createOrderCompletion('draft-one', createPendingMarker());
  const finish = jest.fn().mockResolvedValue(undefined);
  let release!: () => void;
  const preparation = new Promise<void>((resolve) => { release = resolve; });
  const first = run(() => preparation, convert, finish);

  await expect(run(prepare, convert, finish)).rejects.toThrow('already in progress');
  release();
  await first;
  expect(finish).toHaveBeenCalledTimes(1);
});

test('a remounted checkout for the same draft cannot race before the marker is saved', async () => {
  const marker = createPendingMarker();
  const firstCheckout = createOrderCompletion('shared-draft', marker);
  const reopenedCheckout = createOrderCompletion('shared-draft', marker);
  let release!: () => void;
  const preparing = new Promise<void>((resolve) => { release = resolve; });
  const first = firstCheckout(() => preparing, convert, jest.fn());

  const prepareAgain = jest.fn();
  const convertAgain = jest.fn();
  try {
    await expect(reopenedCheckout(prepareAgain, convertAgain, jest.fn())).rejects.toThrow('already in progress');
    expect(marker.markPending).not.toHaveBeenCalled();
    expect(prepareAgain).not.toHaveBeenCalled();
    expect(convertAgain).not.toHaveBeenCalled();
  } finally {
    release();
    await first;
  }
});

test('a pending checkout does not lock a different draft', async () => {
  const firstCheckout = createOrderCompletion('independent-one', createPendingMarker());
  const secondCheckout = createOrderCompletion('independent-two', createPendingMarker());
  let release!: () => void;
  const preparing = new Promise<void>((resolve) => { release = resolve; });
  const first = firstCheckout(() => preparing, convert, jest.fn());

  try {
    const finishSecond = jest.fn();
    await secondCheckout(prepare, convert, finishSecond);
    expect(finishSecond).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await first;
  }
});

test('another instance can try again after a preparation error', async () => {
  const marker = createPendingMarker();
  const firstCheckout = createOrderCompletion('retry-draft', marker);
  const reopenedCheckout = createOrderCompletion('retry-draft', marker);
  await expect(firstCheckout(async () => { throw new Error('Total changed'); }, convert, jest.fn()))
    .rejects.toThrow('Total changed');

  const finish = jest.fn();
  await reopenedCheckout(prepare, convert, finish);
  expect(finish).toHaveBeenCalledTimes(1);
});

test('allows a new attempt after a failure before conversion', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);
  const failure = new Error('Draft amount changed');
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(run(() => Promise.reject(failure), convert, finish)).rejects.toBe(failure);
  expect(finish).not.toHaveBeenCalled();
  expect(marker.markPending).not.toHaveBeenCalled();
  await run(prepare, convert, finish);
  expect(finish).toHaveBeenCalledTimes(1);
});

test('keeps a draft in reconciliation after preparation observes a converted order', async () => {
  const marker = createPendingMarker();
  const start = createOrderCompletion('draft-one', marker);
  const reconcile = new OrderReconciliationRequired('confirmed-order-id');
  const convertDraft = jest.fn();
  const finish = jest.fn();

  await expect(start(() => Promise.reject(reconcile), convertDraft, finish)).rejects.toBe(reconcile);
  expect(marker.markPending).toHaveBeenCalledTimes(1);
  expect(marker.recordOrderId).toHaveBeenCalledWith('confirmed-order-id');

  const reopenedCheckout = createOrderCompletion('draft-one', marker);
  const prepareAgain = jest.fn();
  await expect(reopenedCheckout(prepareAgain, convertDraft, finish)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(prepareAgain).not.toHaveBeenCalled();
  expect(convertDraft).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

test('maintains the review lock when the converted order reference cannot be saved during preparation', async () => {
  const marker = createPendingMarker();
  marker.recordOrderId.mockRejectedValueOnce(new Error('storage unavailable'));
  const start = createOrderCompletion('draft-one', marker);
  const reconcile = new OrderReconciliationRequired('confirmed-order-id');

  await expect(start(() => Promise.reject(reconcile), convert, jest.fn())).rejects.toBe(reconcile);
  await expect(start(prepare, convert, jest.fn())).rejects.toBe(reconcile);
  await expect(marker.isPending()).resolves.toBe(true);
});

test('a missing draft during preparation leaves the reopened checkout in reconciliation', async () => {
  const marker = createPendingMarker();
  const completeOrder = createOrderCompletion('missing-draft', marker);
  const missingDraft = jest.fn().mockRejectedValue(new FetchError('Draft order missing', 'Not Found', 404));
  const convertDraft = jest.fn();
  const finish = jest.fn();

  await expect(completeOrder(missingDraft, convertDraft, finish)).rejects.toMatchObject({
    name: 'OrderReconciliationRequired',
    orderId: undefined,
  });
  await expect(marker.isPending()).resolves.toBe(true);
  expect(marker.recordOrderId).not.toHaveBeenCalled();

  const reopenedCheckout = createOrderCompletion('missing-draft', marker);
  const prepareAgain = jest.fn();
  await expect(reopenedCheckout(prepareAgain, convertDraft, finish)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(prepareAgain).not.toHaveBeenCalled();
  expect(convertDraft).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

test('a temporary server failure during preparation can still be retried', async () => {
  const marker = createPendingMarker();
  const completeOrder = createOrderCompletion('temporarily-unavailable-draft', marker);
  const failure = new FetchError('Try again later', 'Service Unavailable', 503);
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(completeOrder(() => Promise.reject(failure), convert, finish)).rejects.toBe(failure);
  expect(marker.markPending).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  await expect(completeOrder(prepare, convert, finish)).resolves.toBeUndefined();
  expect(finish).toHaveBeenCalledTimes(1);
});

test.each([undefined, '   '])('never posts payment without a confirmed order ID (%p)', async (orderId) => {
  const run = createOrderCompletion('draft-one', createPendingMarker());
  const finish = jest.fn().mockResolvedValue(undefined);
  const missingId = jest.fn().mockResolvedValue(orderId === undefined ? undefined : { id: orderId });

  await expect(run(prepare, missingId, finish)).rejects.toThrow('Do not charge again');
  await expect(run(prepare, missingId, finish)).rejects.toThrow('Reconcile this order');
  expect(finish).not.toHaveBeenCalled();
  expect(missingId).toHaveBeenCalledTimes(1);
});

test('a lost conversion response blocks another conversion', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);
  const timeout = jest.fn().mockRejectedValue(new Error('timeout'));
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(run(prepare, timeout, finish)).rejects.toThrow('Reconcile this order');
  await expect(run(prepare, timeout, finish)).rejects.toThrow('Reconcile this order');
  expect(timeout).toHaveBeenCalledTimes(1);
  expect(finish).not.toHaveBeenCalled();
  expect(marker.recordOrderId).not.toHaveBeenCalled();
});

test.each([404, 500])('posting error %s leaves checkout for reconciliation', async (status) => {
  const run = createOrderCompletion('draft-one', createPendingMarker());
  const finish = jest.fn().mockRejectedValue({ status });

  await expect(run(prepare, convert, finish)).rejects.toThrow('Do not charge again');
  await expect(run(prepare, convert, finish)).rejects.toThrow('Reconcile this order');
  expect(finish).toHaveBeenCalledTimes(1);
});

const splitTenders = [
  { method: 'cash' as const, amount: 450, currencyCode: 'ils' },
  { method: 'card' as const, amount: 550, caspit_uid: 'card-reference', currencyCode: 'ils' },
];

test.each([undefined, 10.01])('keeps the order for reconciliation if the converted total is %p', async (total) => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-with-unverified-total', marker);
  const postTenders = jest.fn();

  await expect(run(prepare, async () => ({ id: 'converted-order', total }), async (order, acknowledge) => {
    validateTenderTotal(splitTenders, order.total);
    await postTenders(order.id);
    await acknowledge();
  })).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'converted-order', tendersPosted: false });

  expect(marker.recordOrderId).toHaveBeenCalledWith('converted-order');
  expect(marker.recordTenderPosting).not.toHaveBeenCalled();
  expect(postTenders).not.toHaveBeenCalled();
  await expect(marker.isPending()).resolves.toBe(true);
});

test('records split tenders when they match the converted order total', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('matched-total-draft', marker);
  const postTenders = jest.fn();

  await run(prepare, async () => ({ ...await convert(), currencyCode: 'ils' }), async (order, acknowledge) => {
    validateTenderCurrency(splitTenders, order.currencyCode);
    validateTenderTotal(splitTenders, order.total);
    await postTenders(order.id);
    await acknowledge();
  });

  expect(postTenders).toHaveBeenCalledWith('confirmed-order-id');
  expect(marker.recordTenderPosting).toHaveBeenCalledWith('confirmed-order-id');
  expect(marker.clear).toHaveBeenCalledTimes(1);
});

test.each(['usd', undefined])('does not post tenders when the converted currency is %p, even when totals match', async (currencyCode) => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-with-unverified-currency', marker);
  const postTenders = jest.fn();

  await expect(run(prepare, async () => ({ id: 'converted-order', total: 10, currencyCode }), async (order, acknowledge) => {
    validateTenderTotal(splitTenders, order.total);
    validateTenderCurrency(splitTenders, order.currencyCode);
    await postTenders(order.id);
    await acknowledge();
  })).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'converted-order', tendersPosted: false });

  expect(marker.recordOrderId).toHaveBeenCalledWith('converted-order');
  expect(postTenders).not.toHaveBeenCalled();
  await expect(marker.isPending()).resolves.toBe(true);
});

test.each([
  undefined,
  {},
  { order: { id: 'confirmed-order-id' } },
  { order: { id: 'confirmed-order-id', status: 'pending' } },
  { order: { id: 'different-order-id', status: 'completed' } },
])('leaves posted tenders for reconciliation when completion returns %p', async (response) => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);

  await expect(run(prepare, convert, async ({ id: orderId }, acknowledge) => {
    await acknowledge();
    requireCompletedOrder(orderId, response);
  })).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'confirmed-order-id', tendersPosted: true });

  expect(marker.recordTenderPosting).toHaveBeenCalledWith('confirmed-order-id');
  expect(marker.clear).not.toHaveBeenCalled();
  await expect(marker.isPending()).resolves.toBe(true);
});

test('clears the recovery marker after the server confirms the same completed order', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);

  await expect(run(prepare, convert, async ({ id: orderId }, acknowledge) => {
    await acknowledge();
    requireCompletedOrder(orderId, { order: { id: orderId, status: 'completed' } });
  })).resolves.toBeUndefined();

  expect(marker.clear).toHaveBeenCalledTimes(1);
});

test('keeps checkout locked when a successful response is followed by draft status', () => {
  expect(getOrderCompletionPresentation(false, 'success', null)).toBe('confirmed');
  expect(getOrderCompletionPresentation(true, 'success', null)).toBe('reconcile');
});

test('waits for settlement while a converted order is still being finalized', () => {
  expect(getOrderCompletionPresentation(false, 'pending', null)).toBe('checking');
});

test('keeps checkout controls hidden until recovery storage is checked', () => {
  expect(getOrderCompletionPresentation(true, 'idle', null, 'checking')).toBe('checking');
  expect(getOrderCompletionPresentation(true, 'idle', null, 'blocked')).toBe('reconcile');
  expect(getOrderCompletionPresentation(undefined, 'idle', null, 'blocked')).toBe('reconcile');
  expect(getOrderCompletionPresentation(undefined, 'idle', null, 'clear')).toBe('checkout');
});

test('a stale recovery marker does not replace a confirmed order', () => {
  expect(getOrderCompletionPresentation(false, 'success', null, 'blocked')).toBe('confirmed');
});

test('reopening a converted order does not assert that checkout succeeded', () => {
  expect(getOrderCompletionPresentation(false, 'idle', null)).toBe('reconcile');
});

test.each([true, false])('an unconfirmed write requires reconciliation even with draft status %p', (isDraft) => {
  expect(getOrderCompletionPresentation(isDraft, 'error', new OrderReconciliationRequired())).toBe('reconcile');
});

test('a pre-conversion failure leaves the draft editable', () => {
  expect(getOrderCompletionPresentation(true, 'error', new Error('Draft amount changed'))).toBe('checkout');
});


test('blocks a restarted checkout when a conversion response was lost', async () => {
  const marker = createPendingMarker();
  const start = createOrderCompletion('draft-one', marker);
  const lostResponse = jest.fn().mockRejectedValue(new Error('network disconnected'));
  await expect(start(prepare, lostResponse, jest.fn())).rejects.toBeInstanceOf(OrderReconciliationRequired);

  const reopen = createOrderCompletion('draft-one', marker);
  const prepareAgain = jest.fn();
  await expect(reopen(prepareAgain, convert, jest.fn())).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(prepareAgain).not.toHaveBeenCalled();
  expect(marker.clear).not.toHaveBeenCalled();
});

test('keeps the marker after a converted order fails to post tenders', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);
  await expect(run(prepare, convert, jest.fn().mockRejectedValue({ status: 404 })))
    .rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'confirmed-order-id', tendersPosted: false });
  expect(marker.recordOrderId).toHaveBeenCalledWith('confirmed-order-id');
  expect(marker.recordTenderPosting).not.toHaveBeenCalled();
  expect(await marker.isPending()).toBe(true);
});

test('retains acknowledged tender posting when order completion fails', async () => {
  const marker = createPendingMarker();
  const run = createOrderCompletion('draft-one', marker);
  const finish = jest.fn(async (_order: { id: string }, acknowledge: () => Promise<void>) => {
    await acknowledge();
    throw new Error('completion response lost');
  });
  const recovery = { orderId: 'confirmed-order-id', tendersPosted: true };

  await expect(run(prepare, convert, finish)).rejects.toMatchObject(recovery);
  await expect(run(prepare, convert, finish)).rejects.toMatchObject(recovery);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(marker.recordTenderPosting).toHaveBeenCalledWith('confirmed-order-id');
  expect(marker.clear).not.toHaveBeenCalled();
});

test('an unavailable tender acknowledgement marker does not stop authoritative completion', async () => {
  const marker = createPendingMarker();
  marker.recordTenderPosting.mockRejectedValue(new Error('storage unavailable'));
  const finalize = jest.fn();

  await createOrderCompletion('draft-one', marker)(prepare, convert, async (_id, acknowledge) => {
    await acknowledge();
    finalize();
  });

  expect(finalize).toHaveBeenCalledTimes(1);
  expect(marker.clear).toHaveBeenCalledTimes(1);
});

test('does not post tenders if the converted order reference cannot be saved', async () => {
  const marker = createPendingMarker();
  marker.recordOrderId.mockRejectedValue(new Error('storage unavailable'));
  const finish = jest.fn();

  await expect(createOrderCompletion('draft-one', marker)(prepare, convert, finish))
    .rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: 'confirmed-order-id' });
  expect(finish).not.toHaveBeenCalled();
  expect(await marker.isPending()).toBe(true);
});

test('does not convert or post when the marker cannot be saved', async () => {
  const marker = createPendingMarker();
  marker.markPending.mockRejectedValue(new Error('storage unavailable'));
  const convertDraft = jest.fn();
  const finish = jest.fn();

  await expect(createOrderCompletion('draft-one', marker)(prepare, convertDraft, finish))
    .rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(convertDraft).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

test('does not proceed when the pending marker cannot be read', async () => {
  const marker = createPendingMarker();
  marker.isPending.mockRejectedValue(new Error('storage unavailable'));
  const start = jest.fn();
  await expect(createOrderCompletion('draft-one', marker)(start, convert, jest.fn()))
    .rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(start).not.toHaveBeenCalled();
});

test('clears the persisted marker only after the server confirms completion', async () => {
  const marker = createPendingMarker();
  const finish = jest.fn(async () => {
    expect(await marker.isPending()).toBe(true);
    expect(marker.recordOrderId).toHaveBeenCalledWith('confirmed-order-id');
  });

  await createOrderCompletion('draft-one', marker)(prepare, convert, finish);
  expect(marker.clear).toHaveBeenCalledTimes(1);
  expect(await marker.isPending()).toBe(false);
});

test('keeps a confirmed sale successful if erasing its marker fails', async () => {
  const marker = createPendingMarker();
  marker.clear.mockRejectedValue(new Error('storage unavailable'));
  const finish = jest.fn().mockResolvedValue(undefined);

  await expect(createOrderCompletion('draft-one', marker)(prepare, convert, finish)).resolves.toBeUndefined();
  expect(finish).toHaveBeenCalledTimes(1);
  expect(await marker.isPending()).toBe(true);
});

test.each(['charge', 'void', 'cash'])('a queued tap after %s cannot reuse the old tender list', async (operation) => {
  const marker = createPendingMarker();
  const before: object[] = [];
  const mutate = jest.fn();
  const queued = jest.fn();
  await applyTenderChange('draft', marker, before, async (commit) => {
    if (operation === 'charge') {
      await chargeDraftCard(marker, async () => ({ success: true, uid: 'approved' }), () => commit(mutate));
    } else if (operation === 'void') {
      await voidDraftCard(marker, async () => {}, () => commit(mutate));
    } else commit(mutate);
  });
  await applyTenderChange('draft', marker, before, queued);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(queued).not.toHaveBeenCalled();
  await applyTenderChange('draft', marker, [...before], queued);
  expect(queued).toHaveBeenCalledTimes(1);
});

test('a confirmed decline leaves the current list available for another tender', async () => {
  const marker = createPendingMarker();
  const before: object[] = [];
  const retry = jest.fn();
  await applyTenderChange('draft', marker, before, async (commit) => {
    await chargeDraftCard(marker, async () => ({ success: false, errorCategory: 'card' }), () => commit(jest.fn()));
  });
  await applyTenderChange('draft', marker, before, retry);
  expect(retry).toHaveBeenCalledTimes(1);
});

test.each(['card', 'cash'])('cannot complete a sale from a queued tap after removing a %s tender', async (method) => {
  const marker = createPendingMarker();
  const submitter = createCheckoutSubmitter();
  const before = [{ method, amount: 100 }];
  const complete = jest.fn().mockResolvedValue(undefined);

  await applyTenderChange('draft', marker, before, async (commit) => {
    if (method === 'card') {
      await voidDraftCard(marker, async () => {}, () => commit(jest.fn()));
    } else {
      commit(jest.fn());
    }
  });

  await expect(submitter.submit(complete, before)).resolves.toBe(false);
  expect(complete).not.toHaveBeenCalled();
  expect(submitter.blocksTenderChanges()).toBe(false);
  await expect(submitter.submit(complete, [{ method, amount: 100 }])).resolves.toBe(true);
  expect(complete).toHaveBeenCalledTimes(1);
});

describe('Medusa payment readback before completion', () => {
  const expected = { id: 'confirmed-order-id', total: 1000, currencyCode: 'ils' };
  const paid = {
    id: expected.id, status: 'pending', total: 1000, currency_code: 'ils', payment_status: 'captured',
    summary: { paid_total: 1000, pending_difference: 0, refunded_total: 0 },
  };
  test('accepts one fully captured sale including a split at the register', () => {
    expect(() => requirePaidOrder(expected, paid)).not.toThrow();
  });
  test('permits a free order without a capture', () => {
    expect(() => requirePaidOrder({ ...expected, total: 0 }, {
      id: expected.id, total: 0, currency_code: 'ils', status: 'pending',
    })).not.toThrow();
  });
  test.each([
    { payment_status: 'partially_captured' }, { payment_status: 'authorized' },
    { payment_status: undefined }, { summary: undefined }, { total: 999 },
    { id: 'other' }, { status: 'canceled' }, { currency_code: 'usd' },
    { summary: { ...paid.summary, paid_total: 400 } }, { summary: { ...paid.summary, refunded_total: 1 } },
    { summary: { ...paid.summary, pending_difference: 1 } },
  ])('preserves the posted marker for inconsistent payment data (%#)', async changes => {
    const marker = createPendingMarker();
    const run = createOrderCompletion('draft-one', marker);
    const complete = jest.fn();
    await expect(run(prepare, convert, async (_, acknowledge) => {
      await acknowledge();
      requirePaidOrder(expected, { ...paid, ...changes });
      complete();
    })).rejects.toMatchObject({ name: 'OrderReconciliationRequired', orderId: expected.id, tendersPosted: true });
    expect(complete).not.toHaveBeenCalled();
    await expect(marker.isPending()).resolves.toBe(true);
  });
});
