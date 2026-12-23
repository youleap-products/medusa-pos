import { createPilotShift } from '../utils/shifts/pilotShift.ts';
import { parseRegisterCart } from './register-cart.ts';

// Replay a single reconciled manual cash receipt. This preview neither authorizes
// a refund nor opens, updates or closes a persistent shift.
export function registerReport(receipt) {
  if (receipt?.state !== 'sold' || typeof receipt.orderId !== 'string' ||
      !/^order_[A-Za-z0-9_-]{1,128}$/.test(receipt.orderId))
    throw Error('INVALID_REGISTER_RECEIPT');
  const {customerId,lines,totalAgorot,orderId} = receipt;
  parseRegisterCart({customerId,lines,totalAgorot});
  const shift = createPilotShift({
    branchId:'north', registerId:'demo-north', operatorId:'cashier-demo',
    shiftId:'demo/'+orderId,
  });
  shift.open(0);
  shift.sale(orderId,totalAgorot,0);
  const x = shift.x();
  if (x.kind !== 'X' || x.transactionCount !== 1 || x.cashSales !== totalAgorot ||
      x.netSales !== totalAgorot || x.expectedCash !== totalAgorot)
    throw Error('UNBALANCED_REGISTER_REPORT');
  return {kind:x.kind, netAgorot:x.netSales, expectedCashAgorot:x.expectedCash};
}
