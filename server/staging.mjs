// Configuration comes only from a trusted staging secret store. Never load .env
// from the working tree or pass account identifiers in command-line arguments.
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { createGateway } from './gateway.mjs';
import { createMedusaReader } from './medusa.mjs';
import { createHypInquiry } from './hyp.mjs';
import { checkRivhitConnection } from './rivhit.mjs';

function requireSandbox(env) {
  if (env.POS_MODE !== 'sandbox') throw Error('SANDBOX_REQUIRED');
}
function medusa(env, fetchImpl) {
  requireSandbox(env);
  return createMedusaReader({
    baseUrl: env.MEDUSA_TEST_URL, token: env.MEDUSA_TEST_JWT,
    branchId: env.POS_BRANCH, salesChannelId: env.POS_CHANNEL, locationId: env.POS_LOCATION, fetchImpl,
  });
}
export function stagingServer(env) {
  const reader = medusa(env);
  if (!isAbsolute(env.POS_DB_FILE || '')) throw Error('LOCAL_DB_REQUIRED');
  return createGateway({ filename: env.POS_DB_FILE, branchId: env.POS_BRANCH,
    registers: JSON.parse(env.POS_REGISTERS_JSON || '[]'), reader });
}

// The three probes are independent. A missing service never counts as a pass.
// Do not print raw errors, URLs, provider identifiers, order fields or passwords.
export async function checkServices(env, fetchImpl = fetch) {
  requireSandbox(env);
  async function check(keys, run) {
    const missing = keys.filter(key => !env[key]?.trim());
    if (missing.length) return { status:'missing', missing };
    try { return await run(); } catch { return {status:'unverified'}; }
  }
  const [draft, hyp, rivhit] = await Promise.all([
    check(['MEDUSA_TEST_URL','MEDUSA_TEST_JWT','POS_BRANCH','POS_CHANNEL','POS_LOCATION',
      'POS_TEST_DRAFT_ID','POS_TEST_TOTAL_AGOROT'], async () => {
      await medusa(env, fetchImpl).verifyDraft({draftId:env.POS_TEST_DRAFT_ID,
        branchId:env.POS_BRANCH, totalAgorot:Number(env.POS_TEST_TOTAL_AGOROT), currency:'ILS'});
      return {status:'verified', check:'draft-total-and-scope'};
    }),
    check(['HYP_UAT_URL','HYP_TEST_TERMINAL','HYP_TEST_USER','HYP_TEST_PASSWORD',
      'HYP_TEST_CG_UID','HYP_TEST_TRAN_ID','HYP_TEST_AMOUNT_AGOROT'], async () => {
      const inquire = createHypInquiry({environment:'sandbox',sandboxUrl:env.HYP_UAT_URL,
        terminalNumber:env.HYP_TEST_TERMINAL,username:env.HYP_TEST_USER,password:env.HYP_TEST_PASSWORD,fetchImpl});
      const result = await inquire({cgUid:env.HYP_TEST_CG_UID,tranId:env.HYP_TEST_TRAN_ID,
        amountAgorot:Number(env.HYP_TEST_AMOUNT_AGOROT)});
      return result.status === 'observed' ? {status:'verified',check:'inquiry-only'} : {status:'unverified'};
    }),
    check(['RIVHIT_TEST_API_TOKEN','RIVHIT_TEST_ACCOUNT_CONFIRMED'], async () => {
      if (env.RIVHIT_TEST_ACCOUNT_CONFIRMED !== 'yes') throw Error();
      const result = await checkRivhitConnection({apiToken:env.RIVHIT_TEST_API_TOKEN,fetchImpl});
      if (!result.documentTypes.some(t => t.accounting && t.invoiceReceipt)) throw Error();
      return {status:'verified',check:'invoice-receipt-type-available'};
    }),
  ]);
  return {medusa:draft,hyp,rivhit};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'check') {
      const checks = await checkServices(process.env);
      console.log(JSON.stringify(checks));
      if (!Object.values(checks).every(c => c.status === 'verified')) process.exitCode = 1;
    } else if (process.argv[2] === 'serve') {
      process.umask(0o077);
      const server = stagingServer(process.env);
      server.once('error', () => { console.error('Staging listener unavailable'); process.exitCode = 1; });
      server.listen(8787, '127.0.0.1', () => console.log('Staging verification listening on loopback'));
      for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => server.close());
    } else throw Error();
  } catch {
    console.error('Check staging-only configuration and command (check or serve)');
    process.exitCode = 1;
  }
}
