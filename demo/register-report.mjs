import { createPilotShift } from '../utils/shifts/pilotShift.ts';
import { parseRegisterCart } from './register-cart.ts';

// Replay a single reconciled manual receipt with its original tender split. This preview neither authorizes
// a refund nor opens, updates or closes a persistent shift.
export function registerReport(receipt) {
  if (receipt?.state !== 'sold' || typeof receipt.orderId !== 'string' ||
      !/^order_[A-Za-z0-9_-]{1,128}$/.test(receipt.orderId))
    throw Error('INVALID_REGISTER_RECEIPT');
  const {customerId,lines,totalAgorot,cashAgorot,cardAgorot,orderId} = receipt;
  parseRegisterCart({customerId,lines,totalAgorot,cashAgorot,cardAgorot});
  const shift = createPilotShift({
    branchId:'north', registerId:'demo-north', operatorId:'cashier-demo',
    shiftId:'demo/'+orderId,
  });
  shift.open(0);
  shift.sale(orderId,cashAgorot,cardAgorot);
  const x = shift.x();
  if (x.kind !== 'X' || x.transactionCount !== 1 || x.cashSales !== cashAgorot || x.cardSales !== cardAgorot ||
      x.netSales !== totalAgorot || x.expectedCash !== cashAgorot)
    throw Error('UNBALANCED_REGISTER_REPORT');
  return {kind:x.kind, netAgorot:x.netSales, expectedCashAgorot:x.expectedCash, cardAgorot:x.cardSales};
}
