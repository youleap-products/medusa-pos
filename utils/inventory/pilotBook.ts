export type PilotLine = { id: string; quantity: number; unitAgorot: number };
type Product = { id: string; stock: number; unitAgorot: number };
type Customer = { id: string; credit: boolean };
export type PilotSale = {
  id: string;
  customerId: string;
  lines: readonly PilotLine[];
  totalAgorot: number;
  credit: boolean;
};
export type PilotReceipt = PilotSale & {
  documentId: string;
  delivered: boolean;
  signed: boolean;
  returnedAgorot: number;
  collectedAgorot: number;
};
type ItemReturn = { id: string; orderId: string; itemId: string; quantity: number; damaged: boolean };
const copy = (sale: PilotReceipt): PilotReceipt => ({ ...sale, lines: sale.lines.map(line => ({ ...line })) });

// A single synthetic branch. The same book can be shared by several test registers.
// All validations precede each synchronous mutation. No server or fiscal side effects.
export function createPilotBook(products: readonly Product[], customers: readonly Customer[]) {
  let session = 0;
  const catalog = new Map(products.map(p => [p.id, { ...p }]));
  const accounts = new Map(customers.map(c => [c.id, c.credit]));
  const orders = new Map<string, PilotReceipt>();
  const keys = new Map<string, string>();
  const adjustments = new Map<string, { key: string; amount: number }>();
  const returned = new Map<string, number>();
  type Collection = {
    id: string;
    customerId: string;
    amount: number;
    method: 'cash' | 'card';
    allocations: { documentId: string; amount: number }[];
  };
  const collections = new Map<string, Collection>();
  const damaged = new Map<string, number>();
  const available = (id: string) => catalog.get(id)?.stock ?? 0;

  function reserve(sale: PilotSale) {
    const { id, customerId, credit, lines, totalAgorot } = sale;
    const key = JSON.stringify([customerId, credit, totalAgorot,
      lines.map(l => [l.id, l.quantity, l.unitAgorot]).sort()]);
    if (keys.has(id)) {
      if (key !== keys.get(id)) throw Error('ההזמנה כבר קיימת עם פרטים אחרים');
      return;
    }
    if (!id.trim() || !lines.length || !Number.isSafeInteger(totalAgorot) || totalAgorot <= 0)
      throw Error('פרטי הזמנה חסרים');
    if (customerId !== 'guest' && !accounts.has(customerId)) throw Error('לקוח לא מוכר');
    if (credit && !accounts.get(customerId)) throw Error('הלקוח אינו מורשה לקנייה בהקפה');
    let total = 0;
    const seen = new Set<string>();
    for (const line of lines) {
      const product = catalog.get(line.id);
      if (!product || line.unitAgorot !== product.unitAgorot || seen.has(line.id))
        throw Error('יש לרענן את הפריטים והמחירים');
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > product.stock)
        throw Error('אין מספיק מלאי למסירה');
      seen.add(line.id);
      total += line.quantity * line.unitAgorot;
    }
    if (total !== totalAgorot) throw Error('סכום הסל השתנה');
    for (const line of lines) catalog.get(line.id)!.stock -= line.quantity;
    keys.set(id, key);
    orders.set(id, copy({ ...sale, documentId: '', delivered: false, signed: false, returnedAgorot: 0, collectedAgorot: 0 }));
  }

  function get(id: string) {
    const order = orders.get(id);
    if (!order) throw Error('ההזמנה לא נמצאה');
    return order;
  }

  function release(id: string) {
    const order = get(id);
    if (order.documentId) throw Error('עסקה שהופק לה מסמך דורשת החזרה');
    for (const line of order.lines) catalog.get(line.id)!.stock += line.quantity;
    orders.delete(id);
    keys.delete(id);
  }

  function issue(id: string, paid: number) {
    const order = get(id);
    if (paid !== (order.credit ? 0 : order.totalAgorot)) throw Error('התקבולים אינם תואמים לעסקה');
    if (!order.documentId) order.documentId = (order.credit ? 'DEMO-INV-' : 'DEMO-REC-') + id;
    return copy(order);
  }

  function deliver(id: string, documentId: string, customerId: string, signed: boolean) {
    const order = get(id);
    if (!documentId || order.documentId !== documentId || customerId !== order.customerId)
      throw Error('המסמך אינו תואם לעסקה וללקוח');
    if (order.delivered) return copy(order);
    if (order.credit && !signed) throw Error('נדרשת חתימה במסירה בחשבון פתוח');
    order.signed = signed;
    order.delivered = true;
    return copy(order);
  }

  function returnItem(input: ItemReturn) {
    const { id, orderId, itemId, quantity, damaged: broken } = input;
    const key = JSON.stringify([orderId, itemId, quantity, broken]);
    const previous = adjustments.get(id);
    if (previous) {
      if (key !== previous.key) throw Error('מזהה ההחזרה כבר שויך לפעולה אחרת');
      return previous.amount;
    }
    const order = get(orderId);
    const line = order.lines.find(l => l.id === itemId);
    const counter = JSON.stringify([orderId, itemId]);
    const count = returned.get(counter) ?? 0;
    if (!id.trim() || !line || !order.delivered || !Number.isSafeInteger(quantity) ||
        quantity <= 0 || quantity + count > line.quantity) throw Error('כמות או עסקת מקור לא תקינה להחזרה');
    const amount = quantity * line.unitAgorot;
    if (order.credit && order.returnedAgorot + order.collectedAgorot + amount > order.totalAgorot)
      throw Error('סכום ההחזרה גבוה מיתרת החוב. נדרש בירור התקבול המקורי');
    returned.set(counter, count + quantity);
    adjustments.set(id, { key, amount });
    order.returnedAgorot += amount;
    if (broken) damaged.set(itemId, (damaged.get(itemId) ?? 0) + quantity);
    else catalog.get(itemId)!.stock += quantity;
    return amount;
  }

  function outstanding(customerId: string) {
    return Array.from(orders.values()).filter(o =>
      o.customerId === customerId && o.credit && o.delivered &&
      o.totalAgorot > o.returnedAgorot + o.collectedAgorot
    ).map(o => ({ documentId: o.documentId, amount: o.totalAgorot - o.returnedAgorot - o.collectedAgorot }));
  }

  function balance(customerId: string) {
    return outstanding(customerId).reduce((total, row) => total + row.amount, 0);
  }

  // The operator sees the same oldest-first allocation basis before committing.
  // The callback records a receipt in the shift, never an additional merchandise sale.
  function collect(id: string, customerId: string, method: 'cash' | 'card', amount: number,
    basis: string, post: (receiptId: string) => void) {
    const receiptId = 'DEMO-PAY-' + id;
    const existing = collections.get(receiptId);
    const receiptCopy = (r: Collection) => ({ ...r, allocations: r.allocations.map(a => ({ ...a })) });
    if (existing) {
      if (existing.customerId !== customerId || amount !== existing.amount || method !== existing.method)
        throw Error('אסמכתת גבייה קיימת עם נתונים שונים');
      return receiptCopy(existing);
    }
    if (!id.trim() || !Number.isSafeInteger(amount) || amount <= 0 ||
        !accounts.get(customerId) || !['cash', 'card'].includes(method)) throw Error('תקבול לא תקין');
    const rows = outstanding(customerId);
    if (JSON.stringify(rows) !== basis) throw Error('היתרה השתנתה. יש לבדוק את השיוך מחדש');
    const targets = new Map(Array.from(orders.values(), order => [order.documentId, order] as const));
    let left = amount;
    const allocations = [];
    for (const row of rows) {
      if (!left) break;
      const applied = Math.min(left, row.amount);
      allocations.push({ documentId: row.documentId, amount: applied });
      left -= applied;
    }
    if (left) throw Error('אין לגבות מעבר ליתרת החוב');
    post(receiptId);
    for (const allocation of allocations) targets.get(allocation.documentId)!.collectedAgorot += allocation.amount;
    const receipt = { id: receiptId, customerId, amount, method, allocations };
    collections.set(receiptId, receipt);
    return receiptCopy(receipt);
  }

  return { collect, outstanding, nextSession: () => ++session, reserve, release, issue, deliver, returnItem, balance, available,
    read: (id: string) => copy(get(id)), damaged: (id: string) => damaged.get(id) ?? 0 };
}
export type PilotBook = ReturnType<typeof createPilotBook>;
