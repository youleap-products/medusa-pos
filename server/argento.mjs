import { createMedusaReader } from './medusa.mjs';

const baseUrl = 'https://argento-rms.youleap.com';
const healthUrl = baseUrl + '/health';
const keys = ['environment', 'stagingConfirmed', 'baseUrl', 'token', 'branchId', 'salesChannelId', 'locationId'];

// Reachability only. An OK here does not confirm staging status or admin access.
export async function checkArgentoHealth({ fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(healthUrl, {
      method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200 || response.redirected || (response.url && response.url !== healthUrl) ||
        Number(response.headers.get('content-length')) > 64) {
      await response.body?.cancel();
      return { ok: false };
    }
    // Reject login pages and oversized/chunked error responses without logging their contents.
    let body = '';
    for await (const bytes of response.body) {
      if (body.length + bytes.length > 64) return { ok: false };
      body += Buffer.from(bytes).toString('utf8');
    }
    return { ok: body.trim() === 'OK' };
  } catch {
    return { ok: false };
  }
}

// Trusted server secret only. Confirmation must come from the environment owner,
// independently of the health response. Pass no caller-controlled endpoint or headers.
export function parseArgentoSecret(secretJson) {
  try {
    if (typeof secretJson !== 'string' || secretJson.length > 32768) throw Error();
    const data = JSON.parse(secretJson);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).length !== keys.length || !keys.every(key => Object.hasOwn(data, key)) ||
        data.environment !== 'staging' || data.stagingConfirmed !== 'yes' || data.baseUrl !== baseUrl)
      throw Error();
    const { token, branchId, salesChannelId, locationId } = data;
    if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]{1,16384}$/.test(token) ||
        ![branchId, salesChannelId, locationId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id)))
      throw Error();
    return { baseUrl, token, branchId, salesChannelId, locationId };
  } catch {
    // JSON parser errors may include the original secret.
    throw Object.assign(new Error('ARGENTO_CONFIG'), { code: 'ARGENTO_CONFIG' });
  }
}

export function createArgentoReader(secretJson, { fetchImpl = fetch } = {}) {
  return createMedusaReader({ ...parseArgentoSecret(secretJson), fetchImpl });
}
