import { createPilotPayments, type PilotPaymentOutcome } from '../payment/pilotLedger';
import { createPilotShift, type PilotShiftReport } from '../shifts/pilotShift';
import type { PilotBook, PilotReceipt, PilotSale } from './pilotBook';

export type PilotCart = Omit<PilotSale, 'id' | 'credit'> & { cartKey: string };
type Active = { id: string; cartKey: string; credit: boolean };

// One disposable store session. No transport, customer details, or live payment services.
export function createPilotDay(book: PilotBook) {
  let sequence = 0;
  const prefix = 'P' + book.nextSession() + '-';
  const next = () => prefix + String(++sequence).padStart(4, '0');
  const payments = createPilotPayments();
  const registerId = 'demo-01';
  const newShift = () => createPilotShift({
    branchId: 'demo', registerId, operatorId: 'demo-cashier', shiftId: next(),
    approvers: [{ id: 'demo-manager', role: 'manager', branchId: 'demo', canRefundCard: true }],
  });
  let shift = newShift();
  let report: PilotShiftReport | undefined;
  let active: Active | undefined;
  let lastId = '';
  let drawerCount = 0;
  let awaitingDelivery: PilotReceipt | undefined;
  const remainingUnits = new Map<string, number>();
  function idle() {
    if (active) throw Error('יש לסיים את העסקה הפתוחה לפני פעולה במשמרת');
  }
  function start(cart: PilotCart, credit: boolean) {
    if (!shift.isOpen()) throw Error('יש לפתוח משמרת');
    if (awaitingDelivery) throw Error('העסקה ממתינה למסירה');
    if (active && (active.cartKey !== cart.cartKey || active.credit !== credit))
      throw Error('פרטי הסל השתנו במהלך התשלום');
    const order = active ?? { id: next(), cartKey: cart.cartKey, credit };
    book.reserve({ id: order.id, credit, lines: cart.lines, totalAgorot: cart.totalAgorot, customerId: cart.customerId });
    active = order;
    report = undefined;
    return order.id;
  }
  function finishPayment() {
    if (!active || awaitingDelivery) return;
    const { id, credit } = active;
    const state = payments.snapshot(id);
    if (!credit && state.status !== 'paid') return;
    const cash = state.tenders.reduce((sum, t) => sum + (t.method === 'cash' ? t.amountAgorot : 0), 0);
    if (credit) shift.creditSale(id, book.read(id).totalAgorot);
    else shift.sale(id, cash, state.paidAgorot - cash);
    awaitingDelivery = book.issue(id, state.paidAgorot);
    if (cash) drawerCount++;
  }
  function pay(cart: PilotCart, method: 'card' | 'cash', amount: number, outcome: PilotPaymentOutcome) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > cart.totalAgorot)
      throw Error('יש להזין סכום חיובי עד גובה היתרה');
    const orderId = start(cart, false);
    const attemptId = next();
    const claim = payments.begin({ orderId, registerId, attemptId, method, amountAgorot: amount, totalAgorot: cart.totalAgorot });
    if (claim.acquired) payments.resolve(orderId, attemptId, outcome);
    finishPayment();
  }
  function resolve(attemptId: string, result: 'approved' | 'declined') {
    if (!active || payments.snapshot(active.id).blockedBy !== attemptId) throw Error('אסמכתה לא פעילה');
    payments.resolve(active.id, attemptId, result);
    finishPayment();
  }
  function cancel() {
    if (!active || awaitingDelivery) throw Error('אין ניסיון פתוח לביטול');
    const orderId = active.id;
    const state = payments.snapshot(orderId);
    if (state.blockedBy) throw Error('יש לברר קודם את תוצאת העסקה');
    for (const t of state.tenders) {
      const attemptId = next();
      payments.begin({ kind: 'void', orderId, registerId, attemptId, originalId: t.id, method: t.method,
        totalAgorot: state.totalAgorot, amountAgorot: t.amountAgorot });
      payments.resolve(orderId, attemptId, 'approved');
    }
    book.release(orderId);
    active = undefined;
  }
  function handover(signed: boolean) {
    if (!awaitingDelivery) throw Error('אין עסקה למסירה');
    const { id, documentId, customerId, lines } = awaitingDelivery;
    book.deliver(id, documentId, customerId, signed);
    lastId = id;
    remainingUnits.clear();
    for (const line of lines) remainingUnits.set(line.id, line.quantity);
    active = undefined;
    awaitingDelivery = undefined;
  }
  function returnOne(itemId: string, damaged: boolean, reason: string) {
    idle();
    if (!lastId || !shift.isOpen()) throw Error('אין עסקת מקור במשמרת');
    const receipt = book.read(lastId);
    const line = receipt.lines.find(l => l.id === itemId);
    const left = remainingUnits.get(itemId) ?? 0;
    if (!line || left < 1 || receipt.credit) throw Error('אין יחידה זמינה להחזר כספי');
    const id = next();
    let remaining = line.unitAgorot;
    const allocations = payments.snapshot(lastId).tenders.map(t => {
      const amount = Math.min(remaining, t.availableAgorot);
      remaining -= amount;
      return { t, amount };
    }).filter(a => a.amount > 0);
    if (remaining) throw Error('היתרה להחזר אינה מספקת');
    const cash = allocations.reduce((sum, a) => sum + (a.t.method === 'cash' ? a.amount : 0), 0);
    const request = { kind: 'refund' as const, id, saleId: lastId, cash, card: line.unitAgorot - cash };
    // Demo approval and allocation in original tender order. Real authorization belongs on the server.
    shift.refund(request, shift.approve('demo-manager', request, reason));
    for (const { t, amount } of allocations) {
      const attemptId = next();
      payments.begin({ orderId: lastId, registerId, attemptId, kind: 'refund', originalId: t.id, method: t.method,
        totalAgorot: receipt.totalAgorot, amountAgorot: amount });
      payments.resolve(lastId, attemptId, 'approved');
    }
    book.returnItem({ id, orderId: lastId, itemId, quantity: 1, damaged });
    remainingUnits.set(itemId, left - 1);
    report = undefined;
  }
  return {
    open(amount: number) {
      idle();
      if (report?.kind === 'Z') { shift = newShift(); lastId = ''; remainingUnits.clear(); drawerCount = 0; }
      shift.open(amount);
      report = undefined;
    },
    pay, resolve, cancel, handover, returnOne,
    collect(customerId: string, method: 'cash' | 'card', amount: number, basis: string) {
      idle();
      const receipt = book.collect(next(), customerId, method, amount, basis,
        id => shift.collection(id, method, amount));
      report = undefined;
      return receipt;
    },
    credit(cart: PilotCart) { start(cart, true); finishPayment(); },
    x() { idle(); report = shift.x(); return report; },
    close(amount: number, reason: string) { idle(); report = shift.close(amount, reason); return report; },
    move(kind: 'in' | 'out', amount: number, reason: string) {
      idle();
      const op = { kind, amount, id: next() };
      shift.move(op, shift.approve('demo-manager', op, reason));
      report = undefined;
    },
    view() {
      return { open: shift.isOpen(), report, locked: !!active, drawerCount, last: lastId ? book.read(lastId) : undefined,
        pending: awaitingDelivery ? book.read(awaitingDelivery.id) : undefined,
        payment: active ? payments.snapshot(active.id) : undefined,
        units: new Map(remainingUnits), audit: shift.audit() };
    },
  };
}
