import test from 'node:test';
import assert from 'node:assert/strict';
import {planInline, planInsertAfter} from '../src/planner.js';

function makeBundle({wait = true} = {}) {
  const parent = {
    id: 'parent',
    name: '父流程',
    startId: 'p-start',
    config: {},
    nodes: {
      'p-start': {id: 'p-start', typeId: 0, name: '开始', nextId: 'source'},
      source: {id: 'source', typeId: 7, name: '获取订单', nextId: 'call'},
      call: {
        id: 'call',
        typeId: 16,
        name: '处理订单子流程',
        subProcessId: 'child',
        selectNodeId: 'source',
        nextExecute: wait,
        nextId: 'after',
      },
      after: {id: 'after', typeId: 6, name: '后续更新', nextId: ''},
    },
  };
  const child = {
    id: 'child',
    name: '订单处理',
    startId: 'c-start',
    config: {},
    nodes: {
      'c-start': {id: 'c-start', typeId: 0, name: '子流程开始', nextId: 'query'},
      query: {id: 'query', typeId: 7, name: '查询库存', nextId: 'update'},
      update: {id: 'update', typeId: 6, name: '更新订单', nextId: ''},
    },
  };
  return {parentId: 'parent', flows: {parent, child}};
}

test('creates a read-only inline candidate for a waiting single-record child flow', () => {
  const plan = planInline(makeBundle(), 'parent', 'call');

  assert.equal(plan.status, 'candidate');
  assert.equal(plan.readOnly, true);
  assert.equal(plan.executable, false);
  assert.deepEqual(plan.insertedNodes.map(node => node.name), ['查询库存', '更新订单']);
  assert.equal(plan.executionGuard.sourceNodeId, 'source');
  assert.equal(plan.executionGuard.continuation, 'after');
});

test('blocks inline expansion when the original call does not wait', () => {
  const plan = planInline(makeBundle({wait: false}), 'parent', 'call');

  assert.equal(plan.status, 'blocked');
  assert.ok(plan.issues.some(issue => issue.code === 'not_waiting'));
  assert.equal(plan.insertedNodes.length, 2);
});

test('inserts an independent child flow after a single-record parent node', () => {
  const bundle = makeBundle();
  delete bundle.flows.parent.nodes.call;
  bundle.flows.parent.nodes.source.nextId = 'after';

  const plan = planInsertAfter(bundle, 'parent', 'child', 'source');

  assert.equal(plan.status, 'candidate');
  assert.equal(plan.readOnly, true);
  assert.equal(plan.insertion.targetId, 'source');
  assert.deepEqual(plan.insertedNodes.map(node => node.name), ['查询库存', '更新订单']);
  assert.equal(plan.parentPatches[0].after, plan.insertedNodes[0].previewId);
  assert.equal(plan.insertedNodes.at(-1).config.nextId, 'after');
});

test('blocks cross-flow insertion after a workflow trigger node', () => {
  const plan = planInsertAfter(makeBundle(), 'parent', 'child', 'p-start');

  assert.equal(plan.status, 'blocked');
  assert.ok(plan.issues.some(issue => issue.code === 'trigger_target'));
});

test('allows trigger insertion when parent and child start nodes share a data source', () => {
  const bundle = makeBundle();
  bundle.flows.parent.nodes['p-start'].appId = 'worksheet';
  bundle.flows.parent.nodes['p-start'].appType = 1;
  bundle.flows.child.nodes['c-start'].appId = 'worksheet';
  bundle.flows.child.nodes['c-start'].appType = 1;

  const plan = planInsertAfter(bundle, 'parent', 'child', 'p-start');

  assert.equal(plan.status, 'candidate');
  assert.ok(!plan.issues.some(issue => issue.code === 'trigger_target'));
});
