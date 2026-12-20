import { getCameraControl, selectScanVariant, takeScanConfirmation } from '../scanner-control';

const active = { granted: true, focused: true, hasChannel: true, busy: false, armed: true };

it('offers a pause while scanning and a way back after pausing or focusing text', () => {
  expect(getCameraControl(active)).toBe('pause');
  expect(getCameraControl({ ...active, armed: false })).toBe('resume');
});

it('never enables a scan or offers a restart during a lookup or cart update', () => {
  for (const armed of [true, false]) {
    expect(getCameraControl({ ...active, busy: true, armed })).toBeNull();
  }
});

it('does not advertise scan readiness without permission, tab focus or a register channel', () => {
  for (const armed of [true, false]) {
    expect(getCameraControl({ ...active, granted: false, armed })).toBeNull();
    expect(getCameraControl({ ...active, focused: false, armed })).toBeNull();
    expect(getCameraControl({ ...active, hasChannel: false, armed })).toBeNull();
  }
});

it('uses a lookup only once even if the cart request has already settled', () => {
  const result = { input: '0123' };
  const pending = { current: result };
  expect(takeScanConfirmation(pending, result)).toBe(true);
  expect(takeScanConfirmation(pending, result)).toBe(false);
});

it('allows a fresh scan of the same barcode without accepting an old press', () => {
  const first = { input: '0123' };
  const second = { input: '0123' };
  const pending = { current: first };
  expect(takeScanConfirmation(pending, first)).toBe(true);
  pending.current = second;
  expect(takeScanConfirmation(pending, first)).toBe(false);
  expect(takeScanConfirmation(pending, second)).toBe(true);
});

it('ignores presses from a dismissed search', () => {
  const pending = { current: null };
  expect(takeScanConfirmation(pending, { input: '0123' })).toBe(false);
});

it('invalidates a queued confirmation when the cashier changes size', () => {
  const original = { input: '0123', selectedId: 'small' };
  const choice = selectScanVariant(original, original, 'large');
  expect(choice).toEqual({ input: '0123', selectedId: 'large' });
  const pending = { current: choice };
  expect(takeScanConfirmation(pending, original)).toBe(false);
  expect(takeScanConfirmation(pending, choice!)).toBe(true);
  expect(takeScanConfirmation(pending, choice!)).toBe(false);
});

it('ignores a queued size choice after another lookup for the same barcode', () => {
  const original = { input: '0123', selectedId: null };
  const current = { ...original };
  expect(selectScanVariant(current, original, 'small')).toBeNull();
  expect(selectScanVariant(current, current, 'large')).toEqual({ input: '0123', selectedId: 'large' });
});

it('cannot restore a dismissed or already consumed result by choosing a size', () => {
  const result = { input: '0123', selectedId: 'small' };
  expect(selectScanVariant(null, result, 'large')).toBeNull();
});
