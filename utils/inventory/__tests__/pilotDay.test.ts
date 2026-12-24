import { createPilotBook } from '../pilotBook';
import { pilotCustomers, pilotProducts } from '../pilotCatalog';
import { createPilotDay, type PilotCart } from '../pilotDay';

function session(quantity = 1) {
  const book = createPilotBook(pilotProducts, pilotCustomers);
  const day = createPilotDay(book);
  const { id, unitAgorot, stock } = pilotProducts[0];
  const lines = [{ id, quantity, unitAgorot }];
  const customerId = pilotCustomers[0].id;
  const cart: PilotCart = {
    customerId, lines, totalAgorot: quantity * unitAgorot, cartKey: JSON.stringify([customerId, lines]),
  };
  return { day, book, cart, stock, id };
}

test('split sale locks the cart and shift until reconciliation and a single handover', () => {
  const { day, book, cart, stock, id } = session();
  expect(() => day.pay(cart, 'cash', 40000, 'approved')).toThrow();
  expect(book.available(id)).toBe(stock);
  day.open(10000);
  day.pay(cart, 'cash', 40000, 'approved');
  expect(day.view().drawerCount).toBe(0);
  expect(() => day.pay({ ...cart, customerId: 'guest' }, 'card', 60000, 'approved')).toThrow();
  day.pay(cart, 'card', 60000, 'unknown');
  const ref = day.view().payment!.blockedBy!;
  expect(() => day.resolve('another-reference', 'approved')).toThrow();
  expect(() => day.pay(cart, 'cash', 60000, 'approved')).toThrow();
  expect(() => day.cancel()).toThrow();
  expect(() => day.close(50000, '')).toThrow();
  expect(day.view().pending).toBeUndefined();
  day.resolve(ref, 'approved');
  const documentId = day.view().pending!.documentId;
  expect(() => day.resolve(ref, 'approved')).toThrow();
  expect(() => day.pay(cart, 'card', 60000, 'approved')).toThrow();
  expect(() => day.cancel()).toThrow();
  expect(() => day.move('in', 500, 'deposit')).toThrow();
  day.handover(true);
  expect(() => day.handover(true)).toThrow();
  expect(day.view().last!.documentId).toBe(documentId);
  expect(day.view().drawerCount).toBe(1);
  expect(book.available(id)).toBe(stock - 1);
  const x = day.x();
  expect(x.cashSales).toBe(40000);
  expect(x.cardSales).toBe(60000);
  expect(x.expectedCash).toBe(50000);
  expect(x.transactionCount).toBe(1);
});

test('decline releases the lock for another tender and cancellation restores all reserved stock', () => {
  const { day, book, cart, stock, id } = session();
  day.open(0);
  day.pay(cart, 'card', 60000, 'unknown');
  day.resolve(day.view().payment!.blockedBy!, 'declined');
  day.pay(cart, 'card', 20000, 'approved');
  day.pay(cart, 'cash', 30000, 'approved');
  day.cancel();
  expect(day.view().locked).toBe(false);
  expect(day.view().drawerCount).toBe(0);
  expect(book.available(id)).toBe(stock);
  expect(day.close(0, '').transactionCount).toBe(0);
});

test('a return across split tenders restores good units only and reconciles the shift', () => {
  const { day, book, cart, stock, id } = session(2);
  day.open(2000);
  day.pay(cart, 'cash', 40000, 'approved');
  day.pay(cart, 'card', 160000, 'approved');
  day.handover(false);
  expect(() => day.returnOne(id, false, '   ')).toThrow();
  expect(day.x().netSales).toBe(200000);
  day.returnOne(id, false, 'exchange');
  const partial = day.x();
  expect(partial.cashRefunds).toBe(40000);
  expect(partial.cardRefunds).toBe(60000);
  expect(partial.netSales).toBe(100000);
  day.returnOne(id, true, 'damaged');
  expect(() => day.returnOne(id, true, 'duplicate')).toThrow();
  expect(book.available(id)).toBe(stock - 1);
  expect(book.damaged(id)).toBe(1);
  expect(day.view().last!.returnedAgorot).toBe(200000);
  const z = day.close(2000, '');
  expect(z.netSales).toBe(0);
  expect(z.variance).toBe(0);
});

test('open-account delivery must be signed and never increases cash or opens the drawer', () => {
  const { day, book, cart, id } = session();
  day.open(0);
  expect(() => day.credit({ ...cart, customerId: 'guest' })).toThrow();
  expect(day.view().locked).toBe(false);
  day.credit(cart);
  const doc = day.view().pending!.documentId;
  expect(() => day.handover(false)).toThrow();
  expect(day.view().pending!.documentId).toBe(doc);
  expect(() => day.close(0, '')).toThrow();
  day.handover(true);
  expect(book.balance(cart.customerId)).toBe(100000);
  expect(day.view().drawerCount).toBe(0);
  expect(() => day.returnOne(id, false, 'cash')).toThrow();
  const z = day.close(0, '');
  expect(z.expectedCash).toBe(0);
  expect(z.creditSales).toBe(100000);
});

test('X is interim, Z is unique, and a fresh shift starts with independent counters', () => {
  const { day, cart } = session();
  day.open(10000);
  day.move('in', 1000, 'deposit');
  expect(day.x().expectedCash).toBe(11000);
  day.move('out', 2000, 'safe');
  day.pay(cart, 'cash', 100000, 'approved');
  day.handover(false);
  expect(() => day.close(108900, '')).toThrow();
  const z = day.close(108900, 'count mismatch');
  expect(z.variance).toBe(-100);
  expect(day.close(108900, 'count mismatch').id).toBe(z.id);
  expect(day.view().audit.filter(e => e.kind === 'Z').length).toBe(1);
  expect(() => day.pay(cart, 'cash', 100000, 'approved')).toThrow();
  day.open(5000);
  expect(day.view().last).toBeUndefined();
  expect(day.view().drawerCount).toBe(0);
  expect(day.x().transactionCount).toBe(0);
  expect(day.close(5000, '').expectedCash).toBe(5000);
});
