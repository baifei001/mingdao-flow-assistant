import test from 'node:test';
import assert from 'node:assert/strict';
import {extensionRequest} from '../src/browser-client.js';

test('a read only displays progress for its own request and removes the listener', async t => {
  const listeners = new Set();
  const emit = message => {
    for (const listener of listeners) listener(message, {id: 'extension'});
  };
  globalThis.chrome = {runtime: {
    id: 'extension',
    onMessage: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener),
    },
    sendMessage: async message => {
      emit({type: 'READ_PROGRESS', requestId: 'another-read', progress: {completed: 99}});
      emit({type: 'READ_PROGRESS', requestId: message.requestId, progress: {completed: 1}});
      return {ok: true, data: {name: 'snapshot'}};
    },
  }};
  t.after(() => { delete globalThis.chrome; });
  const progress = [];
  const result = await extensionRequest('READ', {}, value => progress.push(value.completed));
  assert.deepEqual(progress, [1]);
  assert.deepEqual(result, {name: 'snapshot'});
  assert.equal(listeners.size, 0);
  emit({type: 'READ_PROGRESS', progress: {completed: 2}});
  assert.deepEqual(progress, [1]);
});

test('failed reads remove their progress listener and preserve the error', async t => {
  const listeners = new Set();
  globalThis.chrome = {runtime: {
    id: 'extension',
    onMessage: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener),
    },
    sendMessage: async () => ({ok: false, error: '读取失败'}),
  }};
  t.after(() => { delete globalThis.chrome; });
  await assert.rejects(() => extensionRequest('READ', {}, () => {}), /读取失败/);
  assert.equal(listeners.size, 0);
});
