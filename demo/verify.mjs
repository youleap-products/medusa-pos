// Run inside the isolated demo host from /opt/pos/store:
// node --no-warnings --experimental-strip-types ../demo/verify.mjs
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { verifyStagingDraft } from '../utils/payment/stagingClient.ts';

function distinct(rows, key) {
  return rows.every(r => typeof r?.[key] === 'string' && r[key].length > 0) &&
    new Set(rows.map(r => r[key])).size === rows.length;
}

export async function verifyDemo(branches, lanes) {
  if (process.env.NODE_ENV !== 'test' || !Array.isArray(branches) || !Array.isArray(lanes) ||
      branches.length !== 3 || lanes.length !== 3 ||
      !['branchId','salesChannelId','locationId','draftId'].every(k => distinct(branches,k)) ||
      !['id','token'].every(k => distinct(lanes,k)) ||
      branches.some(b => b.currency !== 'ILS' || b.totalAgorot !== 100000 ||
        b.lines?.length !== 1 || b.lines[0]?.quantity !== 1 || b.lines[0]?.unitAgorot !== 100000))
    return {ok:false,check:'manifest'};

  const results = [];
  for (const [i,draft] of branches.entries()) {
    const baseUrl = 'http://127.0.0.1:' + (8787+i);
    const token = lanes[i].token;
    // Check the actual HTTP outcome. Connection loss alone must never pass a negative test.
    async function probe(body, bearer, expected) {
      let status = 0;
      try {
        const reply = await verifyStagingDraft({
          baseUrl, bearer, fetchImpl: async (url,options) => {
            if (url !== baseUrl + '/v1/verify' || options.method !== 'POST' || options.redirect !== 'error')
              throw Error('unexpected endpoint');
            const response = await fetch(url, options);
            status = response.status;
            return response;
          },
        }, body);
        return expected === 200 && status === 200 && reply.branchId === draft.branchId;
      } catch {
        return expected !== 200 && status === expected;
      }
    }
    const next = (i+1) % lanes.length;
    results.push({
      port:8787+i,
      verified:await probe(draft,token,200),
      amountBlocked:await probe({...draft,totalAgorot:draft.totalAgorot+1},token,409),
      registerBlocked:await probe(draft,lanes[next].token,401),
      otherBranchBlocked:await probe(branches[next],token,409),
    });
  }
  const ok = results.every(r => r.verified && r.amountBlocked && r.registerBlocked && r.otherBranchBlocked);
  return {ok,results};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.NODE_ENV = 'test';
  let report;
  try {
    const { branches } = JSON.parse(await readFile('demo-drafts.json','utf8'));
    const lanes = JSON.parse(await readFile('../lanes.json','utf8'));
    report = await verifyDemo(branches, lanes);
  } catch {
    report = {ok:false,check:'demo-input'};
  }
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
}
