import { createPilotBook } from '../pilotBook';
import { pilotCustomers, pilotProducts } from '../pilotCatalog';
import { createPilotDay } from '../pilotDay';

const customer = pilotCustomers[0].id;
function start() {
  const book = createPilotBook(pilotProducts, pilotCustomers);
  const day = createPilotDay(book);
  const basis = () => JSON.stringify(book.outstanding(customer));
  day.open(2000);
  for (const cartKey of ['one', 'two']) {
    day.credit({ customerId: customer, cartKey, totalAgorot: 100000, lines: [
      {id: 'item-1', quantity: 1, unitAgorot: 100000},
    ] });
    day.handover(true);
  }
  return { book, day, basis };
}

test('partial payment and consolidated receipt leave merchandise, tax documents and net sales unchanged', () => {
  const { book, day, basis } = start();
  const [first, second] = book.outstanding(customer);
  const earlier = basis();
  const a = day.collect(customer, 'cash', 40000, earlier);
  expect(a.allocations).toEqual([{ documentId: first.documentId, amount: 40000 }]);
  expect(() => day.collect(customer, 'cash', 40000, earlier)).toThrow();
  const b = day.collect(customer, 'card', 160000, basis());
  expect(b.allocations).toEqual([{ documentId: first.documentId, amount: 60000 }, second]);
  expect(book.balance(customer)).toBe(0);
  expect(book.available('item-1')).toBe(10);
  expect(day.view().last!.documentId).toBe(second.documentId);
  expect(day.close(42000, '')).toMatchObject({ creditSales: 200000, netSales: 200000, transactionCount: 2,
    cashCollections: 40000, cardCollections: 160000, variance: 0 });
});

test('repeating the same collection by reference posts once and rejects reuse with different details', () => {
  const { book, basis } = start();
  let calls = 0;
  const run = (amount: number) => book.collect('once', customer, 'cash', amount, basis(), () => { calls++; });
  const first = run(1200);
  first.allocations[0].amount = 0;
  expect(run(1200).allocations[0].amount).toBe(1200);
  expect(() => run(1300)).toThrow();
  expect(calls).toBe(1);
  expect(book.balance(customer)).toBe(198800);
});

test('closed register, overpayment or a different customer cannot reduce the invoice balance', () => {
  const { day, book, basis } = start();
  expect(() => day.collect('customer-4', 'cash', 300, basis())).toThrow();
  expect(() => day.collect(customer, 'card', 200001, basis())).toThrow();
  day.close(2000, '');
  expect(() => day.collect(customer, 'cash', 300, basis())).toThrow();
  expect(book.balance(customer)).toBe(200000);
  day.open(0);
  day.collect(customer, 'cash', 200000, basis());
  expect(day.x()).toMatchObject({ cashCollections: 200000, expectedCash: 200000, netSales: 0, transactionCount: 0 });
});
