import test from 'node:test';
import assert from 'node:assert/strict';
import {buildNodeAddArgs, buildNodeSaveArgs, extractNodeId, replacePreviewIds, validateWriteRequest, writeConfigForNode} from '../src/write-executor.js';

const node = {
  type: 6,
  name: '更新状态',
  config: {
    actionId: '2',
    appId: 'worksheet',
    specialNode: {execute: true},
    selectNodeId: 'preview_1',
    fields: [{nodeId: 'preview_1', fieldValueId: 'field'}],
    id: 'preview_2',
    nextId: 'preview_3',
  },
};

test('replaces preview IDs in values and template references', () => {
  assert.deepEqual(replacePreviewIds({a: 'preview_1', b: '$preview_1-field$'}, {preview_1: 'real_1'}), {
    a: 'real_1',
    b: '$real_1-field$',
  });
});

test('builds create and save CLI arguments without structural preview IDs', () => {
  const parent = '0123456789abcdef01234567';
  const target = 'abcdef0123456789abcdef01';
  const real = '1234567890abcdef12345678';
  const add = buildNodeAddArgs('prod', parent, node, target);
  const save = buildNodeSaveArgs('prod', parent, real, node, {preview_1: 'real_1'});

  assert.ok(add.includes('--after') && add.includes(target));
  assert.ok(save.includes('--config'));
  assert.doesNotMatch(save[save.indexOf('--config') + 1], /preview_2|preview_3/);
});

test('does not send appType when saving a get-multiple node', () => {
  const config = writeConfigForNode({
    type: 13,
    config: {actionId: '400', appId: 'worksheet', appType: 1, filters: []},
  }, {});

  assert.equal(config.appType, undefined);
});

test('includes full-step defaults for get-multiple saves', () => {
  const config = writeConfigForNode({
    type: 13,
    config: {actionId: '400', appId: 'worksheet', filters: []},
  }, {});

  assert.deepEqual(
    {numberFieldValue: config.numberFieldValue, destroy: config.destroy, random: config.random},
    {numberFieldValue: null, destroy: false, random: false},
  );
});

test('preserves read-side query conditions and relation source metadata', () => {
  const groups = [[{nodeId: 'preview_1', filedId: 'field', conditionId: '9'}]];
  const query = writeConfigForNode({type: 13, config: {conditions: groups, operateCondition: null}}, {preview_1: 'real_1'});
  assert.deepEqual(query.operateCondition, [[{nodeId: 'real_1', filedId: 'field', conditionId: '9'}]]);
  assert.equal(Object.hasOwn(query, 'conditions'), false);
  const relation = writeConfigForNode({type: 6, config: {actionId: '20', sourceAppId: 'orders', sourceAppType: 1}}, {});
  assert.equal(relation.sourceAppId, 'orders');
  assert.equal(relation.sourceAppType, 1);
});

test('replaces brace references recognized by the planner', () => {
  assert.equal(replacePreviewIds('{preview_1.rowid} / {preview_1-rowid}', {preview_1: 'real_1'}), '{real_1.rowid} / {real_1-rowid}');
});

test('extracts a real node ID from CLI response payloads', () => {
  assert.equal(extractNodeId({data: {nodeId: '0123456789abcdef01234567'}}), '0123456789abcdef01234567');
});

test('requires an explicit original-write confirmation', () => {
  assert.throws(() => validateWriteRequest({status: 'candidate'}, 'NO'), /确认/);
});
