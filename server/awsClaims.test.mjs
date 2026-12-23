import test from 'node:test';
import assert from 'node:assert/strict';
import { createClaims } from './awsClaims.mjs';

class PutItemCommand { constructor(input) { this.input = input; } }
class GetItemCommand { constructor(input) { this.input = input; } }
const table = 'pos-staging';
const request = {branchId:'b1',draftId:'d1',registerId:'r1',attemptId:'a1',method:'card',
  amountAgorot:60000,totalAgorot:100000};
const open = send => createClaims({client:{send},table,PutItemCommand,GetItemCommand});
function fakeTable() {
  const rows = new Map();
  const calls = [];
  async function send(command) {
    const params = command.input;
    calls.push(params);
    assert.equal(params.TableName,table);
    if (command instanceof GetItemCommand) {
      assert.equal(params.ConsistentRead,true);
      return {Item:rows.get(params.Key.pk.S)};
    }
    assert.ok(command instanceof PutItemCommand);
    assert.equal(params.ConditionExpression,'attribute_not_exists(pk)');
    const {Item} = params;
    if (rows.has(Item.pk.S)) throw Object.assign(Error('private'),{name:'ConditionalCheckFailedException'});
    rows.set(Item.pk.S,Item);
    return {};
  }
  return {rows,send,calls};
}

test('only one of five competing registers obtains a claim and a reopened client sees the block', async () => {
  const {rows,send} = fakeTable();
  assert.deepEqual(await open(send).status(request),{blocked:false,status:'empty'});
  const attempts = Array.from({length:5},(_,i)=>({...request,registerId:'r'+i,attemptId:'attempt'+i,
    method:i%2 ? 'cash' : 'card'}));
  const results = await Promise.allSettled(attempts.map(r=>open(send).claim(r)));
  assert.equal(results.filter(r=>r.value?.acquired).length,1);
  assert.equal(results.filter(r=>r.reason?.code==='CLAIM_BLOCKED').length,4);
  const winner = attempts[results.findIndex(r=>r.value?.acquired)];
  assert.deepEqual(await open(send).status(request),{blocked:true,status:'pending'});
  assert.deepEqual(await open(send).claim(winner),{acquired:false,status:'pending'});
  assert.equal(rows.size,1);
  assert.deepEqual(Object.keys(rows.get('b1:d1')).sort(),
    ['amountAgorot','attemptId','createdAt','method','pk','registerId','status','totalAgorot']);
});

test('replays compare register, reference, method, amount and draft total; other drafts are independent', async () => {
  const {send} = fakeTable();
  const ledger = open(send);
  await ledger.claim(request);
  for (const change of [{method:'cash'},{amountAgorot:1},{totalAgorot:100001},{registerId:'r2'},{attemptId:'a2'}])
    await assert.rejects(ledger.claim({...request,...change}),{code:'CLAIM_BLOCKED'});
  for (const change of [{draftId:'d2'},{branchId:'b2'}]) {
    assert.equal((await ledger.claim({...request,...change})).acquired,true);
  }
});

test('an uncertain write cannot authorize a second dispatch; storage errors never leak', async () => {
  const {send} = fakeTable();
  const interrupted = open(async command => { await send(command); throw Error('private'); });
  await assert.rejects(interrupted.claim(request),{message:'LEDGER_UNAVAILABLE'});
  await assert.rejects(interrupted.status(request),{message:'LEDGER_UNAVAILABLE'});
  assert.equal((await open(send).claim(request)).acquired,false);
  for (const result of [null,{Item:null},{Item:{pk:{S:'b1:d1'}}}])
    await assert.rejects(open(async()=>result).status(request),{code:'LEDGER_UNAVAILABLE'});
});

test('invalid input cannot address storage or acquire a claim', async () => {
  const {send,calls} = fakeTable();
  const ledger = open(send);
  for (const change of [{branchId:'b:1'},{draftId:''},{registerId:null},{attemptId:' '},{method:'other'},
    {amountAgorot:0},{amountAgorot:100001},{totalAgorot:1.2},{totalAgorot:Number.MAX_SAFE_INTEGER+1}])
    await assert.rejects(ledger.claim({...request,...change}),{code:'INVALID_REQUEST'});
  await assert.rejects(ledger.status({draftId:'orphan'}),{code:'INVALID_REQUEST'});
  assert.equal(calls.length,0);
});
