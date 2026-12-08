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

function selectionBundle() {
  const bundle = makeBundle();
  delete bundle.flows.parent.nodes.call;
  bundle.flows.parent.nodes.source.nextId = 'after';
  const nodes = bundle.flows.child.nodes;
  nodes.startChild = {...nodes['c-start'], id: 'startChild'};
  delete nodes['c-start'];
  bundle.flows.child.startId = 'startChild';
  Object.assign(nodes.query, {typeId: 13, prveId: 'startChild', nextId: 'middle'});
  nodes.middle = {id: 'middle', typeId: 6, name: '中间处理', prveId: 'query', nextId: 'update'};
  nodes.update.prveId = 'middle';
  return bundle;
}

test('copies only selected nodes in source order and reconnects both ends', () => {
  const bundle = selectionBundle();
  const before = structuredClone(bundle);
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update', 'query']});
  assert.equal(plan.status, 'candidate');
  assert.deepEqual(plan.insertedNodes.map(node => node.oldId), ['query', 'update']);
  assert.equal(plan.insertedNodes[0].config.prveId, 'source');
  assert.equal(plan.insertedNodes[0].config.nextId, plan.insertedNodes[1].previewId);
  assert.equal(plan.insertedNodes[1].config.prveId, plan.insertedNodes[0].previewId);
  assert.equal(plan.insertedNodes[1].config.nextId, 'after');
  assert.equal(plan.executionGuard.entry, plan.insertedNodes[0].previewId);
  assert.equal(plan.parentPatches[0].after, plan.insertedNodes[0].previewId);
  assert.equal(plan.nodeMapping.middle, undefined);
  assert.deepEqual(bundle, before, 'planning does not change either source or destination');
});

test('copies a single middle or final node without bringing its neighbours', () => {
  for (const id of ['middle', 'update']) {
    const plan = planInsertAfter(selectionBundle(), 'parent', 'child', 'source', {selectedNodeIds: [id]});
    assert.equal(plan.status, 'candidate');
    assert.deepEqual(plan.insertedNodes.map(node => node.oldId), [id]);
    assert.equal(plan.insertedNodes[0].config.prveId, 'source');
    assert.equal(plan.insertedNodes[0].config.nextId, 'after');
    assert.equal(plan.executionGuard.entry, plan.insertedNodes[0].previewId);
  }
});

test('empty, invalid, duplicate and non-business selections never fall back to copy-all', () => {
  for (const selectedNodeIds of [[], null, 'query', ['missing'], ['query', 'missing'], ['query', 'query'], ['startChild']]) {
    const plan = planInsertAfter(selectionBundle(), 'parent', 'child', 'source', {selectedNodeIds});
    assert.equal(plan.status, 'blocked', `invalid selection: ${JSON.stringify(selectedNodeIds)}`);
    assert.equal(plan.insertedNodes.length, 0);
  }
});

test('selected nodes cannot depend on omitted nodes through IDs or templates', () => {
  for (const fields of [
    {selectNodeId: 'query'},
    {fields: [{nodeId: 'query', fieldId: 'rowid'}]},
    {fields: [{value: '$query-rowid$'}]},
    {fields: [{value: '{query.rowid}'}]},
  ]) {
    const bundle = selectionBundle();
    Object.assign(bundle.flows.child.nodes.update, fields);
    const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
    assert.equal(plan.status, 'blocked');
    assert.ok(plan.issues.some(issue => issue.code === 'unselected_dependency'
      && issue.message.includes('更新订单') && issue.message.includes('查询库存')));
  }
});

test('selected references are rewritten while start-record references still use the destination', () => {
  const bundle = selectionBundle();
  bundle.flows.child.nodes.update.fields = [{nodeId: 'query', value: '{startChild.rowid}', fieldId: 'middle'}];
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['query', 'update']});
  assert.equal(plan.status, 'candidate');
  assert.equal(plan.insertedNodes[1].config.fields[0].nodeId, plan.insertedNodes[0].previewId);
  assert.equal(plan.insertedNodes[1].config.fields[0].value, '{source.rowid}');
  assert.equal(plan.insertedNodes[1].config.fields[0].fieldId, 'middle', 'field IDs are literals');
});

test('unknown value fields containing omitted node IDs require review instead of silent copying', () => {
  const bundle = selectionBundle();
  bundle.flows.child.nodes.update.fields = [{customReference: 'query'}];
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(plan.status, 'review');
  assert.ok(plan.issues.some(issue => issue.code === 'unselected_value'));
});

test('omitted unsupported nodes do not prevent copying independent supported nodes', () => {
  const bundle = selectionBundle();
  bundle.flows.child.nodes.middle.typeId = 16;
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(plan.status, 'candidate');
  assert.deepEqual(plan.insertedNodes.map(node => node.oldId), ['update']);
});

test('copying main-chain nodes does not copy unrelated branches', () => {
  const bundle = selectionBundle();
  Object.assign(bundle.flows.child.nodes.middle, {typeId: 1, flowIds: ['arm']});
  bundle.flows.child.nodes.arm = {id: 'arm', typeId: 2, name: '条件路径', nextId: 'update'};
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(plan.status, 'candidate');
  assert.deepEqual(plan.insertedNodes.map(node => node.oldId), ['update']);
});

test('copying branch containers or nodes inside an arm still requires branch support', () => {
  const bundle = selectionBundle();
  Object.assign(bundle.flows.child.nodes.middle, {typeId: 1, flowIds: ['arm']});
  bundle.flows.child.nodes.arm = {id: 'arm', typeId: 2, name: '条件路径', nextId: 'inside'};
  bundle.flows.child.nodes.inside = {id: 'inside', typeId: 6, name: '分支动作', nextId: 'update'};
  for (const selectedNodeIds of [['middle'], ['inside']]) {
    const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds});
    assert.equal(plan.status, 'blocked');
    assert.ok(plan.issues.some(issue => issue.code === 'branch_insertion_not_supported'));
  }
});

function batchBundle() {
  const bundle = selectionBundle();
  Object.assign(bundle.flows.parent.nodes['p-start'], {appId: 'headerSheet', appType: 1});
  Object.assign(bundle.flows.parent.nodes.source, {typeId: 13, appId: 'lineSheet', appType: 1, actionId: '401'});
  Object.assign(bundle.flows.child.nodes.startChild, {appId: 'headerSheet', appType: 1});
  Object.assign(bundle.flows.child.nodes.query, {appId: 'lineSheet', appType: 1, actionId: '401'});
  Object.assign(bundle.flows.child.nodes.update, {
    appId: 'outputSheet', appType: 1, actionId: '1', selectNodeId: 'query',
    fields: [{fieldId: 'qty', nodeId: 'query', sureNodeId: 'query', nodeTypeId: 13, nodeAppId: 'lineSheet', fieldValueId: 'quantity'}],
  });
  return bundle;
}

test('a selected batch action uses the matching upstream query instead of the workflow start', () => {
  const bundle = batchBundle();
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(plan.status, 'candidate');
  assert.equal(plan.sourceBinding.sourceNodeId, 'query');
  assert.equal(plan.sourceBinding.targetNodeId, 'source');
  assert.equal(plan.sourceBinding.cardinality, 'many');
  assert.equal(plan.nodeMapping.startChild, undefined);
  assert.equal(plan.nodeMapping.query, 'source');
  assert.equal(plan.insertedNodes[0].config.selectNodeId, 'source');
  assert.equal(plan.insertedNodes[0].config.fields[0].nodeId, 'source');
  assert.equal(plan.insertedNodes[0].config.fields[0].sureNodeId, 'source');
});

test('query binding requires the same worksheet, type and cardinality', () => {
  for (const changes of [
    {appId: 'otherSheet'}, {appType: 6}, {typeId: 7}, {appId: ''},
  ]) {
    const bundle = batchBundle();
    Object.assign(bundle.flows.parent.nodes.source, changes);
    const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
    assert.notEqual(plan.status, 'candidate');
    assert.notEqual(plan.nodeMapping.query, 'source');
  }
});

test('other active start-record references require a separate explicit binding', () => {
  const bundle = batchBundle();
  bundle.flows.child.nodes.update.fields.push({
    fieldId: 'header', nodeId: 'startChild', sureNodeId: 'startChild', fieldValueId: 'rowid', nodeTypeId: 0,
  });
  const unbound = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(unbound.status, 'blocked');
  assert.ok(unbound.referenceBindings.some(binding => binding.sourceId === 'startChild'
    && binding.candidates.some(node => node.id === 'p-start')));
  const bound = planInsertAfter(bundle, 'parent', 'child', 'source', {
    selectedNodeIds: ['update'], referenceMapping: {startChild: 'p-start'},
  });
  assert.equal(bound.status, 'candidate');
  assert.equal(bound.insertedNodes[0].config.fields[1].nodeId, 'p-start');
  assert.equal(bound.insertedNodes[0].config.selectNodeId, 'source');
});

test('presentation catalogs and inactive field residues do not create data dependencies', () => {
  const bundle = batchBundle();
  const node = bundle.flows.child.nodes.update;
  node.controls = [{flowNodeAppDtos: [{nodeId: 'middle'}]}];
  node.batchNodes = [{nodeId: 'middle'}];
  node.flowNodeList = [{nodeId: 'middle'}];
  node.selectNodeObj = {nodeId: 'middle'};
  node.fields.push({
    fieldId: 'unused', fieldValue: '', fieldValueId: '', fieldValueType: '',
    fieldValueDefault: '', custom: false, isClear: false, sourceType: null,
    nodeId: 'middle', sureNodeId: 'middle',
  });
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update']});
  assert.equal(plan.status, 'candidate');
  assert.equal(plan.insertedNodes[0].config.controls, undefined);
  assert.equal(plan.insertedNodes[0].config.fields[1].nodeId, '');
  assert.equal(plan.insertedNodes[0].config.fields[0].fieldValueId, 'quantity');
});

test('explicit bindings reject forward nodes, wrong worksheets and selected-node overrides', () => {
  for (const referenceMapping of [
    {startChild: 'after'}, {query: 'p-start'}, {update: 'source'}, {missing: 'p-start'},
  ]) {
    const bundle = batchBundle();
    Object.assign(bundle.flows.parent.nodes.after, {typeId: 7, appId: 'headerSheet', appType: 1});
    const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {selectedNodeIds: ['update'], referenceMapping});
    assert.equal(plan.status, 'blocked');
  }
});

test('a single header reference can bind to an earlier related-record lookup', () => {
  const bundle = batchBundle();
  bundle.flows.parent.nodes['p-start'].nextId = 'headerLookup';
  bundle.flows.parent.nodes.headerLookup = {
    id: 'headerLookup', typeId: 6, actionId: '20', name: '接收流程主单',
    appId: 'headerSheet', appType: 1, nextId: 'source',
  };
  bundle.flows.child.nodes.update.fields.push({
    fieldId: 'header', nodeId: 'startChild', nodeName: '旧开始', nodeTypeId: 0,
    nodeActionId: '402', nodeAppId: 'headerSheet', fieldValueId: 'rowid',
  });
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {
    selectedNodeIds: ['update'], referenceMapping: {startChild: 'headerLookup'},
  });
  assert.equal(plan.status, 'candidate');
  const field = plan.insertedNodes[0].config.fields[1];
  assert.equal(field.nodeId, 'headerLookup');
  assert.equal(field.nodeTypeId, 6);
  assert.equal(field.nodeActionId, '20');
  assert.equal(field.nodeName, '接收流程主单');
});

test('batch-created records are never treated as a single-record header binding', () => {
  const bundle = batchBundle();
  bundle.flows.parent.nodes['p-start'].nextId = 'batchHeader';
  bundle.flows.parent.nodes.batchHeader = {
    id: 'batchHeader', typeId: 6, actionId: '1', selectNodeId: 'p-start',
    appId: 'headerSheet', appType: 1, nextId: 'source',
  };
  bundle.flows.child.nodes.update.fields.push({fieldId: 'header', nodeId: 'startChild', fieldValueId: 'rowid'});
  const plan = planInsertAfter(bundle, 'parent', 'child', 'source', {
    selectedNodeIds: ['update'], referenceMapping: {startChild: 'batchHeader'},
  });
  assert.equal(plan.status, 'blocked');
  assert.ok(plan.issues.some(issue => issue.code === 'invalid_binding'));
});
