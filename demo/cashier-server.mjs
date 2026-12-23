import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const limit = 1024;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
const order = value => typeof value === 'string' && /^order_[A-Za-z0-9_-]{1,128}$/.test(value);
const amount = n => Number.isSafeInteger(n) && n >= 0;
const split = ({cashAgorot,cardAgorot}) =>
  amount(cashAgorot) && amount(cardAgorot) && cashAgorot + cardAgorot === 100000;

function parseAction(bytes,register,isShift) {
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const data = JSON.parse(text, (_,value,context) => {
    if (typeof value === 'number' && !/^\d+$/.test(context.source)) throw Error('INTEGER_REQUIRED');
    return value;
  });
  // Count every parsed key occurrence, including nested lines and
  // escaped spellings of duplicate keys that JSON.parse would silently overwrite.
  const strings = text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g);
  if (!data) return;
  const keys = Array.from(strings).filter(m=>m[1]).length;
  if (isShift) {
    if (keys!==Object.keys(data).length) return;
    if (['status','X'].includes(data.action) && exact(data,['action'])) return data;
    if (data.action==='open' && exact(data,['action','opening']) && amount(data.opening)) return data;
    if (data.action==='Z' && exact(data,['action','counted','reason']) && amount(data.counted) &&
        typeof data.reason==='string') return data;
    if (['in','out'].includes(data.action) && exact(data,['action','id','amount','reason']) &&
        amount(data.amount) && data.amount>0 && typeof data.reason==='string' && typeof data.id==='string') return data;
    return;
  }
  if (register && exact(data,['action','customerId','lines','totalAgorot','cashAgorot','cardAgorot']) && data.action==='sell' &&
      Array.isArray(data.lines) && keys===6+3*data.lines.length) {
    const {action,...cart}=data;
    return {action,...register.parse(cart)};
  }
  if (keys!==Object.keys(data).length) return;
  if (data.action === 'status' && exact(data,['action'])) return data;
  if (register) return;
  if (data.action === 'sell' && exact(data,['action','barcode','customer','cashAgorot','cardAgorot']) &&
      data.barcode === '729000100001' && data.customer === '0002' && split(data)) return data;
  if (data.action === 'return' && exact(data,['action','orderId','reason','approved']) &&
      order(data.orderId) && data.reason === 'החזרת פריט תקין' && data.approved === true) return data;
}

function publicState(result,input) {
  if (!result || !amount(result.stock)) throw Error('INVALID_STOCK');
  const {state,stock,orderId,cashAgorot,cardAgorot} = result;
  if (state === 'ready' && input.action === 'status') return {state,stock};
  if (state==='draft' && input.action==='status' && stock===12 && order(orderId) && split(result))
    return {state,stock,orderId,cashAgorot,cardAgorot};
  if (!['sold','returned'].includes(state) || !order(orderId) || !split(result) ||
      (input.action === 'return' && (state !== 'returned' || input.orderId !== orderId)) ||
      (input.action === 'sell' && (state !== 'sold' || input.cashAgorot !== cashAgorot ||
        input.cardAgorot !== cardAgorot))) throw Error('INVALID_RECEIPT');
  const receipt = {state,stock,orderId,cashAgorot,cardAgorot};
  if (result.summary) {
    const {kind,netAgorot,expectedCashAgorot} = result.summary;
    const open = state === 'sold';
    if (kind !== (open ? 'X' : 'Z') || netAgorot !== (open ? 100000 : 0) ||
        expectedCashAgorot !== (open ? cashAgorot : 0)) throw Error('INVALID_SHIFT');
    receipt.summary = {kind,netAgorot,expectedCashAgorot};
  }
  return receipt;
}

function registerState(result,input,register) {
  if (result?.state==='ready' && input.action==='status') return {state:'ready'};
  const incomplete=['draft','pending'].includes(result?.state) && input.action==='status';
  if ((!incomplete && result?.state!=='sold') || !order(result.orderId)) throw Error('INVALID_ORDER');
  const {customerId,totalAgorot,lines,cashAgorot,cardAgorot} = result;
  const cart=register.parse({customerId,totalAgorot,lines,cashAgorot,cardAgorot});
  if (input.action==='sell' && JSON.stringify({action:'sell',...cart})!==JSON.stringify(input))
    throw Error('WRONG_ORDER');
  return {state:result.state,orderId:result.orderId,...cart};
}

export function createCashierServer({run,register}) {
  if (typeof run !== 'function') throw Error('DEMO_RUNNER_REQUIRED');
  let busy = false;
  return createServer({requestTimeout:15000,headersTimeout:8000},async (req,res)=>{
    const send = (status,body,type='application/json')=>{
      res.writeHead(status,{
        'Content-Type':type+'; charset=utf-8',
        'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
        'Cross-Origin-Resource-Policy':'same-origin',
        'X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer',
      });
      res.end(body);
    };
    const fail = (status,error)=>send(status,JSON.stringify({error}));
    const header = name => req.headersDistinct[name]?.length === 1 ? req.headers[name] : undefined;
    try {
      const host = '127.0.0.1:'+req.socket.localPort;
      if (req.socket.localAddress !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1' ||
          header('host') !== host) return fail(403,'LOCAL_ONLY');
      if (register && req.method==='GET' && req.url==='/')
        return send(200,'<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>You POS · קופת דמו</title><style>body{margin:0}#root{height:100dvh;display:flex}</style><div id="root"></div><script src="/register.js"></script></html>','text/html');
      if (register && req.method==='GET' && req.url==='/register.js')
        return send(200,register.bundle,'text/javascript');
      if (!register && req.method === 'GET' && (req.url === '/' || req.url === '/cashier.js')) {
        const html = req.url === '/';
        const data = await readFile(new URL(html ? 'cashier.html' : 'cashier.js',import.meta.url));
        return send(200,data,html ? 'text/html' : 'text/javascript');
      }
      const isShift=!!register?.auth && req.url==='/shift';
      if (req.method !== 'POST' || (!isShift && req.url !== (register ? '/register' : '/cashier'))) return fail(404,'NOT_FOUND');
      if (header('origin') !== 'http://'+host || header('x-pos-demo') !== 'cashier')
        return fail(403,'ORIGIN_REQUIRED');
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(header('content-type') ?? '') ||
          req.headers['content-encoding']) return fail(415,'JSON_REQUIRED');
      if (+header('content-length') > limit) return fail(413,'TOO_LARGE');
      const chunks = [];
      let length = 0;
      for await (const bytes of req) {
        length += bytes.length;
        if (length > limit) return fail(413,'TOO_LARGE');
        chunks.push(bytes);
      }
      let input;
      try { input = parseAction(Buffer.concat(chunks),register,isShift); }
      catch { return fail(400,'INVALID_ACTION'); }
      if (!input) return fail(400,'INVALID_ACTION');
      if (register?.auth) {
        register.auth.cashier(header('x-cashier-pin'));
        if (isShift && ['in','out'].includes(input.action)) {
          input.approverId=register.auth.manager(header('x-manager-pin'));
        }
      }
      if (busy) return fail(409,'BUSY');
      busy = true;
      try {
        if (isShift) return send(200,JSON.stringify(await register.shift(input)));
        const result = await run(input);
        return send(200,JSON.stringify(register ? registerState(result,input,register) : publicState(result,input)));
      } finally { busy = false; }
    } catch (error) {
      if (register && error?.message==='SHIFT_ACCESS_DENIED') return fail(403,'SHIFT_ACCESS_DENIED');
      if (register && error?.message==='SHIFT_CONFLICT') return fail(409,'SHIFT_CONFLICT');
      if (register && error?.message==='DEMO_CYCLE_BUSY') return fail(409,'BUSY');
      if (register && error?.message==='REGISTER_CART_CONFLICT') return fail(409,'REGISTER_CART_CONFLICT');
      return fail(503,'DEMO_UNAVAILABLE');
    }
  });
}
