import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeCliOutput, extractJsonPayload, friendlyBridgeError, profileForOrigin, publicProfiles, validateProcessId} from '../src/bridge.js';

test('maps SaaS and configured private origins to CLI profiles', () => {
  const profiles = [
    {name: 'prod', login_url: 'https://www.mingdao.com'},
    {name: 'private-demo', login_url: 'http://hap.example.test:8080'},
  ];

  assert.equal(profileForOrigin('https://www.mingdao.com', profiles), 'prod');
  assert.equal(profileForOrigin('http://hap.example.test:8080', profiles), 'private-demo');
  assert.equal(profileForOrigin('https://unknown.example.test', profiles), null);
});

test('accepts workflow IDs and rejects unsafe process identifiers', () => {
  assert.equal(validateProcessId('0123456789abcdef01234567'), true);
  assert.equal(validateProcessId('not-a-process'), false);
  assert.equal(validateProcessId('0123456789abcdef01234567&x=1'), false);
});

test('extracts a JSON payload from CLI output without executing embedded text', () => {
  const payload = extractJsonPayload('status line\n{"id":"flow","flowNodeMap":{}}\n');

  assert.deepEqual(payload, {id: 'flow', flowNodeMap: {}});
});

test('exposes only safe profile metadata to the browser', () => {
  const profiles = publicProfiles({
    profiles: [
      {name: 'prod', login_url: 'https://www.mingdao.com', account_id: 'secret', default_org_name: 'Example Org'},
      {name: 'unsafe profile', login_url: 'http://bad', token: 'secret'},
    ],
  });

  assert.deepEqual(profiles, [{
    name: 'prod',
    login_url: 'https://www.mingdao.com',
    env: '',
    default_org_name: 'Example Org',
    is_active: false,
  }]);
});

test('decodes Windows Chinese CLI output as GB18030 before JSON parsing', () => {
  const bytes = Buffer.from('7b226e616d65223a22d0c2d4f6cab3b2c4c3f7cfb8227d', 'hex');

  assert.deepEqual(JSON.parse(decodeCliOutput(bytes)), {name: '新增食材明细'});
});

test('turns a disconnected bridge error into an actionable message', () => {
  assert.match(friendlyBridgeError(new TypeError('Failed to fetch')), /npm run bridge/);
});
