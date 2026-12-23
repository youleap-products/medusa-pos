// Generate synthetic records only from the single reconciled north order.
// Full cancellations reverse any capture before delivery, outside shift sales.
import {parseRegisterCart} from './register-cart.ts';
import {validateRefund} from './register-refund.mjs';

function check(ok) {
  if (!ok) throw Error('REGISTER_DOCUMENT_MISMATCH');
}

const money = value=>Number.isSafeInteger(value) && value>=0;

export function registerDocuments({orderId,cart,completed=[],canceled,paid,report}) {
  check(typeof orderId==='string' && /^order_[a-zA-Z0-9_-]{1,128}$/.test(orderId));
  check(typeof canceled==='boolean' && typeof paid==='boolean' && Array.isArray(completed));
  check(canceled ? completed.length===0 : paid);
  check(report?.branchId==='north' && report.registerId==='demo-north' && report.operatorId==='cashier-north');
  check(report.kind==='X' || report.kind==='Z');
  const original=parseRegisterCart(cart);
  const base={synthetic:true,orderId};
  const prefix='demo/north/'+orderId+'/';
  const documents=[];
  let cashRefunds=0;
  let cardRefunds=0;
  if (canceled) {
    documents.push({...base,id:prefix+'cancel',kind:'cancel',stage:paid?'after-capture':'before-capture',
      cashAgorot:paid?original.cashAgorot:0,cardAgorot:paid?original.cardAgorot:0,
      totalAgorot:paid?original.totalAgorot:0,lines:original.lines});
  } else {
    const {cashAgorot,cardAgorot,totalAgorot,lines}=original;
    documents.push({...base,id:prefix+'sale',kind:'sale',cashAgorot,cardAgorot,totalAgorot,lines});
    const settled=[];
    for (const row of completed) {
      const {request,replay}=validateRefund(original,settled,row);
      check(!replay);
      settled.push(request);
      cashRefunds+=request.cashAgorot;
      cardRefunds+=request.cardAgorot;
      documents.push({...base,id:prefix+'refund/'+request.id,kind:'refund',requestId:request.id,
        itemId:request.itemId,quantity:request.quantity,condition:request.condition,
        cashAgorot:request.cashAgorot,cardAgorot:request.cardAgorot,
        totalAgorot:request.cashAgorot+request.cardAgorot});
    }
  }

  const cashSales=canceled?0:original.cashAgorot;
  const cardSales=canceled?0:original.cardAgorot;
  const netCashAgorot=cashSales-cashRefunds;
  const netCardAgorot=cardSales-cardRefunds;
  const netAgorot=netCashAgorot+netCardAgorot;
  check(report.transactionCount===(canceled?0:1) && report.creditSales===0 &&
    report.cashCollections===0 && report.cardCollections===0);
  check(report.cashSales===cashSales && report.cardSales===cardSales &&
    report.cashRefunds===cashRefunds && report.cardRefunds===cardRefunds &&
    report.netSales===netAgorot);

  const {opening,cashIn,cashOut,expectedCash,counted,variance,reason}=report;
  check([opening,cashIn,cashOut,expectedCash].every(money));
  // The cumulative sum can exceed Number.MAX_SAFE_INTEGER before subtracting withdrawals.
  check(BigInt(expectedCash)===BigInt(opening)+BigInt(netCashAgorot)+BigInt(cashIn)-BigInt(cashOut));
  const closed=report.kind==='Z';
  if (closed) {
    check(money(counted) && variance===counted-expectedCash);
    check(!variance || (typeof reason==='string' && reason.trim().length>0));
  } else {
    check(counted===undefined && variance===undefined);
  }
  return {documents,netAgorot,netCashAgorot,netCardAgorot,expectedCashAgorot:expectedCash,closed};
}
