// Run as a child of the isolated Medusa demo only. No credentials in arguments or stdout.
import { readFile } from 'node:fs/promises';
import { verifyStagingDraft } from '../utils/payment/stagingClient.ts';
if (process.env.NODE_ENV !== 'test' || process.env.POS_DEMO_CYCLE !== 'yes') throw Error('DEMO_ONLY');
const [draftId,customerId,id] = process.argv.slice(2);
const [register] = JSON.parse(await readFile('../lanes.json','utf8'));
if (register.id !== 'demo-north') throw Error('DEMO_REGISTER_MISMATCH');
const verified = await verifyStagingDraft({
  baseUrl:'http://127.0.0.1:8787', bearer:register.token,
}, {
  draftId, customerId, currency:'ILS', totalAgorot:100000,
  lines:[{id, quantity:1, unitAgorot:100000}],
});
if (!verified.verified || verified.branchId!=='north') throw Error('DEMO_CHECKOUT_BLOCKED');
