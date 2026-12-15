import { previewTip } from './tipPreview';

test('optional tip can be edited, repeated or removed without accumulating', () => {
  const sale = 10000;
  expect(previewTip(sale, '')?.totalAgorot).toBe(sale);
  expect(previewTip(sale, '0.01')?.tipAgorot).toBe(1);
  const expected = { saleAgorot: sale, tipAgorot: 1230, totalAgorot: 11230 };
  expect(previewTip(sale, '12.3')).toEqual(expected);
  expect(previewTip(sale, '12.30')).toEqual(expected);
  expect(previewTip(sale, '')?.tipAgorot).toBe(0);
  expect(previewTip(sale, '0')?.totalAgorot).toBe(sale);
});

test('reject malformed, fractional-agora and unsafe amounts', () => {
  for (const input of ['-1', '1.234', '1e2', ' ', '1.', 'NaN', '90071992547409.91']) {
    expect(previewTip(10000, input)).toBeNull();
  }
  expect(previewTip(1.5, '1')).toBeNull();
});
