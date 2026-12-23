// Allow only the three synthetic SKUs shared by the register and the demo store.
const prices = new Map([['item-1',100000],['item-2',14990],['item-3',17990]]);

function exact(value: unknown, fields: string[]): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key=>Object.hasOwn(value,key));
}

export function parseRegisterCart(input: unknown) {
  if (!exact(input,['customerId','lines','totalAgorot','cashAgorot','cardAgorot']) ||
      typeof input.customerId !== 'string' || !/^customer-([1-9][0-9]?|100)$/.test(input.customerId) ||
      !Array.isArray(input.lines) || !input.lines.length || input.lines.length>prices.size)
    throw Error('INVALID_REGISTER_CART');
  const seen = new Set<string>();
  const lines = Array.from(input.lines, (line: unknown) => {
    if (!exact(line,['id','quantity','unitAgorot']) || typeof line.id !== 'string' ||
        seen.has(line.id) || (line.quantity !== 1 && line.quantity !== 2))
      throw Error('INVALID_REGISTER_LINE');
    const unitAgorot = prices.get(line.id);
    if (unitAgorot === undefined || line.unitAgorot !== unitAgorot) throw Error('INVALID_REGISTER_PRICE');
    seen.add(line.id);
    return {id:line.id,quantity:line.quantity,unitAgorot};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const totalAgorot = lines.reduce((sum,line)=>sum+line.quantity*line.unitAgorot,0);
  if (input.totalAgorot !== totalAgorot) throw Error('INVALID_REGISTER_TOTAL');
  const {cashAgorot,cardAgorot} = input;
  if (typeof cashAgorot !== 'number' || !Number.isSafeInteger(cashAgorot) || cashAgorot < 0 ||
      typeof cardAgorot !== 'number' || !Number.isSafeInteger(cardAgorot) || cardAgorot < 0 ||
      cashAgorot + cardAgorot !== totalAgorot)
    throw Error('INVALID_REGISTER_TENDER');
  // Preserve the allocation on the order while Medusa records a single manual capture.
  return {customerId:input.customerId,lines,totalAgorot,cashAgorot,cardAgorot};
}

export function validateRegisterPayment(cart: ReturnType<typeof parseRegisterCart>, payments: unknown) {
  const {totalAgorot} = parseRegisterCart(cart);
  const row: unknown = Array.isArray(payments) && payments.length === 1 ? payments[0] : null;
  if (!exact(row,['provider_id','currency_code','capturedAgorot','refundedAgorot']) ||
      row.provider_id !== 'pp_system_default' || row.currency_code !== 'ils' ||
      row.capturedAgorot !== totalAgorot || row.refundedAgorot !== 0)
    throw Error('INVALID_REGISTER_PAYMENT');
}
