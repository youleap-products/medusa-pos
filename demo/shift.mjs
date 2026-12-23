// Derive a single training shift from the reconciled sale. This replay is
// independent of operator authentication and never authorizes a live refund.
import { createPilotShift } from '../utils/shifts/pilotShift.ts';
import { reconcileTender } from './tenders.ts';

export function shiftSummary(snapshot) {
  const invalid = () => { throw Error('INVALID_DEMO_SHIFT'); };
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) invalid();
  const {state, stock, orderId} = snapshot;
  if (state === 'ready') {
    if (stock !== 12 || Object.keys(snapshot).length !== 2) invalid();
    return null;
  }
  const returned = state === 'returned';
  if ((!returned && state !== 'sold') || stock !== (returned ? 12 : 11) ||
      typeof orderId !== 'string' || !/^order_[A-Za-z0-9_-]{1,128}$/.test(orderId)) invalid();

  const split = reconcileTender(snapshot, 100000, returned ? 100000 : 0);
  const manager = {id:'manager-demo', branchId:'north', role:'manager', canRefundCard:true};
  const shift = createPilotShift({
    branchId:'north', registerId:'demo-north', operatorId:'cashier-demo',
    shiftId:'training/'+orderId, approvers:[manager],
  });
  shift.open(0);
  shift.sale(orderId,split.cashAgorot,split.cardAgorot);
  if (returned) {
    const refund = {kind:'refund', id:'refund/'+orderId, saleId:orderId,
      cash:split.cashRefundAgorot, card:split.cardRefundAgorot};
    const grant = shift.approve(manager.id,refund,'החזרת פריט תקין');
    shift.refund(refund,grant);
    const event = shift.audit().at(-1);
    if (event.kind !== 'refund' || event.approverId !== manager.id ||
        event.approverId === event.operatorId || event.saleId !== orderId) invalid();
  }
  const report = returned ? shift.close(0) : shift.x();
  if (report.transactionCount !== 1 || report.netSales !== split.netAgorot ||
      report.expectedCash !== split.cashAgorot - split.cashRefundAgorot ||
      report.cashRefunds !== split.cashRefundAgorot || report.cardRefunds !== split.cardRefundAgorot ||
      (returned && report.variance !== 0)) invalid();
  return {kind:report.kind, netAgorot:report.netSales, expectedCashAgorot:report.expectedCash};
}
