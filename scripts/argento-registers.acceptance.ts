// Run separately from unit tests. A red result means the POS client alone
// still permits a repeated operation. Never import a real terminal or SDK.
import type { AdminOrder } from '@medusajs/types';

jest.mock('../utils/errors', () => ({ isNotFoundError: () => false }));

// Switch only the test harness. Production still has no server-side claim.
type Gate = {
  seed(tenant: string, sale: string, total: number): void;
  current(tenant: string, sale: string): { revision: number };
  claim(input: {
    tenant: string;
    sale: string;
    id: string;
    amount: number;
    kind: string;
    revision: number;
    original?: string;
  }): boolean;
  resolve(tenant: string, sale: string, id: string, state: string): boolean;
  close(): void;
};
let gate: Gate | undefined;
beforeEach(() => {
  if (process.env.POS_CLAIM_LAB !== '1') return;
  const db: Gate = require('./argento-lab/claims.cjs').ledger();
  gate = db;
  db.seed('test', draft.id, 100000);
  db.seed('test', order.id, 60000);
  expect(db.claim({ tenant: 'test', sale: order.id, id: uid, kind: 'card', amount: 60000, revision: 0 })).toBe(true);
  expect(db.resolve('test', order.id, uid, 'approved')).toBe(true);
});
afterEach(() => {
  gate?.close();
  gate = undefined;
});

const draft = {
  id: 'test_draft',
  status: 'draft',
  total: 1000,
  currency_code: 'ils',
  customer_id: 'test_customer',
  items: [{ id: 'test_line', quantity: 1, unit_price: 1000, total: 1000, tax_total: 0, discount_total: 0 }],
  tax_total: 0,
  discount_total: 0,
};
const displayed = { id: draft.id, totalMinorUnits: 100000, currencyCode: 'ils', cart: draft };
const uid = '12345678901234567890123';
const original = { amount: 600, captured_amount: 600, refunded_amount: 0, currency_code: 'ils' };
// Order void only accepts a fully paid, single-card order. Test this separately from the split.
const order = {
  id: 'test_order',
  status: 'completed',
  currency_code: 'ils',
  payment_status: 'captured',
  metadata: { caspit_uid: uid },
  total: 600,
  summary: { paid_total: 600, refunded_total: 0, pending_difference: 0 },
  credit_lines: [],
  payment_collections: [
    {
      ...original,
      id: 'collection',
      status: 'completed',
      payments: [{ ...original, id: 'pay', provider_id: 'test', data: { caspit_uid: uid } }],
    },
  ],
} as unknown as AdminOrder;

function terminal() {
  return {
    charge: jest.fn().mockResolvedValue({ success: true, uid }),
    getStatus: jest.fn().mockResolvedValue({ success: false }),
    cancel: jest.fn().mockRejectedValue(new Error('simulated timeout')),
    record: jest.fn(),
    cash: jest.fn(),
  };
}

function storage() {
  const data = new Map<string, string>();
  return {
    get: async (key: string) => data.get(key) ?? null,
    set: async (key: string, value: string) => {
      data.set(key, value);
    },
    delete: async (key: string) => {
      data.delete(key);
    },
  };
}

// Reboot retains the device store and loses JS state. Register B has its own
// store and module instances. Both see the same unchanged server snapshot.
function boot(store: ReturnType<typeof storage>, provider: ReturnType<typeof terminal>, name: string) {
  let modules!: {
    attempts: typeof import('../utils/payment/attempts');
    checkout: typeof import('../utils/payment/order-completion');
    orders: typeof import('../utils/payment/order-void');
    price: typeof import('../utils/payment/tender-total');
  };
  jest.isolateModules(() => {
    modules = {
      attempts: require('../utils/payment/attempts'),
      checkout: require('../utils/payment/order-completion'),
      orders: require('../utils/payment/order-void'),
      price: require('../utils/payment/tender-total'),
    };
  });
  const { attempts, checkout, orders, price } = modules;
  function reserve(sale: string, kind: string, amount: number, id: string, original?: string) {
    if (!gate) return;
    const revision = gate.current('test', sale).revision;
    if (!gate.claim({ tenant: 'test', sale, id, kind, amount, original, revision })) {
      throw new checkout.OrderReconciliationRequired();
    }
  }
  let sequence = 0;
  const journal = attempts.attemptGuard(store, provider, () => name + ++sequence);
  const marker = {
    isPending: async () => (await store.get(draft.id)) !== null,
    markPending: async () => store.set(draft.id, 'pending'),
    clear: async () => store.delete(draft.id),
  };
  type Line = { method: 'cash' | 'card'; amount: number; caspit_uid?: string };
  let lines: Line[] = [];
  const guard = () => journal.guardMarker(draft.id, marker, lines);
  return {
    async pay(method: 'cash' | 'card') {
      await checkout.applyTenderChange(draft.id, guard(), lines, async (commit) => {
        const check = await price.checkTenderDraft(
          displayed,
          async () => draft,
          () => true,
        );
        if (check !== 'ready') throw new Error('Invalid fixture');
        if (method === 'cash') {
          reserve(draft.id, 'cash', 40000, name + '-cash');
          commit(() => {
            provider.cash();
            lines = [...lines, { method, amount: 40000 }];
          });
          gate?.resolve('test', draft.id, name + '-cash', 'approved');
          return;
        }
        const requestId = name + (sequence + 1);
        reserve(draft.id, 'card', 60000, requestId);
        await checkout.chargeDraftCard(
          marker,
          async () => {
            const response = await journal.tender(draft.id, [], 60000, 'card');
            gate?.resolve('test', draft.id, requestId, response.success && response.uid ? 'approved' : 'unknown');
            return response;
          },
          (result) =>
            commit(() => {
              lines = [...lines, { method, amount: 60000, caspit_uid: result.uid }];
            }),
        );
      });
    },
    async voidDraft() {
      await checkout.applyTenderChange(draft.id, guard(), lines, async (commit) => {
        await checkout.voidDraftCard(
          marker,
          () => {
            reserve(draft.id, 'void', 60000, name + '-draft-void', name + '1');
            return provider.cancel(uid);
          },
          () =>
            commit(() => {
              lines = lines.slice(0, 1);
            }),
        );
      });
    },
    async voidOrder() {
      const charge = orders.originalCharge(order);
      if (!charge) throw new Error('Invalid order');
      return orders.voidOriginalCharge(charge, {
        retrieve: async () => order,
        voidCharge: (request) => {
          reserve(order.id, 'void', 60000, name + '-void', request.originalUid);
          return provider.cancel(request);
        },
        record: provider.record,
      });
    },
  };
}

for (const failure of ['charge', 'draft void']) {
  for (const destination of ['restart A', 'register B']) {
    for (const method of ['cash', 'card'] as const) {
      test(failure + ' timeout / ' + destination + ' / block ' + method, async () => {
        const provider = terminal();
        const local = storage();
        const a = boot(local, provider, 'A');
        await a.pay('cash');
        if (failure === 'charge') {
          provider.charge.mockRejectedValueOnce(new Error('simulated timeout'));
          await expect(a.pay('card')).rejects.toMatchObject({ name: 'OrderReconciliationRequired' });
          expect(provider.getStatus).toHaveBeenCalledWith('A1');
        } else {
          await a.pay('card');
          await expect(a.voidDraft()).rejects.toMatchObject({ name: 'OrderReconciliationRequired' });
          expect(provider.cancel).toHaveBeenCalledTimes(1);
        }
        expect(provider.charge).toHaveBeenCalledTimes(1);
        expect(provider.cash).toHaveBeenCalledTimes(1);
        const next = boot(destination === 'restart A' ? local : storage(), provider, 'B');
        const result = await next.pay(method).then(
          () => 'accepted',
          (e) => e.name,
        );
        expect({
          result,
          charges: provider.charge.mock.calls.length,
          cashEntries: provider.cash.mock.calls.length,
        }).toEqual({ result: 'OrderReconciliationRequired', charges: 1, cashEntries: 1 });
      });
    }
  }
}

test.each(['session A', 'restart A', 'register B'])(
  'order void timeout / %s / block cancellation',
  async (destination) => {
    const provider = terminal();
    const local = storage();
    const a = boot(local, provider, 'A');
    await expect(a.voidOrder()).rejects.toThrow('Cancellation unconfirmed');
    expect(provider.cancel).toHaveBeenCalledTimes(1);
    const next = destination === 'session A' ? a : boot(destination === 'restart A' ? local : storage(), provider, 'B');
    await expect(next.voidOrder()).rejects.toThrow();
    expect(provider.record).not.toHaveBeenCalled();
    expect(provider.cancel).toHaveBeenCalledTimes(1);
  },
);
