import { createPilotBook } from '../pilotBook';
import { pilotCustomers, pilotProducts } from '../pilotCatalog';

const fresh = () => createPilotBook(pilotProducts, pilotCustomers);
const line = { id: 'item-1', quantity: 2, unitAgorot: 100000 };
const sale = { id: 'o', customerId: 'customer-1', credit: true, lines: [line], totalAgorot: 200000 };

test('reservations deduplicate and two registers cannot reserve the same last item', () => {
  const book = fresh();
  const all = { ...sale, lines: [{...line, quantity: 12}], totalAgorot: 1200000 };
  book.reserve(all);
  book.reserve(all);
  expect(book.available(line.id)).toBe(0);
  expect(() => book.reserve({...sale, id: 'other'})).toThrow();
  expect(() => book.reserve({...all, customerId: 'customer-4'})).toThrow();
  book.release('o');
  expect(book.available(line.id)).toBe(12);
});

test('a missing item or wrong price leaves the complete cart untouched', () => {
  const book = fresh();
  expect(() => book.reserve({...sale, lines: [line, {...line, id: 'missing'}]})).toThrow();
  expect(() => book.reserve({...sale, lines: [{...line, unitAgorot: 10}]})).toThrow();
  expect(() => book.reserve({...sale, lines: [line, line]})).toThrow();
  expect(book.available(line.id)).toBe(12);
});

test.each(['guest', 'customer-2', 'unknown'])('credit requires an authorized account: %s', customerId => {
  expect(() => fresh().reserve({...sale, customerId})).toThrow();
});

test('an interrupted handover recovers the same document and binds the signature to the customer', () => {
  const book = fresh();
  book.reserve(sale);
  const r = book.issue('o', 0);
  expect(book.issue('o', 0).documentId).toBe(r.documentId);
  expect(() => book.deliver('o', r.documentId, sale.customerId, false)).toThrow();
  expect(() => book.deliver('o', r.documentId, 'customer-4', true)).toThrow();
  expect(() => book.deliver('o', 'wrong', sale.customerId, true)).toThrow();
  expect(book.read('o').delivered).toBe(false);
  expect(book.deliver('o', r.documentId, sale.customerId, true).signed).toBe(true);
  expect(book.available(line.id)).toBe(10);
  expect(book.balance(sale.customerId)).toBe(200000);
  expect(() => book.release('o')).toThrow();
});

test('one good, one damaged unit: credit once each, only one returns to stock', () => {
  const book = fresh();
  book.reserve(sale);
  const r = book.issue('o', 0);
  book.deliver('o', r.documentId, sale.customerId, true);
  const adjustment = {id:'a',orderId:'o',itemId:line.id,quantity:1,damaged:false};
  expect(book.returnItem(adjustment)).toBe(100000);
  expect(book.returnItem(adjustment)).toBe(100000);
  expect(book.balance(sale.customerId)).toBe(100000);
  expect(() => book.returnItem({...adjustment, damaged:true})).toThrow();
  book.returnItem({...adjustment, id:'b', damaged:true});
  expect(book.damaged(line.id)).toBe(1);
  expect(book.available(line.id)).toBe(11);
  expect(book.balance(sale.customerId)).toBe(0);
  expect(() => book.returnItem({...adjustment, id:'c'})).toThrow();
});

test('paid pickup may decline signature and a short payment cannot issue a receipt', () => {
  const book = fresh();
  book.reserve({...sale, credit:false});
  expect(() => book.issue('o', 199999)).toThrow();
  const doc = book.issue('o', 200000);
  expect(book.deliver('o', doc.documentId, sale.customerId, false).delivered).toBe(true);
  expect(book.balance(sale.customerId)).toBe(0);
});
