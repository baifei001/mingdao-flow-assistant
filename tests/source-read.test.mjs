import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceReadState} from '../src/ui-state.js';

const ready = {
  hasContext: true, connected: true, busy: false, mode: 'insert',
  hasParent: false, hasCall: false, sourceValue: '222222222222222222222222',
};

test('a source ID can be read independently of a destination snapshot', () => {
  const result = sourceReadState(ready);
  assert.equal(result.disabled, false);
});

test('a source read can request connection from its click when the HAP page is recognized', () => {
  const result = sourceReadState({...ready, connected: false});
  assert.equal(result.disabled, false);
  assert.match(result.hint, /授权/);
});

test('unavailable source reads explain the prerequisite instead of silently disabling', () => {
  for (const [change, reason] of [
    [{busy: true}, /处理/],
    [{hasContext: false}, /HAP/],
    [{sourceValue: ''}, /来源/],
    [{mode: 'inline'}, /接收流程/],
    [{mode: 'inline', hasParent: true}, /调用/],
  ]) {
    const result = sourceReadState({...ready, ...change});
    assert.equal(result.disabled, true);
    assert.match(result.hint, reason);
  }
});

test('an existing call can be read without the hidden cross-flow ID input', () => {
  assert.equal(sourceReadState({
    ...ready, mode: 'inline', hasParent: true, hasCall: true, sourceValue: '',
  }).disabled, false);
});
