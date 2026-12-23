'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {HOME, ORIGIN, STATION, CSP, allowRequest, allowResponse} = require('./policy.cjs');
const get = {url: HOME, method: 'GET', resourceType: 'mainFrame'};
const script = {url: ORIGIN + '/register.js', method: 'GET', resourceType: 'script'};
const post = {url: ORIGIN + '/register', method: 'POST', resourceType: 'xhr'};
const headers = {
  'X-POS-Station': [STATION], 'Content-Security-Policy': [CSP],
  'Cache-Control': ['no-store'], 'X-Content-Type-Options': ['nosniff'],
  'Content-Type': ['text/html; charset=utf-8'],
};
const response = {...get, statusCode: 200, responseHeaders: headers};
test('exact demo document, bundle and authenticated register API routes only', () => {
  assert.ok(allowRequest(get));
  assert.ok(allowRequest(script));
  for (const path of ['/register','/shift','/returns','/cancel','/documents']) {
    assert.ok(allowRequest({...post, url:ORIGIN + path}));
  }
});
test('no alternate origin, scheme, path, parameters or userinfo', () => {
  for (const url of [
    'https://127.0.0.1:8790/', 'http://localhost:8790/', 'http://127.0.0.1:8791/',
    'http://127.0.0.1:8790.evil.invalid/', 'http://127.0.0.1:8790@evil.invalid/',
    'http://evil.invalid/', 'http://user@127.0.0.1:8790/', HOME + '?x=1',
    HOME + '#hash', HOME + 'other', 'file:///tmp/index.html', 'data:text/html,x',
    'ws://127.0.0.1:8790/', 'http://[::1]:8790/', 'http://127.1:8790/',
  ]) assert.equal(allowRequest({...get, url}), false, url);
});
test('blocks frames, downloads, WebSockets, extra resources and other methods', () => {
  for (const resourceType of ['subFrame','stylesheet','image','font','media','webSocket','other','xhr','ping'])
    assert.equal(allowRequest({...get, resourceType}), false);
  for (const method of ['HEAD','PUT','PATCH','DELETE','OPTIONS']) {
    assert.equal(allowRequest({...get, method}), false);
    assert.equal(allowRequest({...post, method}), false);
  }
  assert.equal(allowRequest({...post, url: ORIGIN + '/cashier'}), false);
  assert.equal(allowRequest({...post, url: ORIGIN + '/register?x=1'}), false);
  assert.equal(allowRequest({...post, resourceType:'mainFrame'}), false);
});
test('station identity and response headers required, including case-insensitive names', () => {
  assert.ok(allowResponse(response));
  for (const key of Object.keys(headers)) {
    const copy = {...headers};
    delete copy[key];
    assert.equal(allowResponse({...response, responseHeaders:copy}), false, key);
  }
  for (const fields of [
    {'X-POS-Station':['demo-north-8791']},
    {'x-pos-station':[STATION]}, // duplicate case-insensitive field
    {'X-POS-Station':[STATION, STATION]},
    {'Content-Security-Policy':["default-src *"]},
    {'Content-Type':['text/javascript; charset=utf-8']},
    {'Cache-Control':['public']},
    {'X-Content-Type-Options':['invalid']}
  ]) assert.equal(allowResponse({...response, responseHeaders:{...headers, ...fields}}), false);
  assert.equal(allowResponse({...response, responseHeaders:undefined}), false);
});
test('reject redirects and failed document; preserve typed API failures for recovery', () => {
  for (const statusCode of [301,302,307,308,404,503]) {
    assert.equal(allowResponse({...response,statusCode}), false);
  }
  assert.ok(allowResponse({...response, ...script, responseHeaders:{...headers,'Content-Type':['text/javascript; charset=utf-8']}}));
  for (const statusCode of [200,400,403,409,503]) {
    assert.ok(allowResponse({...response,...post,statusCode,responseHeaders:{...headers,'Content-Type':['application/json; charset=utf-8']}}));
  }
  assert.equal(allowResponse({...response,...post,statusCode:302,responseHeaders:{...headers,'Content-Type':['application/json; charset=utf-8']}}),false);
});
