// Admin JWT and the branch/channel/location binding are trusted server configuration.
// No Medusa fields are written. Verification is a point-in-time read, not a payment lock.
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id);
function requireValue(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

function agorot(value) {
  const amount = Math.round(value * 100);
  requireValue(typeof value === 'number' && value >= 0 && Number.isSafeInteger(amount) &&
    amount / 100 === value, 'MEDUSA_INVALID_AMOUNT');
  return amount;
}

function normalizeLines(items) {
  requireValue(Array.isArray(items) && items.length, 'MEDUSA_INVALID_ITEMS');
  const seen = new Set();
  return items.map(item => {
    requireValue(validId(item?.id) && !seen.has(item.id) &&
      Number.isSafeInteger(item.quantity) && item.quantity > 0, 'MEDUSA_INVALID_ITEMS');
    seen.add(item.id);
    return { id: item.id, quantity: item.quantity, unitAgorot: agorot(item.unit_price) };
  });
}

export function createMedusaReader({ baseUrl, token, branchId, salesChannelId, locationId, fetchImpl = fetch }) {
  requireValue([branchId, salesChannelId, locationId].every(validId) &&
    typeof token === 'string' && token.length && !/\s/.test(token) && URL.canParse(baseUrl), 'MEDUSA_CONFIG');
  const base = new URL(baseUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  requireValue(loopback || (base.hostname.endsWith('.invalid') && fetchImpl !== globalThis.fetch), 'MEDUSA_CONFIG');
  requireValue((base.protocol === 'https:' || (loopback && base.protocol === 'http:')) &&
    !base.username && !base.password && !base.search && !base.hash, 'MEDUSA_CONFIG');
  base.pathname = base.pathname.replace(/\/*$/, '/');

  async function get(path, fields) {
    const url = new URL('admin/' + path, base);
    url.searchParams.set('fields', fields);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      });
    } catch {
      requireValue(false, 'MEDUSA_UNAVAILABLE');
    }
    if (!response.ok) {
      const code = ({ 401: 'MEDUSA_AUTH', 403: 'MEDUSA_FORBIDDEN', 404: 'MEDUSA_NOT_FOUND' })[response.status];
      requireValue(false, code ?? 'MEDUSA_UNAVAILABLE');
    }
    try {
      return await response.json();
    } catch {
      requireValue(false, 'MEDUSA_INVALID_RESPONSE');
    }
  }

  async function checkLocation() {
    const location = (await get('stock-locations/' + locationId,
      'id,sales_channels.id,sales_channels.is_disabled'))?.stock_location;
    requireValue(location?.id === locationId && Array.isArray(location.sales_channels) &&
      location.sales_channels.some(c => c?.id === salesChannelId && c.is_disabled === false), 'MEDUSA_SCOPE');
    return true;
  }

  async function read(request, draft) {
    const id = draft ? request?.draftId : request?.orderId;
    requireValue(validId(id), 'MEDUSA_INVALID_ID');
    requireValue(request.branchId === branchId &&
      (request.locationId === undefined || request.locationId === locationId) &&
      (request.salesChannelId === undefined || request.salesChannelId === salesChannelId), 'MEDUSA_SCOPE');
    await checkLocation();
    const source = draft
      ? (await get('draft-orders/' + id,
        'id,status,total,currency_code,sales_channel_id,customer_id,items.id,items.unit_price,items.quantity'))?.draft_order
      : (await get('orders/' + id, 'id,status,total,currency_code,sales_channel_id,payment_status'))?.order;
    requireValue(source?.id === id && source.sales_channel_id === salesChannelId, 'MEDUSA_SCOPE');
    requireValue(typeof source.currency_code === 'string' && source.currency_code.toUpperCase() === 'ILS',
      'MEDUSA_CURRENCY');
    return { source, summary: { branchId, salesChannelId, locationId, currency: 'ILS', totalAgorot: agorot(source.total) } };
  }

  async function verifyDraft(request) {
    const { source, summary } = await read(request, true);
    requireValue(source.status === 'draft', 'MEDUSA_DRAFT_CLOSED');
    requireValue(typeof request.currency === 'string' && request.currency.toUpperCase() === 'ILS', 'MEDUSA_CURRENCY');
    requireValue(summary.totalAgorot > 0 && request.totalAgorot === summary.totalAgorot, 'MEDUSA_TOTAL_CHANGED');
    const customerId = source.customer_id;
    requireValue((validId(customerId) || customerId === null) &&
      (request.customerId === undefined || request.customerId === customerId), 'MEDUSA_CUSTOMER_CHANGED');
    const lines = normalizeLines(source.items);
    if (request.lines !== undefined) {
      const expected = request.lines;
      const byId = new Map(lines.map(line => [line.id, line]));
      requireValue(Array.isArray(expected) && expected.length === lines.length && expected.every(line => {
        const fresh = byId.get(line?.id);
        return fresh && byId.delete(line.id) && fresh.quantity === line.quantity && fresh.unitAgorot === line.unitAgorot;
      }) && !byId.size, 'MEDUSA_LINES_CHANGED');
    }
    return { draftId: source.id, ...summary, customerId, lines };
  }

  // An order status cannot prove that an individual charge or void succeeded.
  async function readOrder(request) {
    const { source, summary } = await read(request, false);
    requireValue(typeof source.status === 'string' && source.status && source.status !== 'draft' &&
      typeof source.payment_status === 'string' && source.payment_status, 'MEDUSA_INVALID_ORDER');
    return { orderId: source.id, ...summary, status: source.status, paymentStatus: source.payment_status };
  }

  return { verifyDraft, readOrder, checkLocation };
}
