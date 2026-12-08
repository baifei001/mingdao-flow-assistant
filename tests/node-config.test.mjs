import test from 'node:test';
import assert from 'node:assert/strict';
import {copyNodeConfig} from '../src/node-config.js';

const inactive = {
  fieldId: 'unused', fieldValue: '', fieldValueId: '', fieldValueType: '',
  fieldValueDefault: '', sourceType: null, custom: false, isClear: false,
  nodeId: 'oldQuery', sureNodeId: 'oldQuery', subActionFields: [],
};

test('inactive HAP field reference residues and presentation lists are excluded without mutating the source', () => {
  const source = {name: 'copy', fields: [inactive], controls: [{nodeId: 'catalog'}], selectNodeId: 'query'};
  const original = structuredClone(source);
  const result = copyNodeConfig(source);
  assert.equal(result.fields[0].nodeId, '');
  assert.equal(result.fields[0].sureNodeId, '');
  assert.equal(result.controls, undefined);
  assert.equal(result.selectNodeId, 'query');
  assert.deepEqual(source, original);
});

test('active references and explicit clears or defaults retain their settings', () => {
  for (const change of [
    {fieldValueId: 'qty'}, {fieldValue: 'constant'}, {custom: true},
    {isClear: true}, {fieldValueDefault: 'default'}, {subActionFields: [{nodeId: 'nested'}]},
    {fieldValue: 0}, {fieldValue: false}, {fieldValueDefault: 0}, {fieldValueDefault: false},
  ]) {
    const field = {...inactive, ...change};
    assert.deepEqual(copyNodeConfig({fields: [field]}).fields[0], field);
  }
});

test('an unfamiliar nested-action object is preserved rather than assumed empty', () => {
  const field = {...inactive, subActionFields: {source: {nodeId: 'nested'}}};
  assert.deepEqual(copyNodeConfig({fields: [field]}).fields[0], field);
});
