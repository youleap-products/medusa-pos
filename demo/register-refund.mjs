// The caller obtains the cart and settled requests from the locked, reconciled
// order. The register never supplies a price, payment balance or settlement flag.
const fields = ['id','itemId','quantity','condition','cashAgorot','cardAgorot'];
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
const amount = n => Number.isSafeInteger(n) && n >= 0;
const exact = (obj,keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key=>Object.hasOwn(obj,key));

function remainingLines(cart) {
  if (!Array.isArray(cart?.lines) || !cart.lines.length ||
      !amount(cart.cashAgorot) || !amount(cart.cardAgorot))
    throw Error('INVALID_REFUND_CART');
  const lines = new Map();
  let total = 0;
  for (const line of cart.lines) {
    if (!exact(line,['id','quantity','unitAgorot']) || !validId(line.id) || lines.has(line.id) ||
        !amount(line.quantity) || !line.quantity || !amount(line.unitAgorot) || !line.unitAgorot)
      throw Error('INVALID_REFUND_CART');
    total += line.quantity * line.unitAgorot;
    lines.set(line.id,{...line});
  }
  if (!amount(total) || total !== cart.cashAgorot + cart.cardAgorot ||
      (Object.hasOwn(cart,'totalAgorot') && cart.totalAgorot !== total))
    throw Error('INVALID_REFUND_CART');
  return lines;
}

function check(request) {
  if (!exact(request,fields) || !validId(request.id) || !validId(request.itemId) ||
      !amount(request.quantity) || !request.quantity ||
      !['good','damaged'].includes(request.condition) ||
      !amount(request.cashAgorot) || !amount(request.cardAgorot))
    throw Error('INVALID_REFUND_REQUEST');
}

export function validateRefund(cart,completed,request) {
  const lines = remainingLines(cart);
  let {cashAgorot,cardAgorot} = cart;
  const settled = new Map();
  function consume(row) {
    const line = lines.get(row.itemId);
    if (!line) throw Error('INVALID_REFUND_REQUEST');
    // Damaged units consume the same refund entitlement as resellable ones.
    if (row.quantity > line.quantity || row.cashAgorot > cashAgorot || row.cardAgorot > cardAgorot)
      throw Error('REFUND_LIMIT');
    if (row.cashAgorot + row.cardAgorot !== row.quantity * line.unitAgorot)
      throw Error('INVALID_REFUND_REQUEST');
    line.quantity -= row.quantity;
    cashAgorot -= row.cashAgorot;
    cardAgorot -= row.cardAgorot;
  }

  // Check the full history even for a replay. A duplicate stored settlement is
  // an inconsistency, not an idempotent request.
  if (!Array.isArray(completed)) throw Error('INVALID_REFUND_HISTORY');
  for (const row of completed) {
    try {
      check(row);
      if (settled.has(row.id)) throw Error('DUPLICATE_SETTLEMENT');
      consume(row);
      settled.set(row.id,row);
    } catch (cause) {
      throw Error('INVALID_REFUND_HISTORY',{cause});
    }
  }
  check(request);
  const previous = settled.get(request.id);
  if (previous) {
    if (!fields.every(key=>previous[key] === request[key])) throw Error('REFUND_CONFLICT');
    return {replay:true,request:{...previous}};
  }
  consume(request);
  return {replay:false,request:{...request}};
}
