// Development-only browser fixture. Never included in distribution packages.
import {createBrowserService} from '../src/browser-service.js';

const origin = 'https://hap.example.test';
const parentId = '111111111111111111111111';
const childId = '222222222222222222222222';
const startId = '333333333333333333333333';
const childStart = '444444444444444444444444';
const queryId = '555555555555555555555555';
const nextId = '666666666666666666666666';
const flows = {
  [parentId]: {id: parentId, name: '客户预订（测试目标）', startEventId: startId, flowNodeMap: {
    [startId]: {id: startId, typeId: 0, name: '客户预订触发', appId: 'orders', appType: 1, nextId},
    [nextId]: {id: nextId, typeId: 6, name: '原后续节点', prveId: startId, nextId: '99'},
  }},
  [childId]: {id: childId, name: '设置食材状态（测试来源）', startEventId: childStart, flowNodeMap: {
    [childStart]: {id: childStart, typeId: 0, name: '子流程开始', appId: 'orders', appType: 1, nextId: queryId},
    [queryId]: {id: queryId, typeId: 13, actionId: '400', name: '查询预订明细', appType: 1, appId: 'lines',
      prveId: childStart, nextId: '99', fields: [], sorts: [], selectNodeId: '', specialNode: {execute: true}},
  }},
};
if (new URLSearchParams(location.search).has('calls')) {
  const callId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  flows[parentId].flowNodeMap[nextId].nextId = callId;
  flows[parentId].flowNodeMap[callId] = {
    id: callId, typeId: 16, name: '调用订单处理', subProcessId: childId,
    selectNodeId: startId, nextExecute: true, prveId: nextId, nextId: '99',
  };
}
if (new URLSearchParams(location.search).has('selection')) {
  const middleId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  const lastId = 'cccccccccccccccccccccccc';
  flows[childId].flowNodeMap[queryId].nextId = middleId;
  flows[childId].flowNodeMap[middleId] = {
    id: middleId, typeId: 6, name: '写入预订备注', appId: 'orders', appType: 1,
    actionId: '2', selectNodeId: childStart, fields: [], prveId: queryId, nextId: lastId,
  };
  flows[childId].flowNodeMap[lastId] = {
    id: lastId, typeId: 6, name: '更新预订状态', appId: 'orders', appType: 1,
    actionId: '2', selectNodeId: queryId, fields: [], prveId: middleId, nextId: '99',
  };
}
let granted = false;
let firstDenial = new URLSearchParams(location.search).has('deny');
const data = {};
const event = () => ({addListener() {}});
const progressListeners = new Set();
const detailDelay = Number(new URLSearchParams(location.search).get('delay')) || 0;
let createdCount = 0;
const api = {
  permissions: {
    contains: async () => granted,
    request: async () => {
      if (firstDenial) { firstDenial = false; return false; }
      granted = true;
      return true;
    },
    onRemoved: event(),
  },
  tabs: {
    get: async () => ({id: 7, url: `${origin}/workflowedit/${parentId}`, title: '客户预订'}),
    query: async () => [{id: 7, active: true, url: `${origin}/workflowedit/${parentId}`, title: '客户预订'}],
    create: async () => {},
    update: async () => {},
    onActivated: event(), onUpdated: event(),
  },
  storage: {local: {
    get: async key => key === null ? structuredClone(data) : {[key]: data[key]},
    set: async values => Object.assign(data, structuredClone(values)),
  }},
  scripting: {executeScript: async ({args: [request]}) => {
    let value;
    if (request.action === 'probe') value = {origin};
    else if (request.action === 'structure' || request.action === 'process') value = flows[request.processId];
    else if (request.action === 'detail') {
      if (detailDelay) await new Promise(resolve => setTimeout(resolve, detailDelay));
      value = flows[request.processId].flowNodeMap[request.payload.nodeId];
    }
    else if (request.action === 'add') {
      const map = flows[request.processId].flowNodeMap;
      const id = (BigInt('0x777777777777777777777777') + BigInt(createdCount++)).toString(16);
      const prev = map[request.payload.prveId];
      map[id] = {id, typeId: request.payload.typeId, name: request.payload.name, prveId: prev.id, nextId: prev.nextId};
      map[prev.nextId].prveId = id;
      prev.nextId = id;
      value = map;
    } else if (request.action === 'save') {
      Object.assign(flows[request.processId].flowNodeMap[request.payload.nodeId], request.payload);
      value = true;
    }
    return [{result: {ok: true, data: structuredClone(value)}}];
  }},
};
const service = createBrowserService(api);
api.runtime = {
  id: 'fixture-extension',
  getURL: file => `/${file}`,
  onMessage: {
    addListener: listener => progressListeners.add(listener),
    removeListener: listener => progressListeners.delete(listener),
  },
  sendMessage: async message => {
    try {
      let result;
      if (message.type === 'CONNECT') result = await service.connect(message.context);
      if (message.type === 'READ') result = await service.readBundle(message.context, message.processId, progress => {
        for (const listener of progressListeners) listener({
          type: 'READ_PROGRESS', requestId: message.requestId, progress,
        }, {id: api.runtime.id});
      });
      if (message.type === 'WRITE') result = await service.write(message.context, message.plan, message.confirmation, message.options);
      if (message.type === 'CHECK_WRITE') result = await service.checkLastWrite(message.context);
      if (message.type === 'BACKUP_LIST') result = Object.entries(data).filter(([key]) => key.startsWith('backup:')).map(([id, backup]) => ({id, ...backup}));
      if (message.type === 'BACKUP_GET') result = data[message.id];
      return {ok: true, data: result};
    } catch (error) { return {ok: false, error: error.message, created: error.created, backupId: error.backupId}; }
  },
};
window.chrome = api;
