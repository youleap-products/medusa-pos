'use strict';

// Deliberately fixed to the isolated demo's existing authenticated register.
// Do not add arbitrary host settings or a production fallback to this build.
const ORIGIN = 'http://127.0.0.1:8790';
const HOME = ORIGIN + '/';
const STATION = 'demo-north-8790';
const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const writes = new Set(['/register', '/shift', '/returns', '/cancel', '/documents']);

function allowRequest({url, method, resourceType}) {
  // Compare canonical exact strings, not startsWith/hostname; reject queries,
  // credentials, fragments, aliases, alternate ports and external origins.
  if (method === 'GET' && resourceType === 'mainFrame') return url === HOME;
  if (method === 'GET' && resourceType === 'script') return url === ORIGIN + '/register.js';
  if (method === 'POST' && resourceType === 'xhr') {
    return [...writes].some(path => url === ORIGIN + path);
  }
  return false;
}

function singleHeader(headers, name) {
  const entries = Object.entries(headers || {}).filter(([key]) => key.toLowerCase() === name);
  if (entries.length !== 1 || !Array.isArray(entries[0][1]) || entries[0][1].length !== 1) return undefined;
  return entries[0][1][0];
}

function allowResponse(details) {
  if (!allowRequest(details)) return false;
  const h = details.responseHeaders;
  if (singleHeader(h, 'x-pos-station') !== STATION ||
      singleHeader(h, 'content-security-policy') !== CSP ||
      singleHeader(h, 'cache-control') !== 'no-store' ||
      singleHeader(h, 'x-content-type-options') !== 'nosniff') return false;
  if (details.statusCode >= 300 && details.statusCode < 400) return false;
  const type = singleHeader(h, 'content-type')?.toLowerCase();
  if (details.method === 'GET') {
    return details.statusCode === 200 && type === (
      details.url === HOME ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8'
    );
  }
  return details.statusCode >= 200 && details.statusCode <= 599 &&
    type === 'application/json; charset=utf-8';
}

module.exports = {HOME, ORIGIN, STATION, CSP, allowRequest, allowResponse};
