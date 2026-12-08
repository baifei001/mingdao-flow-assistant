import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserService} from '../src/browser-service.js';
import {normalizeBundle} from '../src/graph.js';
import {planInsertAfter} from '../src/planner.js';

const parentId = '111111111111111111111111';
const childId = '222222222222222222222222';
const startId = '333333333333333333333333';
const childStart = '444444444444444444444444';
const queryId = '555555555555555555555555';
const nextId = '666666666666666666666666';
const origin = 'https://www.mingdao.com';
function fixture({granted = true, moved = false, mutate = false, failSave = false, failBackup = false, dropConditions = false, detailRequest} = {}) {
  const records = {
    [parentId]: {id: parentId, name: '目标流程', startEventId: startId, flowNodeMap: {
      [startId]: {id: startId, typeId: 0, name: '开始', appType: 1, appId: 'orders', nextId},
      [nextId]: {id: nextId, typeId: 6, name: '原后续', prveId: startId, nextId: '99'},
    }},
    [childId]: {id: childId, name: '来源流程', startEventId: childStart, flowNodeMap: {
      [childStart]: {id: childStart, typeId: 0, appType: 1, appId: 'orders', nextId: queryId},
      [queryId]: {id: queryId, typeId: 13, name: '查明细', prveId: childStart, nextId: '99',
        appId: 'lines', actionId: '400', selectNodeId: '', fields: [], sorts: [],
        specialNode: {execute: true}, filters: [{spliceType: 2, conditions: [[{
          nodeId: queryId, filedId: 'order', conditionId: '9',
          conditionValues: [{nodeId: childStart, controlId: 'rowid'}],
        }]]}]},
    }},
  };
  const stored = {};
  const requests = [];
  let createdCount = 0;
  const api = {
    tabs: {get: async () => ({id: 7, url: moved ? 'https://other.test/' : `${origin}/workflowedit/${parentId}`})},
    permissions: {contains: async () => granted},
    storage: {local: {
      get: async key => ({[key]: stored[key]}),
      set: async values => {
        if (failBackup && Object.keys(values).some(key => key.startsWith('backup:'))) throw new Error('Storage full');
        Object.assign(stored, structuredClone(values));
      },
    }},
    scripting: {executeScript: async options => {
      const request = options.args[0];
      requests.push(request);
      let data;
      if (request.action === 'probe') data = {origin};
      else if (request.action === 'process' || request.action === 'structure') data = structuredClone(records[request.processId]);
      else if (request.action === 'detail') {
        await detailRequest?.(request);
        data = structuredClone(records[request.processId].flowNodeMap[request.payload.nodeId]);
      }
      else if (mutate && request.action === 'add') {
        assert.ok(Object.keys(stored).some(key => key.startsWith('backup:')), 'backup must precede mutation');
        const map = records[request.processId].flowNodeMap;
        const id = (BigInt('0x777777777777777777777777') + BigInt(createdCount++)).toString(16);
        const previous = map[request.payload.prveId];
        map[id] = {id, typeId: request.payload.typeId, name: request.payload.name,
          prveId: previous.id, nextId: previous.nextId};
        if (map[previous.nextId]) map[previous.nextId].prveId = id;
        previous.nextId = id;
        data = {flowNodeMap: map};
      } else if (mutate && request.action === 'save') {
        if (failSave) return [{result: {ok: false, error: '保存失败'}}];
        Object.assign(records[request.processId].flowNodeMap[request.payload.nodeId], request.payload);
        if (dropConditions) delete records[request.processId].flowNodeMap[request.payload.nodeId].operateCondition;
        data = true;
      } else throw new Error('Unexpected mutation in read fixture');
      return [{result: {ok: true, data}}];
    }},
  };
  return {api, records, stored, requests, service: createBrowserService(api), context: {tabId: 7, origin, processId: parentId}};
}

test('unauthorized and moved tabs cannot trigger page requests', async () => {
  for (const settings of [{granted: false}, {moved: true}]) {
    const f = fixture(settings);
    await assert.rejects(() => f.service.readBundle(f.context, parentId));
    assert.equal(f.requests.length, 0);
  }
});

test('browser-only reader merges full node detail and returns a source snapshot', async () => {
  const f = fixture();
  const result = await f.service.readBundle(f.context, childId);
  const normalized = normalizeBundle(result);
  assert.equal(normalized.flows[childId].nodes[queryId].filters[0].conditions[0][0].filedId, 'order');
  assert.ok(result.revision);
  assert.equal(result.siteOrigin, origin);
});

test('reading one flow does not fetch unselected child flows', async () => {
  const f = fixture();
  Object.assign(f.records[parentId].flowNodeMap[nextId], {typeId: 16, subProcessId: childId});
  const result = await f.service.readBundle(f.context, parentId);
  assert.deepEqual(result.processes.map(process => process.id), [parentId]);
  assert.equal(f.requests.some(request => request.processId === childId), false);
  assert.equal(normalizeBundle(result).flows[parentId].nodes[nextId].subProcessId, childId);
});

test('a completed detail request frees its slot while other requests are slow', async () => {
  let releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const started = [];
  const f = fixture({detailRequest: async request => {
    started.push(request.payload.nodeId);
    if (request.payload.nodeId === nextId) await slow;
  }});
  const fourthId = '888888888888888888888888';
  const fifthId = '999999999999999999999999';
  f.records[parentId].flowNodeMap[fourthId] = {id: fourthId, typeId: 6, nextId: fifthId};
  f.records[parentId].flowNodeMap[fifthId] = {id: fifthId, typeId: 6, nextId: '99'};
  const reading = f.service.readBundle(f.context, parentId);
  await new Promise(resolve => setImmediate(resolve));
  const scheduledBeforeSlowCompleted = started.includes(fifthId);
  releaseSlow();
  await reading;
  assert.equal(scheduledBeforeSlowCompleted, true, 'a slow request must not hold up the next detail');
});

test('reading reports node progress before the final snapshot is ready', async () => {
  let releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const f = fixture({detailRequest: async request => {
    if (request.payload.nodeId === nextId) await slow;
  }});
  const progress = [];
  const reading = f.service.readBundle(f.context, parentId, value => progress.push(value));
  await new Promise(resolve => setImmediate(resolve));
  const partial = progress.some(value => value.phase === 'details' && value.completed === 1 && value.total === 2);
  releaseSlow();
  await reading;
  assert.equal(partial, true, 'show completed nodes while a remaining node is still loading');
  assert.equal(progress.at(-1).phase, 'complete');
});

test('rejects unconfirmed and unsupported writes before backups or mutations', async () => {
  const f = fixture();
  await assert.rejects(() => f.service.write(f.context, {status: 'candidate'}, 'NO'), /确认/);
  assert.deepEqual(f.stored, {});
  assert.equal(f.requests.length, 0);
});

test('stale previews fail before node creation', async () => {
  const f = fixture();
  const parent = normalizeBundle(await f.service.readBundle(f.context, parentId));
  const child = normalizeBundle(await f.service.readBundle(f.context, childId));
  const plan = planInsertAfter({flows: {...parent.flows, ...child.flows}}, parentId, childId, startId);
  plan.insertedNodes[0].config.filters[0].conditions[0][0].filedId = 'tampered';
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /变化|重新/);
  assert.equal(f.requests.some(request => ['add', 'save'].includes(request.action)), false);
  assert.deepEqual(f.stored, {});
});

async function planFor(f, options = {}) {
  const parent = normalizeBundle(await f.service.readBundle(f.context, parentId));
  const child = normalizeBundle(await f.service.readBundle(f.context, childId));
  return planInsertAfter({flows: {...parent.flows, ...child.flows}}, parentId, childId, startId, options);
}

function addSelectableNode(f) {
  const id = '888888888888888888888888';
  f.records[childId].flowNodeMap[queryId].nextId = id;
  f.records[childId].flowNodeMap[id] = {
    id, typeId: 6, name: '仅复制此节点', prveId: queryId, nextId: '99',
    appId: 'orders', appType: 1, actionId: '2', selectNodeId: childStart, fields: [],
  };
  return id;
}

test('confirmed partial insertion creates only the selected node and preserves the source', async () => {
  const f = fixture({mutate: true});
  const selected = addSelectableNode(f);
  const originalSource = structuredClone(f.records[childId]);
  const plan = await planFor(f, {selectedNodeIds: [selected]});
  assert.deepEqual(plan.insertedNodes.map(node => node.oldId), [selected]);
  const result = await f.service.write(f.context, plan, 'WRITE_ORIGINAL');
  assert.deepEqual(result.created.map(node => node.name), ['仅复制此节点']);
  assert.equal(f.requests.filter(request => request.action === 'add').length, 1);
  const map = f.records[parentId].flowNodeMap;
  assert.equal(map[startId].nextId, result.created[0].realId);
  assert.equal(map[result.created[0].realId].nextId, nextId);
  assert.equal(map[result.created[0].realId].selectNodeId, startId);
  assert.equal(map[nextId].prveId, result.created[0].realId);
  assert.deepEqual(f.records[childId], originalSource);
});

test('new omitted-node dependencies invalidate a partial preview before any writes', async () => {
  const f = fixture({mutate: true});
  const selected = addSelectableNode(f);
  const plan = await planFor(f, {selectedNodeIds: [selected]});
  f.records[childId].flowNodeMap[selected].selectNodeId = queryId;
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /变化|重新/);
  assert.equal(f.requests.some(request => ['add', 'save'].includes(request.action)), false);
  assert.deepEqual(f.stored, {});
});

test('non-contiguous partial insertion writes the selected chain and remaps its internal references', async () => {
  const f = fixture({mutate: true});
  const skipped = addSelectableNode(f);
  const last = '999999999999999999999999';
  f.records[childId].flowNodeMap[skipped].nextId = last;
  f.records[childId].flowNodeMap[last] = {
    id: last, typeId: 6, name: '末尾处理', prveId: skipped, nextId: '99',
    appId: 'orders', appType: 1, actionId: '2',
    fields: [{nodeId: queryId, value: `{${childStart}.rowid}`}],
  };
  const originalSource = structuredClone(f.records[childId]);
  const plan = await planFor(f, {selectedNodeIds: [last, queryId]});
  assert.deepEqual(plan.insertedNodes.map(node => node.oldId), [queryId, last]);
  const result = await f.service.write(f.context, plan, 'WRITE_ORIGINAL');
  assert.equal(result.created.length, 2);
  const [firstId, lastId] = result.created.map(node => node.realId);
  const map = f.records[parentId].flowNodeMap;
  assert.equal(map[startId].nextId, firstId);
  assert.equal(map[firstId].nextId, lastId);
  assert.equal(map[lastId].nextId, nextId);
  assert.equal(map[lastId].prveId, firstId);
  assert.equal(map[nextId].prveId, lastId);
  assert.equal(map[lastId].fields[0].nodeId, firstId);
  assert.equal(map[lastId].fields[0].value, `{${startId}.rowid}`);
  assert.deepEqual(f.records[childId], originalSource);
});

test('a tampered selection is rejected before the backup or first mutation', async () => {
  const f = fixture({mutate: true});
  const selected = addSelectableNode(f);
  const plan = await planFor(f, {selectedNodeIds: [selected]});
  plan.selection.nodeIds = [];
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /变化|重新/);
  assert.equal(f.requests.some(request => ['add', 'save'].includes(request.action)), false);
  assert.deepEqual(f.stored, {});
});

const batchTargetId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
function prepareBatchCopy(f) {
  const selected = addSelectableNode(f);
  f.records[parentId].flowNodeMap[startId].nextId = batchTargetId;
  f.records[parentId].flowNodeMap[batchTargetId] = {
    id: batchTargetId, typeId: 13, appId: 'lines', appType: 1, actionId: '401',
    name: '目标多条查询', prveId: startId, nextId, fields: [],
  };
  f.records[parentId].flowNodeMap[nextId].prveId = batchTargetId;
  Object.assign(f.records[childId].flowNodeMap[queryId], {appType: 1, actionId: '401'});
  Object.assign(f.records[childId].flowNodeMap[selected], {
    actionId: '1', selectNodeId: queryId,
    fields: [
      {fieldId: 'amount', nodeId: queryId, sureNodeId: queryId, nodeTypeId: 13, nodeAppId: 'lines', fieldValueId: 'quantity'},
      {fieldId: 'order', nodeId: childStart, sureNodeId: childStart, nodeTypeId: 0, nodeAppId: 'orders', fieldValueId: 'rowid'},
    ],
    controls: [{flowNodeAppDtos: [{nodeId: 'bbbbbbbbbbbbbbbbbbbbbbbb'}]}],
  });
  return selected;
}

async function batchPlanFor(f, selected) {
  const parent = normalizeBundle(await f.service.readBundle(f.context, parentId));
  const child = normalizeBundle(await f.service.readBundle(f.context, childId));
  return planInsertAfter({flows: {...parent.flows, ...child.flows}}, parentId, childId, batchTargetId, {
    selectedNodeIds: [selected], referenceMapping: {[childStart]: startId},
  });
}

test('batch node copy binds the upstream query and a separate header, preserving all assignments', async () => {
  const f = fixture({mutate: true});
  const selected = prepareBatchCopy(f);
  const original = structuredClone(f.records[childId]);
  const plan = await batchPlanFor(f, selected);
  assert.equal(plan.status, 'candidate');
  assert.equal(plan.sourceBinding.sourceNodeId, queryId);
  const result = await f.service.write(f.context, plan, 'WRITE_ORIGINAL');
  assert.equal(result.created.length, 1);
  const saved = f.records[parentId].flowNodeMap[result.created[0].realId];
  assert.equal(saved.actionId, '1');
  assert.equal(saved.selectNodeId, batchTargetId);
  assert.equal(saved.fields[0].nodeId, batchTargetId);
  assert.equal(saved.fields[0].sureNodeId, batchTargetId);
  assert.equal(saved.fields[0].nodeTypeId, 13);
  assert.equal(saved.fields[1].nodeId, startId);
  assert.equal(saved.fields[0].fieldValueId, 'quantity');
  assert.equal(f.records[parentId].flowNodeMap[batchTargetId].nextId, saved.id);
  assert.equal(saved.nextId, nextId);
  assert.deepEqual(f.records[childId], original);
});

test('batch binding or supplemental worksheet changes invalidate the preview before any write', async () => {
  for (const id of [batchTargetId, startId]) {
    const f = fixture({mutate: true});
    const selected = prepareBatchCopy(f);
    const plan = await batchPlanFor(f, selected);
    f.records[parentId].flowNodeMap[id].appId = 'changed-sheet';
    await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /变化|重新/);
    assert.equal(f.requests.some(request => ['add', 'save'].includes(request.action)), false);
    assert.deepEqual(f.stored, {});
  }
});

test('explicit single-record confirmation still works for legacy data targets', async () => {
  const f = fixture({mutate: true});
  Object.assign(f.records[parentId].flowNodeMap[nextId], {appId: 'orders', appType: 1});
  const parent = normalizeBundle(await f.service.readBundle(f.context, parentId));
  const child = normalizeBundle(await f.service.readBundle(f.context, childId));
  const plan = planInsertAfter({flows: {...parent.flows, ...child.flows}}, parentId, childId, nextId, {confirmSingle: true});
  assert.equal(plan.status, 'candidate');
  const result = await f.service.write(f.context, plan, 'WRITE_ORIGINAL', {confirmSingle: true});
  assert.equal(result.created.length, 1);
});

test('confirmed browser-only insertion keeps continuation and local backup, then rejects replay', async () => {
  const f = fixture({mutate: true});
  const plan = await planFor(f);
  const result = await f.service.write(f.context, plan, 'WRITE_ORIGINAL');
  assert.equal(result.created.length, 1);
  assert.equal(result.verification.continuation, nextId);
  assert.equal(f.records[parentId].flowNodeMap[startId].nextId, '777777777777777777777777');
  const inserted = f.records[parentId].flowNodeMap['777777777777777777777777'];
  assert.equal(inserted.filters[0].conditions[0][0].conditionValues[0].nodeId, startId);
  assert.equal(f.stored[result.backupId].snapshot.structure.flowNodeMap[startId].nextId, nextId);
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /写入记录/);
});

test('backup failure prevents the first mutating request', async () => {
  const f = fixture({mutate: true, failBackup: true});
  const plan = await planFor(f);
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /Storage full/);
  assert.equal(f.requests.some(request => ['add', 'save'].includes(request.action)), false);
});

test('partial write reports created IDs and blocks blind retries', async () => {
  const f = fixture({mutate: true, failSave: true});
  const plan = await planFor(f);
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), error => {
    assert.equal(error.created[0].realId, '777777777777777777777777');
    assert.ok(error.backupId);
    return true;
  });
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /未完成操作/);
  assert.equal(f.requests.filter(request => request.action === 'add').length, 1);
});

test('retry lock can only be cleared after original topology is restored', async () => {
  const f = fixture({mutate: true, failSave: true});
  const plan = await planFor(f);
  let backupId;
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), error => {
    backupId = error.backupId;
    return true;
  });
  const first = await f.service.checkLastWrite(f.context);
  assert.equal(first.safeToRetry, false);
  f.records[parentId] = structuredClone(f.stored[backupId].snapshot.structure);
  const second = await f.service.checkLastWrite(f.context);
  assert.equal(second.safeToRetry, true);
  assert.equal(f.stored[`write:${origin}:${parentId}`].phase, 'cleared');
  assert.equal(f.requests.filter(request => request.action === 'add').length, 1);
});

test('connection is not reported successful when HAP login is expired', async () => {
  const f = fixture();
  f.api.scripting.executeScript = async ({args: [request]}) => [{
    result: request.action === 'probe' ? {ok: true, data: {origin}} : {ok: false, error: '登录已失效'},
  }];
  await assert.rejects(() => f.service.connect(f.context), /登录/);
});

test('recent interrupted requests cannot clear the retry lock', async () => {
  const f = fixture();
  f.stored[`write:${origin}:${parentId}`] = {phase: 'running', startedAt: new Date().toISOString()};
  await assert.rejects(() => f.service.checkLastWrite(f.context), /两分钟/);
  assert.equal(f.requests.length, 0);
});

test('reread rejects query conditions silently discarded by HAP', async () => {
  const f = fixture({mutate: true, dropConditions: true});
  f.records[childId].flowNodeMap[queryId].filters = [];
  f.records[childId].flowNodeMap[queryId].conditions = [[{
    nodeId: queryId, filedId: 'order', conditionId: '9', conditionValues: [{nodeId: childStart, controlId: 'rowid'}],
  }]];
  const plan = await planFor(f);
  await assert.rejects(() => f.service.write(f.context, plan, 'WRITE_ORIGINAL'), /operateCondition/);
  assert.equal(f.stored[`write:${origin}:${parentId}`].phase, 'failed');
});
