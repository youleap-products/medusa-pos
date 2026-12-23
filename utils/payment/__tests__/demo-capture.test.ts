import { capturePath, checkCapture, type CaptureProof } from '../demo-capture';

const uuid = (n: number) => '00000000-0000-4000-8000-00000000000' + n;
const line = { id: 'line', quantity: 1 };
const scope = {
  sale: 'order_1',
  clerk: 'clerk',
  location: 'test',
  customer: 'customer',
  collection: 'col',
  payment: 'pay',
  pickup: 'option',
  lines: [line, { id: 'other', quantity: 1 }],
  amount: 200000,
};
const captured: CaptureProof = {
  ...scope,
  state: 'captured',
  capture: 'cap',
  shift: uuid(1),
  parts: [
    { ref: uuid(2), method: 'cash', amount: 40000 },
    { ref: uuid(3), method: 'card', amount: 160000 },
  ],
};
const posted: CaptureProof = { ...captured, state: 'posted' };
const completed: CaptureProof = { ...posted, state: 'completed' };
function setup(raw: unknown = captured) {
  let state = raw;
  const io = {
    current: jest.fn(async () => true),
    read: jest.fn(async () => state),
    write: jest.fn(async (_cmd: unknown) => {
      state = posted;
    }),
  };
  return {
    io,
    set: (value: unknown) => {
      state = value;
    },
  };
}
it('accepts only a single order endpoint', () => {
  expect(capturePath('order_1')).toBe('/admin/orders/order_1/pos-demo-capture');
  expect(() => capturePath('order_1/complete')).toThrow();
});
it('reads without a command and matches reversed line order by ID', async () => {
  const { io } = setup({ ...captured, lines: [...scope.lines].reverse() });
  expect(await checkCapture(scope, io)).toEqual(captured);
  expect(io.write).not.toHaveBeenCalled();
});
it.each([
  null,
  undefined,
  {},
  false,
  { ...captured, state: 'declined' },
  { ...captured, state: null },
  { ...captured, currency: 'ils' },
  { ...captured, parts: [] },
  { ...captured, parts: [captured.parts[0], captured.parts[0]] },
  { ...captured, parts: [{ ref: uuid(2), method: 'other', amount: 200000 }] },
  { ...captured, parts: [{ ref: uuid(2), method: 'card', amount: 199999 }] },
  { ...captured, parts: [{ ref: uuid(2), method: 'card', amount: 200000, uid: 'mock-uid-1' }] },
  { ...captured, lines: [line, line] },
  { ...captured, lines: [] },
  { ...captured, lines: [{ ...line, quantity: 2 }] },
  { ...captured, lines: [line, { ...line, id: 'other', quantity: 0.1 }] },
  { ...captured, amount: 199999 },
  { ...captured, shift: 'other' },
])('withholds incomplete proof %p', async (raw) => {
  const { io, set } = setup();
  set(raw);
  await expect(checkCapture(scope, io, captured)).rejects.toThrow();
  expect(io.write).not.toHaveBeenCalled();
});
it.each([
  { sale: 'x' },
  { collection: 'x' },
  { payment: 'x' },
  { capture: 'x' },
  { customer: 'x' },
  { location: 'x' },
  { clerk: 'x' },
  { pickup: 'x' },
  { shift: uuid(9) },
  { parts: [...posted.parts].reverse() },
  { parts: [{ ...captured.parts[0], ref: uuid(4) }, captured.parts[1]] },
])('rejects changed identity before a write and on readback %p', async (patch) => {
  const invalid = { ...posted, ...patch };
  const before = setup(invalid);
  await expect(checkCapture(scope, before.io, captured)).rejects.toThrow();
  expect(before.io.write).not.toHaveBeenCalled();
  const after = setup();
  after.io.write.mockImplementationOnce(async () => after.set(invalid));
  await expect(checkCapture(scope, after.io, captured)).rejects.toThrow();
  expect(after.io.write).toHaveBeenCalledTimes(1);
});
it.each([
  [captured, posted, 'match'],
  [posted, completed, 'finish'],
] as const)('verifies a dropped response %#', async (from, to, action) => {
  const { io, set } = setup(from);
  io.write.mockImplementationOnce(async () => {
    set(to);
    throw Error('offline');
  });
  expect(await checkCapture(scope, io, from)).toEqual(to);
  const expected = { sale: scope.sale, capture: captured.capture, parts: captured.parts, shift: captured.shift };
  expect(io.write).toHaveBeenCalledTimes(1);
  expect(io.write).toHaveBeenCalledWith({ ...scope, ...expected, action, confirm: true });
  expect(io.read).toHaveBeenCalledTimes(2);
});
it('a failed readback is never a reason to send the action again', async () => {
  const { io } = setup();
  io.read.mockResolvedValueOnce(captured).mockRejectedValueOnce(Error('timeout'));
  await expect(checkCapture(scope, io, captured)).rejects.toThrow();
  expect(io.write).toHaveBeenCalledTimes(1);
});
it('the other station matched. The same click cannot also complete', async () => {
  const { io } = setup(posted);
  expect(await checkCapture(scope, io, captured)).toEqual(posted);
  expect(io.write).not.toHaveBeenCalled();
});
it('a late event cannot regress a posted sale', async () => {
  const { io } = setup();
  await expect(checkCapture(scope, io, posted)).rejects.toThrow();
  expect(io.write).not.toHaveBeenCalled();
});
it('missing post condition is blocked', async () => {
  const { io } = setup(posted);
  await expect(checkCapture(scope, io, posted)).rejects.toThrow();
  expect(io.write).toHaveBeenCalledTimes(1);
});
it.each(['closing', 'completed'] as const)('never submits a %s order', async (state) => {
  const { io } = setup({ ...posted, state });
  await expect(checkCapture(scope, io, { ...posted, state })).rejects.toThrow();
  expect(io.write).not.toHaveBeenCalled();
});
it.each([0, 1, 2, 3, 4])('clerk changed at check %d', async (idx) => {
  const { io } = setup();
  for (let i = 0; i < idx; i++) io.current.mockResolvedValueOnce(true);
  io.current.mockResolvedValueOnce(false);
  await expect(checkCapture(scope, io, captured)).rejects.toThrow();
  expect(io.write).toHaveBeenCalledTimes(idx < 3 ? 0 : 1);
});
it('double tap and remount while preflight is pending', async () => {
  const { io } = setup();
  const first = checkCapture(scope, io, captured);
  await expect(checkCapture(scope, io, captured)).rejects.toThrow();
  await expect(first).resolves.toEqual(posted);
  expect(io.write).toHaveBeenCalledTimes(1);
});
