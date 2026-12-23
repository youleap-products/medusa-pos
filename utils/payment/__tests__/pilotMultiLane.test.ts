import { createPilotBook } from '../../inventory/pilotBook';
import { pilotCustomers, pilotProducts } from '../../inventory/pilotCatalog';
import { createPilotShift } from '../../shifts/pilotShift';
import { createPilotPayments, createPilotStore } from '../pilotLedger';

// Local contract exercise only. The mock store outlives register clients, not a process restart.
test('three branches reconcile five register shifts while one split sale awaits its original reference', () => {
  const store = createPilotStore();
  const books = ['north', 'central', 'south'].map(() => createPilotBook(pilotProducts, pilotCustomers));
  const product = pilotProducts[0];
  const totalAgorot = product.unitAgorot;
  const lanes = [0, 0, 1, 1, 2].map((branch, i) => {
    const branchId = ['north', 'central', 'south'][branch];
    const registerId = branchId + '-' + i;
    const orderId = 'sale-' + registerId;
    const branchBook = books[branch];
    const shift = createPilotShift({ branchId, registerId, operatorId: 'cashier-' + i, now: () => 123 });
    shift.open(5000);
    const customerId = pilotCustomers[i].id;
    const reservation = {
      id: orderId, customerId, totalAgorot, credit: false,
      lines: [{ id: product.id, quantity: 1, unitAgorot: totalAgorot }],
    };
    branchBook.reserve(reservation);
    return { registerId, orderId, shift, branchBook, customerId, payments: createPilotPayments(store) };
  });
  const main = lanes[0];
  const sent: string[] = [];
  function dispatch(lane: typeof main, orderId: string, method: 'cash' | 'card', amountAgorot: number, id: string) {
    const result = lane.payments.begin({ registerId: lane.registerId, totalAgorot, orderId, method, amountAgorot, attemptId: id });
    if (result.acquired) sent.push(id);
  }
  function deliver(lane: typeof main) {
    const { branchBook, orderId, shift, customerId, payments } = lane;
    const sale = payments.snapshot(orderId);
    expect(sale.status).toBe('paid');
    const cash = sale.tenders.reduce((sum, t) => sum + (t.method === 'cash' ? t.amountAgorot : 0), 0);
    shift.sale(orderId, cash, sale.paidAgorot - cash);
    const receipt = branchBook.issue(orderId, sale.paidAgorot);
    return branchBook.deliver(orderId, receipt.documentId, customerId, true);
  }

  dispatch(main, main.orderId, 'cash', 40000, 'cash-1');
  main.payments.resolve(main.orderId, 'cash-1', 'approved');
  dispatch(main, main.orderId, 'card', 60000, 'card-1');
  main.payments.resolve(main.orderId, 'card-1', 'unknown');
  main.payments = createPilotPayments(store);
  for (const lane of lanes) {
    expect(() => dispatch(lane, main.orderId, 'card', 60000, 'retry-' + lane.registerId)).toThrow();
    expect(() => dispatch(lane, main.orderId, 'cash', 60000, 'fallback-' + lane.registerId)).toThrow();
  }
  expect(sent.length).toBe(2);
  expect(main.branchBook.read(main.orderId).documentId).toBe('');
  expect(main.shift.x().transactionCount).toBe(0);
  const receipts = lanes.slice(1).map(lane => {
    dispatch(lane, lane.orderId, 'cash', totalAgorot, lane.orderId);
    lane.payments.resolve(lane.orderId, lane.orderId, 'approved');
    return deliver(lane);
  });
  expect(() => main.payments.resolve(main.orderId, lanes[1].orderId, 'approved')).toThrow();
  expect(main.payments.snapshot(main.orderId).blockedBy).toBe('card-1');
  lanes[1].payments.resolve(main.orderId, 'card-1', 'approved');
  receipts.push(deliver(main));
  expect(deliver(main).documentId).toBe(receipts[4].documentId);
  expect(new Set(receipts.map(r => r.documentId)).size).toBe(5);
  expect(receipts.every(r => r.delivered && r.signed)).toBe(true);
  expect(sent.length).toBe(6);
  books.forEach((book, branch) => expect(book.available(product.id)).toBe(product.stock - [2, 2, 1][branch]));
  const reports = lanes.map(lane => lane.shift.close(lane === main ? 45000 : 5000 + totalAgorot));
  expect(reports.every(r => r.transactionCount === 1 && r.variance === 0)).toBe(true);
  expect(reports.reduce((sum, r) => sum + r.cashSales, 0)).toBe(440000);
  expect(reports.reduce((sum, r) => sum + r.cardSales, 0)).toBe(60000);
  expect(reports.reduce((sum, r) => sum + r.netSales, 0)).toBe(receipts.reduce((sum, r) => sum + r.totalAgorot, 0));
});
