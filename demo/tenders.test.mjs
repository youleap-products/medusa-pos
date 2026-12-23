import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTender, reconcileTender } from './tenders.ts';

for (const cashAgorot of [0, 1, 40000, 99999, 100000]) {
  test('full refund restores original split with cash ' + cashAgorot, () => {
    const cardAgorot = 100000 - cashAgorot;
    const original = { cashAgorot, cardAgorot };
    const input = Object.freeze({ ...original, netAgorot: 999, cardRefundAgorot: 100000 });
    assert.deepEqual(parseTender(input), original);
    assert.deepEqual(reconcileTender(input, 100000, 0),
      { ...original, cashRefundAgorot: 0, cardRefundAgorot: 0, netAgorot: 100000 });
    const expected = { ...original, cashRefundAgorot: cashAgorot, cardRefundAgorot: cardAgorot, netAgorot: 0 };
    assert.deepEqual(reconcileTender(input, 100000, 100000), expected);
    assert.deepEqual(reconcileTender(expected, 100000, 100000), expected);
  });
}

test('reject malformed, inherited, fractional or unbalanced allocations', () => {
  for (const value of [null, undefined, [], {}, Object.create({ cashAgorot: 0, cardAgorot: 100000 })])
    assert.throws(() => parseTender(value), /INVALID_DEMO_TENDER/);
  for (const [cashAgorot, cardAgorot] of [[-1,100001], [1.5,99998.5], [0,0], [1,100000],
    [1,99998], [NaN,100000], [Infinity,0], ['0',100000], [0,'100000'], [false,100000]])
    assert.throws(() => parseTender({ cashAgorot, cardAgorot }), /INVALID_DEMO_TENDER/);
});

test('reject partial, overpaid and unverified Medusa amounts', () => {
  const split = { cashAgorot: 40000, cardAgorot: 60000 };
  for (const value of ['100000', NaN, undefined, null, -1, 1, 100001]) {
    assert.throws(() => reconcileTender(split, value, 0), /UNBALANCED_DEMO_TENDER/);
    assert.throws(() => reconcileTender(split, 100000, value), /UNBALANCED_DEMO_TENDER/);
  }
  assert.throws(() => reconcileTender(split, 0, 0), /UNBALANCED_DEMO_TENDER/);
});
