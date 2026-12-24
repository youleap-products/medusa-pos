// Exercise the same store over HTTP, with a disposable ledger outside the branch ledgers.
// No terminal, order change, ledger resolution or provider call is available here.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../server/gateway.mjs';
import { demoReader } from './store-reader.mjs';

const {branches} = JSON.parse(await readFile('demo-drafts.json','utf8'));
assert.equal(branches.length,3);
for (const b of branches) {
  const {draftId,currency,totalAgorot,customerId,lines,branchId} = b;
  const draft = {draftId,currency,totalAgorot,customerId,lines};
  const registers = [1,2].map(n=>({id:'checkout-'+n,token:randomBytes(32).toString('hex')}));
  const dir = await mkdtemp(join(tmpdir(),'demo-race-'));
  const filename = join(dir,'claims.sqlite');
  let servers = [];
  async function start() {
    for (const register of registers) {
      const server = createGateway({filename,branchId,registers:[register],reader:demoReader(b)});
      servers.push(server);
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
    }
  }
  async function stop() {
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
    servers = [];
  }
  async function post(n, action, payload) {
    const res = await fetch('http://127.0.0.1:'+servers[n].address().port+'/v1/'+action,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+registers[n].token,'Content-Type':'application/json'},
      body:JSON.stringify(payload),
    });
    return {status:res.status,body:await res.json()};
  }
  const claim = n=>post(n,'claims',{draft,attemptId:'attempt-'+n,method:'card',amountAgorot:totalAgorot});
  try {
    await start();
    const replies = await Promise.all([claim(0),claim(1)]);
    const winner = replies.findIndex(r=>r.status===200 && r.body.acquired===true);
    assert.ok(winner>=0);
    const blocked = {status:409,body:{error:'CLAIM_BLOCKED'}};
    assert.deepEqual(replies[1-winner],blocked);
    await stop();
    await start();
    assert.deepEqual(await post(1-winner,'status',draft),{status:200,body:{status:'pending',blocked:true}});
    assert.deepEqual(await claim(winner),{status:200,body:{acquired:false,status:'pending'}});
    assert.deepEqual(await claim(1-winner),blocked);
    assert.deepEqual(await post(0,'verify',draft),blocked);
    console.log(branchId,'one claim, competing claim blocked, retry and reopen protected');
  } finally {
    await stop();
    await rm(dir,{recursive:true,force:true});
  }
}
