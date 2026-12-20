import { getCameraControl } from '../scanner-control';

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
