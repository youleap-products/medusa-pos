// Simulation only. One synchronous store stands in for a shared, durable server transaction.
// The real claim must precede any terminal dispatch and be enforced across processes.
export type PilotPaymentOutcome = 'approved' | 'declined' | 'unknown';
type Method = 'cash' | 'card';
export type PilotPaymentRequest = {
  orderId: string;
  registerId: string;
  attemptId: string;
  totalAgorot: number;
  method: Method;
  amountAgorot: number;
  kind?: 'payment' | 'void' | 'refund';
  originalId?: string;
};

type Attempt = PilotPaymentRequest & { outcome: PilotPaymentOutcome | 'pending' };
type Tender = { id: string; method: Method; amountAgorot: number; availableAgorot: number };

export type PilotPaymentSnapshot = {
  status: 'empty' | 'open' | 'pending' | 'unknown' | 'paid' | 'partially-refunded' | 'refunded';
  totalAgorot: number;
  paidAgorot: number;
  remainingAgorot: number;
  refundedAgorot: number;
  blockedBy?: string;
  tenders: Tender[];
};

const validId = (value: string | undefined) => typeof value === 'string' && !!value && value === value.trim();
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

function identical(a: PilotPaymentRequest, b: PilotPaymentRequest) {
  return a.orderId === b.orderId && a.registerId === b.registerId && a.method === b.method &&
    a.totalAgorot === b.totalAgorot && a.amountAgorot === b.amountAgorot &&
    (a.kind ?? 'payment') === (b.kind ?? 'payment') && a.originalId === b.originalId;
}

// Rebuild the view from confirmed entries. A timeout does not change the balance.
function project(entries: readonly Attempt[]): PilotPaymentSnapshot {
  const totalAgorot = entries[0]?.totalAgorot ?? 0;
  const tenders = new Map<string, Tender>();
  let paidAgorot = 0;
  let refundedAgorot = 0;
  let lock: 'pending' | 'unknown' | undefined;
  let blockedBy: string | undefined;
  for (const entry of entries) {
    if (entry.outcome === 'declined') continue;
    if (entry.outcome !== 'approved') {
      lock = entry.outcome;
      blockedBy = entry.attemptId;
      continue;
    }
    const { amountAgorot, method, attemptId: id } = entry;
    if (entry.kind === 'void' || entry.kind === 'refund') {
      const source = entry.originalId && tenders.get(entry.originalId);
      if (!source) throw new Error('חסר תשלום מקורי לבירור');
      if (entry.kind === 'void') {
        tenders.delete(source.id);
        paidAgorot -= amountAgorot;
      } else {
        source.availableAgorot -= amountAgorot;
        refundedAgorot += amountAgorot;
      }
    } else {
      tenders.set(id, { id, method, amountAgorot, availableAgorot: amountAgorot });
      paidAgorot += amountAgorot;
    }
  }
  const remainingAgorot = totalAgorot - paidAgorot;
  const status = lock ?? (!totalAgorot ? 'empty' : remainingAgorot ? 'open' :
    !refundedAgorot ? 'paid' : refundedAgorot === paidAgorot ? 'refunded' : 'partially-refunded');
  return { status, totalAgorot, remainingAgorot, paidAgorot, refundedAgorot, blockedBy, tenders: [...tenders.values()] };
}

function checkRequest(request: PilotPaymentRequest, state: PilotPaymentSnapshot) {
  const { kind = 'payment', method, originalId, totalAgorot, amountAgorot } = request;
  if (state.blockedBy) throw new Error('העסקה ממתינה לבירור בעמדה אחרת או בעמדה זו');
  if (!positive(totalAgorot) || !positive(amountAgorot)) throw new Error('סכום לא תקין');
  if (state.totalAgorot && state.totalAgorot !== totalAgorot) throw new Error('סכום העסקה השתנה');
  if (method !== 'card' && method !== 'cash') throw new Error('אמצעי תשלום לא מוכר');
  if (kind === 'payment') {
    if (originalId !== undefined || amountAgorot > totalAgorot - state.paidAgorot) {
      throw new Error('התשלום אינו תואם ליתרה');
    }
    return;
  }
  if (kind !== 'refund' && kind !== 'void') throw new Error('פעולה לא מוכרת');
  const source = state.tenders.find(item => item.id === originalId);
  if (!source || method !== source.method || amountAgorot > source.availableAgorot) {
    throw new Error('יש לבדוק את אמצעי התשלום המקורי ואת היתרה להחזר');
  }
  if (kind === 'refund' && state.remainingAgorot) throw new Error('החזר דורש עסקה ששולמה במלואה');
  if (kind === 'void' && (state.refundedAgorot || amountAgorot !== source.amountAgorot)) {
    throw new Error('אפשר לבטל רק תשלום מלא לפני החזר');
  }
}

export function createPilotStore() {
  const orders = new Map<string, Attempt[]>();
  const attempts = new Map<string, Attempt>();
  return {
    snapshot: (orderId: string) => project(orders.get(orderId) ?? []),
    // No await between reading the order and claiming its single outstanding slot.
    begin(request: PilotPaymentRequest) {
      const { orderId, registerId, attemptId } = request;
      if (![orderId, registerId, attemptId].every(validId)) throw new Error('מזהה פעולה, הזמנה או עמדה חסר');
      const entries = orders.get(orderId) ?? [];
      const prior = attempts.get(attemptId);
      if (prior) {
        if (!identical(prior, request)) throw new Error('מזהה ניסיון משויך לפעולה אחרת');
        return { ...project(entries), acquired: false };
      }
      checkRequest(request, project(entries));
      const entry: Attempt = { ...request, outcome: 'pending' };
      entries.push(entry);
      orders.set(orderId, entries);
      attempts.set(attemptId, entry);
      return { ...project(entries), acquired: true };
    },
    resolve(orderId: string, attemptId: string, outcome: PilotPaymentOutcome) {
      const entry = attempts.get(attemptId);
      const entries = orders.get(orderId);
      if (!entries || !entry || entry.orderId !== orderId) throw new Error('האסמכתה אינה שייכת להזמנה');
      if (!['approved', 'declined', 'unknown'].includes(outcome)) throw new Error('תוצאת בירור לא תקינה');
      if (entry.outcome === outcome) return project(entries);
      if (entry.outcome !== 'pending' && entry.outcome !== 'unknown') throw new Error('לניסיון כבר נרשמה תוצאה סופית');
      entry.outcome = outcome;
      return project(entries);
    },
  };
}

// Simulated terminals may reopen against the same store. Only an acquired attempt
// may dispatch. A replay returns the current order view without a new dispatch.
export function createPilotPayments(store = createPilotStore()) {
  return { begin: store.begin, resolve: store.resolve, snapshot: store.snapshot };
}
