// Staging only. One merchant and branch per DB. The TLS reverse proxy must bind
// this service to its private staging network. No provider dispatch or release API.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { openPilotLedger } from '../scripts/hyp/persistentLedger.mjs';

const id = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(x);
const positive = n => Number.isSafeInteger(n) && n > 0;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const validDraft = d => exact(d, ['draftId','currency','totalAgorot','customerId','lines']) &&
  id(d.draftId) && d.currency === 'ILS' && positive(d.totalAgorot) &&
  (d.customerId === null || id(d.customerId)) && Array.isArray(d.lines) &&
  d.lines.length > 0 && d.lines.length <= 500 &&
  d.lines.every(l => exact(l, ['id','quantity','unitAgorot']) && id(l.id) &&
    positive(l.quantity) && Number.isSafeInteger(l.unitAgorot) && l.unitAgorot >= 0) &&
  new Set(d.lines.map(l => l.id)).size === d.lines.length;

export function createGateway({filename, branchId, registers, reader, invoke}) {
  const remote = invoke !== undefined;
  const validBackend = remote
    ? typeof invoke === 'function' && !filename && !reader
    : filename && filename !== ':memory:' && typeof reader?.verifyDraft === 'function';
  if (!id(branchId) || !validBackend ||
    !Array.isArray(registers) || !registers.length ||
    registers.some(r => !id(r?.id) || typeof r.token !== 'string' || !/^[A-Za-z0-9_.-]{32,256}$/.test(r.token)) ||
    ['id','token'].some(key => new Set(registers.map(r => r[key])).size !== registers.length))
    throw Error('INVALID_STAGING_CONFIG');
  const ledger = remote ? null : openPilotLedger(filename);
  const auth = registers.map(r => ({ id:r.id, value:Buffer.from('Bearer ' + r.token) }));
  const server = createServer({requestTimeout:15000,headersTimeout:8000}, async (req,res) => {
    const send = (status, data) => {
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    };
    const fail = (status, error) => send(status, {error});
    try {
      if (req.method !== 'POST' || !['/v1/verify','/v1/claims','/v1/status'].includes(req.url))
        return fail(404,'NOT_FOUND');
      const header = Buffer.from(req.headers.authorization ?? '');
      const register = auth.find(r => r.value.length === header.length && timingSafeEqual(r.value, header));
      if (!register || req.headersDistinct.authorization?.length !== 1) return fail(401,'UNAUTHORIZED');
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return fail(415,'JSON_REQUIRED');
      let size = 0;
      const chunks = [];
      for await (const buf of req) {
        size += buf.length;
        if (size > 65536) return fail(413,'TOO_LARGE');
        chunks.push(buf);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return fail(400,'INVALID_JSON'); }
      const claim = req.url === '/v1/claims';
      const draft = claim ? input?.draft : input;
      if (!validDraft(draft) || (claim && (!exact(input,['draft','attemptId','method','amountAgorot']) ||
        !id(input.attemptId) || !['cash','card'].includes(input.method) || !positive(input.amountAgorot) ||
        input.amountAgorot > draft.totalAgorot))) return fail(400,'INVALID_REQUEST');
      if (remote) {
        // Only signed verification crosses this relay. No payment, claim or admin passthrough.
        if (req.url !== '/v1/verify') return fail(404,'NOT_FOUND');
        const result = await invoke({action:'verify',draft});
        if (!result?.verified || result.verified !== true || result.draftId !== draft.draftId ||
            result.totalAgorot !== draft.totalAgorot || result.branchId !== branchId)
          return fail(409,'DRAFT_NOT_VERIFIED');
        return send(200,{verified:true,branchId,draftId:draft.draftId,totalAgorot:draft.totalAgorot});
      }
      let source;
      try {
        source = await reader.verifyDraft({...draft,branchId});
      } catch (e) {
        return ['MEDUSA_UNAVAILABLE','MEDUSA_AUTH','MEDUSA_FORBIDDEN','MEDUSA_INVALID_RESPONSE'].includes(e?.code)
          ? fail(503,'SOURCE_UNAVAILABLE') : fail(409,'DRAFT_NOT_VERIFIED');
      }
      if (source?.branchId !== branchId || source.draftId !== draft.draftId ||
          source.totalAgorot !== draft.totalAgorot || source.currency !== 'ILS')
        return fail(409,'DRAFT_NOT_VERIFIED');
      const orderId = branchId + ':' + source.draftId;
      if (claim) {
        try {
          const { acquired, status } = ledger.begin({
            registerId: register.id, orderId, totalAgorot:source.totalAgorot,
            attemptId:input.attemptId, method:input.method, amountAgorot:input.amountAgorot,
          });
          return send(200, { acquired, status });
        } catch (e) {
          if (e?.code?.startsWith('ERR_SQLITE') && e.errcode !== 2067)
            return fail(503,'LEDGER_UNAVAILABLE');
          return fail(409,'CLAIM_BLOCKED');
        }
      }
      const {status, blockedBy} = ledger.snapshot(orderId);
      if (req.url === '/v1/status') return send(200,{status,blocked:Boolean(blockedBy)});
      if (blockedBy || status !== 'empty') return fail(409,'CLAIM_BLOCKED');
      return send(200,{verified:true,branchId,draftId:source.draftId,totalAgorot:source.totalAgorot});
    } catch {
      return fail(503,'STAGING_UNAVAILABLE');
    }
  });
  server.once('close', () => ledger?.close());
  return server;
}
