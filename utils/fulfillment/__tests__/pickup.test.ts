import { PickupUnconfirmedError, submitPickup } from '../pickup';

function requestFor(orderId: string, writes: string[]) {
  return {
    orderId,
    confirmedLocationId: 'A',
    currentLocationId: 'A',
    readLocation: async () => 'A',
    prepare: async () => async (locationId: string) => {
      writes.push(locationId);
    },
  };
}

test('two concurrent confirmations send one request for the order', async () => {
  const writes: string[] = [];
  const request = requestFor('concurrent', writes);
  const first = submitPickup(request);
  await expect(submitPickup(request)).rejects.toThrow('already in progress');
  await first;
  expect(writes).toEqual(['A']);
});

test('different orders are independent', async () => {
  const writes: string[] = [];
  await Promise.all([submitPickup(requestFor('one', writes)), submitPickup(requestFor('two', writes))]);
  expect(writes).toEqual(['A', 'A']);
});

test('missing or changed location blocks dispatch', async () => {
  const writes: string[] = [];
  const request = requestFor('location', writes);
  await expect(submitPickup({ ...request, confirmedLocationId: undefined })).rejects.toThrow('location');
  await expect(submitPickup({ ...request, currentLocationId: undefined })).rejects.toThrow('location');
  await expect(submitPickup({ ...request, currentLocationId: 'B' })).rejects.toThrow('location');
  await expect(submitPickup({ ...request, readLocation: async () => null })).rejects.toThrow('location');
  expect(writes).toEqual([]);
});

test('a change during the fresh order read is checked before sending', async () => {
  const writes: string[] = [];
  const request = requestFor('stale', writes);
  let saved = 'A';
  await expect(
    submitPickup({
      ...request,
      readLocation: async () => saved,
      prepare: async () => {
        saved = 'B';
        return request.prepare();
      },
    }),
  ).rejects.toThrow('location');
  expect(writes).toEqual([]);
  await submitPickup(request);
  expect(writes).toEqual(['A']);
});

test('a failed order read releases the lock without sending', async () => {
  const writes: string[] = [];
  const request = requestFor('offline', writes);
  await expect(
    submitPickup({
      ...request,
      prepare: async () => {
        throw new Error('offline');
      },
    }),
  ).rejects.toThrow('offline');
  await submitPickup(request);
  expect(writes).toEqual(['A']);
});

test('an uncertain result blocks replay by a new caller in the same runtime', async () => {
  const writes: string[] = [];
  await expect(
    submitPickup({
      ...requestFor('timeout', writes),
      prepare: async () => async (locationId: string) => {
        writes.push(locationId);
        throw new Error('timeout');
      },
    }),
  ).rejects.toThrow(PickupUnconfirmedError);
  await expect(submitPickup(requestFor('timeout', writes))).rejects.toThrow(PickupUnconfirmedError);
  expect(writes).toEqual(['A']);
});
