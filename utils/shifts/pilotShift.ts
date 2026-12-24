// In-memory register fixture. The caller supplies simulated, already identified operators.
// A live register must get identity, authorization, durable receipts and report IDs from the server.
type ShiftScope = { branchId: string; registerId: string; operatorId: string };
type Approver = { id: string; branchId: string; role: 'cashier' | 'manager'; canRefundCard?: boolean };
type Options = ShiftScope & {
  shiftId?: string;
  approvers?: readonly Approver[];
  now?: () => number;
};

type Refund = { kind: 'refund'; id: string; saleId: string; cash: number; card: number };
type Movement = { kind: 'in' | 'out'; id: string; amount: number };
type Operation = Refund | Movement;
type Action = Operation | { kind: 'collection'; id: string; cash: number; card: number } | { kind: 'sale'; id: string; cash: number; card: number; credit: number };
type Approval = Readonly<{ approverId: string; reason: string }>;
type AuditEntry = Readonly<ShiftScope & {
  shiftId: string;
  at: number;
  sequence: number;
  id: string;
  kind: Action['kind'] | 'open' | 'approve' | 'reject' | 'X' | 'Z';
  amount: number;
  approvedKind?: Operation['kind'];
  saleId?: string;
  cash?: number;
  card?: number;
  approverId?: string;
  reason?: string;
}>;

const zero = {
  cashCollections: 0, cardCollections: 0, opening: 0, cashSales: 0, cardSales: 0, creditSales: 0, cashRefunds: 0, cardRefunds: 0,
  cashIn: 0, cashOut: 0, expectedCash: 0, netSales: 0, transactionCount: 0,
};

export type PilotShiftReport = Readonly<typeof zero & ShiftScope & {
  id: string;
  shiftId: string;
  kind: 'X' | 'Z';
  openedAt: number;
  at: number;
  counted?: number;
  variance?: number;
  reason?: string;
}>;

function validId(id: string) {
  if (!id.trim()) throw new Error('חסר מזהה לפעולה');
  return id;
}

function money(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('סכום לא תקין');
  return value;
}

function amount(action: Action) {
  const sum = action.kind === 'refund' || action.kind === 'sale'
    ? money(action.cash) + money(action.card) + (action.kind === 'sale' ? money(action.credit) : 0)
    : action.kind === 'in' || action.kind === 'out' ? money(action.amount) : 0;
  if (!sum) throw new Error('נדרש סכום חיובי');
  return money(sum);
}

function matches(a: Action, b: Action) {
  if (a.id !== b.id || a.kind !== b.kind) return false;
  if (a.kind === 'refund' && b.kind === 'refund') {
    return a.saleId === b.saleId && a.cash === b.cash && a.card === b.card;
  }
  if (a.kind === 'sale' && b.kind === 'sale') {
    return a.cash === b.cash && a.card === b.card && a.credit === b.credit;
  }
  return 'amount' in a && 'amount' in b && a.amount === b.amount;
}

export function createPilotShift(options: Options) {
  const now = options.now ?? Date.now;
  const scope = {
    branchId: validId(options.branchId),
    registerId: validId(options.registerId),
    operatorId: validId(options.operatorId),
  };
  const managers = (options.approvers ?? []).filter(a =>
    a.role === 'manager' && a.branchId === scope.branchId && a.id.trim()
  ).map(a => ({ ...a }));
  const events: AuditEntry[] = [];
  const applied = new Map<string, Action>();
  const balances = new Map<string, { cash: number; card: number }>();
  const grants = new Map<Approval, Operation>();
  let totals = { ...zero };
  let openedAt: number | undefined;
  let shiftId = options.shiftId === undefined ? '' : validId(options.shiftId);
  let closed: PilotShiftReport | undefined;

  function audit(event: Pick<AuditEntry, 'kind' | 'id' | 'amount'> & Partial<AuditEntry>, at = now()) {
    events.push(Object.freeze({ ...event, ...scope, shiftId, at, sequence: events.length + 1 }));
  }

  function isOpen() {
    return openedAt !== undefined && !closed;
  }

  function requireOpen() {
    if (openedAt === undefined || closed) throw new Error('אין משמרת פתוחה בעמדה');
    return openedAt;
  }

  function open(opening: number) {
    if (closed) throw new Error('המשמרת כבר נסגרה');
    if (isOpen()) {
      if (opening !== totals.opening) throw new Error('יתרת הפתיחה כבר נרשמה');
      return;
    }
    money(opening);
    openedAt = now();
    if (!shiftId) shiftId = [scope.branchId, scope.registerId, openedAt].join('/');
    totals = { ...zero, opening, expectedCash: opening };
    audit({ kind: 'open', id: shiftId, amount: opening }, openedAt);
  }

  function recordSale(id: string, cash: number, card: number, credit: number) {
    requireOpen();
    const sale = { kind: 'sale' as const, id: validId(id), cash, card, credit };
    const sum = amount(sale);
    const existing = applied.get(id);
    if (existing) {
      if (!matches(existing, sale)) throw new Error('מזהה העסקה כבר משויך לפעולה אחרת');
      return;
    }
    totals = {
      ...totals,
      cashSales: money(totals.cashSales + cash),
      cardSales: money(totals.cardSales + card),
      creditSales: money(totals.creditSales + credit),
      expectedCash: money(totals.expectedCash + cash),
      netSales: money(totals.netSales + sum),
      transactionCount: totals.transactionCount + 1,
    };
    applied.set(id, sale);
    balances.set(id, { cash, card });
    audit({ kind: 'sale', id, amount: sum, cash, card });
  }

  function collection(id: string, method: 'cash' | 'card', value: number) {
    requireOpen();
    validId(id);
    if (!money(value) || !['cash', 'card'].includes(method)) throw Error('פרטי תקבול לא תקינים');
    const cash = method === 'cash' ? value : 0;
    const card = value - cash;
    const previous = applied.get(id);
    if (previous) {
      if (previous.kind === 'collection' && previous.cash === cash && previous.card === card) return;
      throw Error('אסמכתת התקבול כבר בשימוש');
    }
    totals = { ...totals,
      cashCollections: money(totals.cashCollections + cash),
      cardCollections: money(totals.cardCollections + card),
      expectedCash: money(totals.expectedCash + cash),
    };
    applied.set(id, { kind: 'collection', id, cash, card });
    audit({ kind: 'collection', id, amount: value, cash, card });
  }

  function approve(approverId: string, request: Operation, reason: string): Approval {
    requireOpen();
    validId(request.id);
    const sum = amount(request);
    const approver = managers.find(a => a.id === approverId);
    if (!approver || (request.kind === 'refund' && request.card > 0 && !approver.canRefundCard)) {
      throw new Error('נדרשת הרשאת מנהל מתאימה בסניף');
    }
    if (!reason.trim()) throw new Error('נדרשת סיבה לאישור');
    if (applied.has(request.id)) throw new Error('הפעולה כבר נרשמה');
    const token = Object.freeze({ approverId, reason: reason.trim() });
    grants.set(token, { ...request });
    audit({ kind: 'approve', id: request.id, approvedKind: request.kind, amount: sum, ...token });
    return token;
  }

  // Tokens are object identities scoped to one register session. A changed request burns its token.
  function consume(request: Operation, token: Approval) {
    requireOpen();
    const approved = grants.get(token);
    if (!approved) throw new Error('נדרש אישור חדש למשמרת זו');
    grants.delete(token);
    if (applied.has(request.id) || !matches(approved, request)) {
      audit({ kind: 'reject', id: approved.id, amount: amount(approved), approvedKind: approved.kind, ...token });
      throw new Error('הפעולה השתנתה או כבר בוצעה, נדרש אישור חדש');
    }
  }

  function refund(request: Refund, token: Approval) {
    if (request.kind !== 'refund') throw new Error('נדרשת בקשת החזר');
    consume(request, token);
    const { id, saleId, cash, card } = request;
    const balance = balances.get(saleId);
    if (!balance || balance.cash < cash || balance.card < card || totals.expectedCash < cash) {
      throw new Error('אין יתרה מספקת באמצעי התשלום המקורי או בקופה');
    }
    const sum = amount(request);
    totals = {
      ...totals, cashRefunds: money(totals.cashRefunds + cash), cardRefunds: money(totals.cardRefunds + card),
      expectedCash: totals.expectedCash - cash, netSales: totals.netSales - sum,
    };
    balances.set(saleId, { cash: balance.cash - cash, card: balance.card - card });
    applied.set(id, { ...request });
    audit({ kind: 'refund', id, saleId, cash, card, amount: sum, ...token });
  }

  function move(request: Movement, token: Approval) {
    if (request.kind !== 'in' && request.kind !== 'out') throw new Error('נדרשת תנועת מזומן');
    consume(request, token);
    const sum = amount(request);
    const incoming = request.kind === 'in';
    if (!incoming && sum > totals.expectedCash) throw new Error('אין מספיק מזומן בקופה');
    totals = {
      ...totals,
      cashIn: money(totals.cashIn + (incoming ? sum : 0)),
      cashOut: money(totals.cashOut + (incoming ? 0 : sum)),
      expectedCash: money(totals.expectedCash + (incoming ? sum : -sum)),
    };
    applied.set(request.id, { ...request });
    audit({ kind: request.kind, id: request.id, amount: sum, ...token });
  }

  function report(kind: 'X' | 'Z', counted?: number, reason?: string): PilotShiftReport {
    const start = requireOpen();
    const variance = counted === undefined ? undefined : money(counted) - totals.expectedCash;
    if (variance && !reason) throw new Error('נדרש הסבר להפרש בספירה');
    const id = kind === 'Z' ? shiftId + '/Z' : shiftId + '/X/' + (events.length + 1);
    const at = now();
    audit({ kind, id, amount: counted ?? totals.expectedCash, reason }, at);
    return Object.freeze({
      ...scope, ...totals, shiftId, id, kind, openedAt: start, at, counted, variance, reason,
    });
  }

  function close(counted: number, explanation?: string) {
    const reason = explanation?.trim() || undefined;
    if (closed) {
      if (closed.counted !== counted || closed.reason !== reason) throw new Error('דוח הסגירה כבר נשמר');
      return closed;
    }
    closed = report('Z', money(counted), reason);
    grants.clear();
    return closed;
  }

  return {
    open, isOpen, approve, refund, move, close, collection,
    x: () => report('X'),
    sale: (id: string, cash: number, card: number) => recordSale(id, cash, card, 0),
    creditSale: (id: string, credit: number) => recordSale(id, 0, 0, credit),
    audit: () => events.slice(),
  };
}
