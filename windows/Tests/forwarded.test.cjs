'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createForwardedService, origin} = require('../Desktop/resources/app/service.cjs');
const {route, allow} = require('../Desktop/resources/app/policy.cjs');
test('host connection is read-only and can be retried after recovery', async () => {
  let available = false;
  let probes = 0;
  const states = [];
  const service = createForwardedService(async () => { probes++; return available; });
  await assert.rejects(service.start(state => states.push(state)), /^Error: vm-unavailable$/);
  available = true;
  await service.start(state => states.push(state));
  await assert.rejects(service.stop(), /^Error: vm-host-owned$/);
  assert.equal(probes, 2);
  assert.deepEqual(states, ['vm-check', 'vm-check']);
});
test('host mode retains the loopback origin and API restrictions', () => {
  assert.equal(origin, 'http://127.0.0.1:19993');
  assert.ok(route(origin + '/local'));
  assert.ok(allow({url: origin + '/desk/session', method: 'POST', resourceType: 'xhr'}));
  assert.equal(route('http://192.0.2.1:19993/local'), false);
  assert.equal(allow({url: origin + '/migrationtest/login', method: 'POST', resourceType: 'xhr'}), false);
});
