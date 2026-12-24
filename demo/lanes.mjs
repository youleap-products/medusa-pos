import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createGateway } from '../server/gateway.mjs';
import { demoReader } from './store-reader.mjs';

const {branches} = JSON.parse(await readFile('demo-drafts.json','utf8'));
if (branches.map(b=>b.branchId).join(',') !== 'north,central,south') throw Error('INVALID_BRANCHES');
const credentials = '../lanes.json';
try {
  await writeFile(credentials, JSON.stringify(branches.map(b=>({
    id:'demo-'+b.branchId, token:randomBytes(32).toString('hex'),
  }))), {flag:'wx',mode:0o600});
} catch(e) { if (e.code !== 'EEXIST') throw e; }
const lanes = JSON.parse(await readFile(credentials,'utf8'));
if (lanes.length !== 3 || new Set(lanes.map(l=>l.token)).size !== 3 ||
    branches.some((b,i)=>lanes[i].id !== 'demo-'+b.branchId)) throw Error('INVALID_REGISTERS');

for (const [i,b] of branches.entries()) {
  const reader = demoReader(b);
  createGateway({filename:'../'+b.branchId+'.sqlite',branchId:b.branchId,registers:[lanes[i]],reader})
    .listen(8787+i,'127.0.0.1');
}
