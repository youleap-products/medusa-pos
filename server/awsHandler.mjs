// Invoked only through signed AWS Invoke. No URL, request forwarding or provider writes.
import { checkArgentoHealth, parseArgentoSecret } from './argento.mjs';
import { createMedusaReader } from './medusa.mjs';
import { hypSecret, rivhitSecret } from './providerSecrets.mjs';
import { checkRivhitConnection } from './rivhit.mjs';
import { createHypInquiry } from './hyp.mjs';

const exact = (obj,keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
const id = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(v);
const positive = n => Number.isSafeInteger(n) && n > 0;
const invalid = () => ({ok:false,code:'INVALID_REQUEST'});

export function makeHandler({readSecret,claims,fetchImpl=fetch}) {
  return async function handler(event) {
    const action = event?.action;
    try {
      if (action === 'health' && exact(event,['action'])) {
        const {ok} = await checkArgentoHealth({fetchImpl});
        return {ok,service:'argento',check:'reachability-only'};
      }
      if (action === 'storage' && exact(event,['action'])) {
        await claims.status({branchId:'internal',draftId:'connectivity'});
        return {ok:true,check:'consistent-read'};
      }
      if (action === 'rivhit' && exact(event,['action'])) {
        const cfg = rivhitSecret(JSON.parse(await readSecret('RIVHIT')));
        const result = await checkRivhitConnection({apiToken:cfg.RIVHIT_TEST_API_TOKEN,fetchImpl});
        return {ok:result.documentTypes.some(t=>t.accounting && t.invoiceReceipt),check:'document-types'};
      }
      if (action === 'hyp' && exact(event,['action'])) {
        const data = JSON.parse(await readSecret('HYP'));
        const cfg = hypSecret(data);
        const inquiry = createHypInquiry({...data,fetchImpl});
        const result = await inquiry({cgUid:cfg.HYP_TEST_CG_UID,tranId:cfg.HYP_TEST_TRAN_ID,
          amountAgorot:Number(cfg.HYP_TEST_AMOUNT_AGOROT)});
        return {ok:result.status === 'observed',check:'reference-only'};
      }
      if (action === 'medusa' && exact(event,['action'])) {
        const cfg = parseArgentoSecret(await readSecret('MEDUSA'));
        const reader = createMedusaReader({...cfg,fetchImpl});
        await reader.checkLocation();
        return {ok:true,check:'branch-channel-location'};
      }
      if (!['verify','claim','status'].includes(action)) return invalid();
      const draft = event.draft;
      if (!exact(event,action === 'claim' ? ['action','draft','attempt'] : ['action','draft']) ||
        !exact(draft,['draftId','totalAgorot','currency','customerId','lines']) ||
        !id(draft.draftId) || draft.currency !== 'ILS' || !positive(draft.totalAgorot) ||
        !(draft.customerId === null || id(draft.customerId)) || !Array.isArray(draft.lines) ||
        !draft.lines.length || draft.lines.length > 500 ||
        draft.lines.some(l=>!exact(l,['id','quantity','unitAgorot']) || !id(l.id) ||
          !positive(l.quantity) || !Number.isSafeInteger(l.unitAgorot) || l.unitAgorot < 0)) return invalid();
      if (action === 'claim' && !exact(event.attempt,['registerId','attemptId','amountAgorot','method'])) return invalid();
      const cfg = parseArgentoSecret(await readSecret('MEDUSA'));
      const source = await createMedusaReader({...cfg,fetchImpl}).verifyDraft({...draft,branchId:cfg.branchId});
      const {branchId,draftId,totalAgorot} = source;
      if (action === 'claim') return await claims.claim({...event.attempt,branchId,draftId,totalAgorot});
      const state = await claims.status({branchId,draftId});
      if (action === 'status') return state;
      if (state.blocked) return {verified:false,code:'CLAIM_BLOCKED'};
      return {verified:true,branchId,draftId,totalAgorot};
    } catch (err) {
      const allowed = ['INVALID_REQUEST','LEDGER_UNAVAILABLE','CLAIM_BLOCKED','MEDUSA_SCOPE','MEDUSA_AUTH',
        'MEDUSA_FORBIDDEN','MEDUSA_UNAVAILABLE','MEDUSA_TOTAL_CHANGED','MEDUSA_LINES_CHANGED','MEDUSA_CUSTOMER_CHANGED',
        'RIVHIT_AUTH_FAILED','SECRET_PENDING','ARGENTO_CONFIG'];
      return {ok:false,code:allowed.includes(err?.code) ? err.code : 'UNVERIFIED'};
    }
  };
}
