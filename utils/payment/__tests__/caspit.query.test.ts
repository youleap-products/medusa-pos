import { buildQueryXml } from '../providers/caspit/caspit-xml';
import { readChargeObservation, validQueryReference } from '../providers/caspit/caspit-query';
import { attemptGuard } from '../attempts';

const request = buildQueryXml('ref_1', {terminalId:'9999999',termNo:'001'});
const id = request.match(/<RequestId>(\d+)<\/RequestId>/)![1];
const header = '<Response><Command>012</Command><TerminalId>9999999</TerminalId><TermNo>001</TermNo>' +
  '<RequestId>' + id + '</RequestId><Xfield>ref_1</Xfield>';
const approved = header + '<ResultCode>0</ResultCode><EMV_Output><Command>1</Command>' +
  '<ResultCode>0</ResultCode><Status>0</Status><AshStatus>0</AshStatus><Mti>100</Mti>' +
  '<TranType>1</TranType><Currency>376</Currency><Amount>60000</Amount><Uid>observed1</Uid>' +
  '<ReceiptCustomer>omit-me</ReceiptCustomer></EMV_Output></Response>';
const missing = header + '<ResultCode>10049</ResultCode></Response>';
const review = {success:false,errorCode:'REVIEW'};

test('012 returns only evidence of the original charge without receipt data', () => {
  expect(readChargeObservation(request,approved,60000)).toEqual({success:true,uid:'observed1'});
  expect(readChargeObservation(request,approved)).toEqual(review);
  expect(readChargeObservation(request,approved,40000)).toEqual(review);
  for (const ref of ['', 'LAST', 'last', 'a'.repeat(20), '<ref>']) expect(validQueryReference(ref)).toBe(false);
});

test('a lookup cannot stand in for the inner record or a different station, request or transaction', () => {
  for (const field of ['9999999','<TermNo>001',id,'ref_1','<Command>012','<Command>1',
    '<Mti>100','<TranType>1','<Currency>376','<Status>0','<AshStatus>0','<ResultCode>0']) {
    expect(readChargeObservation(request,approved.replace(field,field+'9'),60000)).toEqual(review);
  }
  for (const xml of [missing,approved.slice(0,-1),approved + approved,
    approved.replace('<Uid>','<Uid>extra</Uid><Uid>'),
    approved.replace('<EMV_Output>','<EMV_Output><Xfield>ref_2</Xfield>'),
    approved.replace('<EMV_Output><Command>1</Command><ResultCode>0','<EMV_Output><Command>1</Command><ResultCode>1')])
    expect(readChargeObservation(request,xml,60000)).toEqual(review);
});

test('neither a missing record nor late matching evidence allows a second payment after reopening', async () => {
  const data = new Map<string,string>();
  const store = {get:async (k:string)=>data.get(k) ?? null,
    set:async (k:string,v:string)=>{data.set(k,v);},delete:async (k:string)=>{data.delete(k);}};
  let response = missing;
  const charge = jest.fn().mockRejectedValue(Error('timeout'));
  const open = () => attemptGuard(store,{charge,getStatus:async (ref,amount) =>
    readChargeObservation(request,response,amount)},()=>'ref_1');
  expect((await open().tender('draft',[],60000,'card')).success).toBe(false);
  await expect(open().tender('draft',[],60000,'cash')).rejects.toThrow();
  response = approved;
  await expect(open().tender('draft',[],60000,'card')).rejects.toThrow();
  expect(charge).toHaveBeenCalledTimes(1);
  expect(JSON.parse(data.get('pos.attempts.draft')!)).toEqual([{id:'ref_1',amount:60000,observedUid:'observed1'}]);
});
