// Only a server-side child process can authenticate the demo draft. No secrets in the web bundle.
import {readFile} from 'node:fs/promises';
import {verifyStagingDraft} from '../utils/payment/stagingClient.ts';
if (process.env.NODE_ENV!=='test' || process.env.POS_DEMO_CYCLE!=='yes') throw Error('DEMO_ONLY');
let body='';
for await (const chunk of process.stdin) {
  body+=chunk;
  if (body.length>4096) throw Error('INVALID_CART');
}
const [lane]=JSON.parse(await readFile('../lanes.json','utf8'));
if (lane.id!=='demo-north') throw Error('INVALID_LANE');
const result=await verifyStagingDraft({baseUrl:'http://127.0.0.1:8787',bearer:lane.token},JSON.parse(body));
if (!result.verified || result.branchId!=='north') throw Error('INVALID_DRAFT');
