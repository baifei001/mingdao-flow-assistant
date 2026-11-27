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
function fixture({granted = true, moved = false, mutate = false, failSave = false, failBackup = false, dropConditions = false} = {}) {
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
      else if (request.action === 'detail') data = structuredClone(records[request.processId].flowNodeMap[request.payload.nodeId]);
      else if (mutate && request.action === 'add') {
        assert.ok(Object.keys(stored).some(key => key.startsWith('backup:')), 'backup must precede mutation');
        const map = records[request.processId].flowNodeMap;
        const id = '777777777777777777777777';
        const previous = map[request.payload.prveId];
        map[id] = {id, typeId: request.payload.typeId, name: request.payload.name,
          prveId: previous.id, nextId: previous.nextId};
        map[previous.nextId].prveId = id;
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

async function planFor(f) {
  const parent = normalizeBundle(await f.service.readBundle(f.context, parentId));
  const child = normalizeBundle(await f.service.readBundle(f.context, childId));
  return planInsertAfter({flows: {...parent.flows, ...child.flows}}, parentId, childId, startId);
}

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
