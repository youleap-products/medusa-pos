import { readFile } from 'node:fs/promises';
import { createMedusaReader } from '../server/medusa.mjs';

const origin = 'http://127.0.0.1:9000';
const key = await readFile('../.pos-admin','utf8');
if (!/^sk_[a-f0-9]{64}$/.test(key)) throw Error('INVALID_STORE_KEY');

export function demoReader(b) {
  return createMedusaReader({
    ...b, baseUrl:origin, token:'local-only',
    fetchImpl: (url, init) => {
      if (url.origin !== origin || init.method !== 'GET' ||
          !/^\/admin\/(stock-locations|draft-orders)\/[a-zA-Z0-9_-]+$/.test(url.pathname))
        throw Error('UNEXPECTED_DEMO_REQUEST');
      return fetch(url,{...init,redirect:'error',headers:{
        Accept:'application/json',Authorization:'Basic '+Buffer.from(key+':').toString('base64'),
      }});
    },
  });
}
