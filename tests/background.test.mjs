import test from 'node:test';
import assert from 'node:assert/strict';

let installed;
let receive;
const opened = [];
globalThis.chrome = {
  runtime: {
    id: 'test-extension',
    getURL: file => `chrome-extension://test-extension/${file}`,
    onInstalled: {addListener: handler => { installed = handler; }},
    onMessage: {addListener: handler => { receive = handler; }},
  },
  sidePanel: {setPanelBehavior: async () => {}},
  tabs: {create: async request => opened.push(request)},
  storage: {local: {setAccessLevel: async () => {}}},
};
await import('../background.js');

test('first installation opens bundled onboarding, updates do not reopen it', async () => {
  installed({reason: 'install'});
  installed({reason: 'update'});
  assert.deepEqual(opened, [{url: 'chrome-extension://test-extension/welcome.html'}]);
});

test('web pages and other extensions cannot send work requests', () => {
  assert.equal(receive({type: 'WRITE'}, {id: 'other', url: 'https://www.mingdao.com/'}, () => {}), false);
  assert.equal(receive({type: 'WRITE'}, {id: 'test-extension', url: 'https://www.mingdao.com/'}, () => {}), false);
});

test('only panel messages can reach confirmation validation', async () => {
  const response = await new Promise(resolve => {
    const accepted = receive({type: 'WRITE', plan: {status: 'candidate'}, confirmation: 'NO'}, {
      id: 'test-extension', url: 'chrome-extension://test-extension/panel.html',
    }, resolve);
    assert.equal(accepted, true);
  });
  assert.equal(response.ok, false);
  assert.match(response.error, /确认/);
});
