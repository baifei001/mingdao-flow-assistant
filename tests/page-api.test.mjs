import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {hapPageOperation} from '../src/page-api.js';

const processId = '0123456789abcdef01234567';
function page(overrides = {}) {
  const calls = [];
  const context = vm.createContext({
    location: {href: `https://www.mingdao.com/workflowedit/${processId}`, origin: 'https://www.mingdao.com', pathname: `/workflowedit/${processId}`},
    md: {global: {Config: {WorkFlowUrl: 'https://api.mingdao.com/workflow'}}},
    mdyAPI: async (...args) => { calls.push(args); return {id: processId}; },
    URL, JSON, setTimeout, clearTimeout,
    ...overrides,
  });
  return {calls, run: request => vm.runInContext(`(${hapPageOperation.toString()})(${JSON.stringify(request)})`, context)};
}

test('uses HAP page configuration and existing request client without exporting credentials', async () => {
  const fixture = page();
  const result = await fixture.run({action: 'process', origin: 'https://www.mingdao.com', processId});
  assert.equal(result.ok, true);
  assert.equal(result.data.id, processId);
  assert.equal(fixture.calls[0][0], 'Workflow');
  assert.equal(fixture.calls[0][1], 'processgetProcessById');
  assert.equal(fixture.calls[0][3].ajaxOptions.url, 'https://api.mingdao.com/workflow/process/getProcessById');
  assert.equal(fixture.calls[0][3].ajaxOptions.type, 'GET');
});

test('private deployment uses its configured workflow service without SaaS fallback', async () => {
  const fixture = page({
    location: {origin: 'http://hap.example.test:8080', pathname: `/workflowedit/${processId}`},
    md: {global: {Config: {WorkFlowUrl: '/workflow'}}},
  });
  await fixture.run({action: 'structure', origin: 'http://hap.example.test:8080', processId});
  assert.equal(fixture.calls[0][3].ajaxOptions.url, 'http://hap.example.test:8080/workflow/flowNode/get');
});

test('refuses arbitrary endpoints and write operations without confirmation', async () => {
  const fixture = page();
  assert.equal((await fixture.run({action: 'process/publish', origin: 'https://www.mingdao.com', processId})).ok, false);
  assert.equal((await fixture.run({action: 'add', origin: 'https://www.mingdao.com', processId, payload: {}})).ok, false);
  assert.equal(fixture.calls.length, 0);
});

test('origin change and missing page client fail before any HAP request', async () => {
  const fixture = page();
  assert.equal((await fixture.run({action: 'process', origin: 'https://other.test', processId})).ok, false);
  assert.equal(fixture.calls.length, 0);
  const unavailable = page({mdyAPI: undefined});
  assert.match((await unavailable.run({action: 'probe', origin: 'https://www.mingdao.com'})).error, /兼容|加载/);
});

test('surfaces authentication failure as a login action', async () => {
  const fixture = page({mdyAPI: async () => { throw {status: 401}; }});
  const result = await fixture.run({action: 'structure', origin: 'https://www.mingdao.com', processId});
  assert.equal(result.ok, false);
  assert.match(result.error, /登录/);
});
