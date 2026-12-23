import { createPilotShift } from '../pilotShift';
import { parseOpeningBalance } from '../opening-balance';

function lane(registerId = 'front') {
  let time = 100;
  return createPilotShift({
    now: () => ++time, registerId, branchId: 'store', operatorId: 'clerk',
    approvers: [
      { id: 'manager', role: 'manager', branchId: 'store', canRefundCard: true },
      { id: 'other', role: 'manager', branchId: 'remote', canRefundCard: true },
      { id: 'supervisor', role: 'manager', branchId: 'store' },
      { id: 'clerk', role: 'cashier', branchId: 'store', canRefundCard: true },
    ],
  });
}

const refund = { kind: 'refund' as const, id: 'ret-1', saleId: 's', cash: 200, card: 500 };
const deposit = { kind: 'in' as const, id: 'deposit', amount: 500 };

test('a repeated open and sale are idempotent, X does not close and Z cannot be issued twice', () => {
  const shift = lane();
  expect(() => shift.sale('s', 1, 0)).toThrow();
  shift.open(parseOpeningBalance('100.00', 2)!);
  shift.open(10000);
  expect(() => shift.open(10001)).toThrow();
  shift.sale('s', 40000, 60000);
  shift.sale('s', 40000, 60000);
  expect(() => shift.sale('s', 60000, 40000)).toThrow();
  const x = shift.x();
  expect(x).toMatchObject({
    kind: 'X', cashSales: 40000, cardSales: 60000, expectedCash: 50000,
    netSales: 100000, openedAt: 101, transactionCount: 1,
  });
  expect(shift.isOpen()).toBe(true);
  shift.creditSale('on-account', 1000);
  expect(shift.x()).toMatchObject({ netSales: 101000, expectedCash: 50000, creditSales: 1000 });
  expect(x.netSales).toBe(100000);
  expect(() => shift.close(49999, '  ')).toThrow();
  expect(shift.isOpen()).toBe(true);
  const z = shift.close(49999, 'short');
  expect(z).toMatchObject({ kind: 'Z', variance: -1, reason: 'short', counted: 49999 });
  expect(shift.close(49999, 'short')).toBe(z);
  expect(() => shift.close(50000)).toThrow();
  expect(shift.isOpen()).toBe(false);
  expect(() => shift.open(10000)).toThrow();
  expect(() => shift.sale('again', 1, 0)).toThrow();
  expect(shift.audit().filter(e => e.kind === 'Z')).toHaveLength(1);
  expect(shift.audit().filter(e => e.kind === 'open')).toHaveLength(1);
});

test('cash movements and original-tender refunds reconcile with counted cash', () => {
  const shift = lane();
  shift.open(100);
  shift.sale('s', 400, 600);
  shift.move(deposit, shift.approve('manager', deposit, 'add change'));
  const withdrawal = { kind: 'out' as const, id: 'safe', amount: 300 };
  shift.move(withdrawal, shift.approve('manager', withdrawal, 'safe'));
  shift.refund(refund, shift.approve('manager', refund, 'returned'));
  expect(shift.x()).toMatchObject({
    expectedCash: 500, netSales: 300, cashRefunds: 200, cardRefunds: 500, cashIn: 500, cashOut: 300,
  });
  const excess = { ...refund, id: 'ret-2', cash: 0, card: 101 };
  expect(() => shift.refund(excess, shift.approve('manager', excess, 'returned'))).toThrow();
  expect(shift.close(500)).toMatchObject({ variance: 0, netSales: 300 });
  expect(shift.audit()).toContainEqual(expect.objectContaining({
    operatorId: 'clerk', approverId: 'manager', kind: 'refund', saleId: 's', amount: 700, reason: 'returned',
  }));
});

test('card refunds require the distinct permission at this branch', () => {
  const shift = lane();
  shift.open(100);
  shift.sale('s', 400, 600);
  for (const actor of ['other', 'clerk', 'supervisor', 'missing']) {
    expect(() => shift.approve(actor, refund, 'return')).toThrow();
  }
  expect(() => shift.approve('manager', refund, ' ')).toThrow();
  expect(shift.x().operatorId).toBe('clerk');
});

test('a grant cannot be copied to another register, reassigned or reused', () => {
  const shift = lane();
  const other = lane('back');
  shift.open(0);
  other.open(0);
  const token = shift.approve('manager', deposit, 'change');
  expect(() => other.move(deposit, token)).toThrow();
  expect(() => shift.move(deposit, { ...token })).toThrow();
  expect(() => shift.move({ ...deposit, amount: 499 }, token)).toThrow();
  expect(() => shift.move(deposit, token)).toThrow();
  const next = shift.approve('manager', deposit, 'change');
  shift.move(deposit, next);
  expect(() => shift.move(deposit, next)).toThrow();
  expect(other.x().expectedCash).toBe(0);
  expect(shift.x().expectedCash).toBe(500);
});

test('changing a cash/card split without changing the sum invalidates approval', () => {
  const shift = lane();
  shift.open(0);
  shift.sale('s', 400, 600);
  const token = shift.approve('manager', refund, 'returned');
  expect(() => shift.refund({ ...refund, cash: 300, card: 400 }, token)).toThrow();
  expect(() => shift.refund(refund, token)).toThrow();
  expect(shift.x().netSales).toBe(1000);
});

test('invalid and overflowing amounts never affect the ledger', () => {
  const shift = lane();
  for (const invalid of [NaN, Infinity, -1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => shift.open(invalid)).toThrow();
  }
  shift.open(1);
  expect(() => shift.sale('s', Number.MAX_SAFE_INTEGER, 0)).toThrow();
  expect(() => shift.sale('s', 0, 0)).toThrow();
  const out = { kind: 'out' as const, id: 'out', amount: 2 };
  expect(() => shift.move(out, shift.approve('manager', out, 'withdraw'))).toThrow();
  expect(shift.x()).toMatchObject({ expectedCash: 1, transactionCount: 0, netSales: 0 });
});
