import test from 'node:test';
import assert from 'node:assert/strict';
import {planTitle, retainSelection} from '../src/ui-state.js';

test('retains a selected node when a select is rebuilt', () => {
  assert.equal(retainSelection(['source', 'after'], 'source'), 'source');
});

test('clears a selection that is no longer available', () => {
  assert.equal(retainSelection(['after'], 'source'), '');
});

test('uses the insertion target in cross-flow preview titles', () => {
  assert.equal(
    planTitle({
      kind: 'mingdao-cross-flow-insert-plan',
      parentName: '顾客新增预订',
      childName: '设置食材明细计划生成状态',
      insertion: {targetName: '获取单条客户预订'},
    }),
    '从“设置食材明细计划生成状态”复制 → 插入“顾客新增预订”的“获取单条客户预订”之后',
  );
});
