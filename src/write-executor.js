import {copyNodeConfig} from './node-config.js';

const CONFIG_KEYS = Object.freeze({
  6: new Set(['name', 'actionId', 'appId', 'appType', 'sourceAppId', 'sourceAppType', 'selectNodeId', 'fields', 'operateCondition', 'sorts', 'executeType', 'random', 'destroy', 'filters', 'execute', 'returnNew', 'ignoreError', 'flowNodeMap']),
  13: new Set(['name', 'actionId', 'appId', 'selectNodeId', 'fields', 'operateCondition', 'sorts', 'random', 'destroy', 'filters', 'numberFieldValue', 'execute']),
});

export function replacePreviewIds(value, mapping) {
  if (Array.isArray(value)) return value.map(item => replacePreviewIds(item, mapping));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replacePreviewIds(item, mapping)]));
  }
  if (typeof value !== 'string') return value;
  let result = Object.hasOwn(mapping, value) ? mapping[value] : value;
  for (const [before, after] of Object.entries(mapping)) {
    result = result.split(`$${before}-`).join(`$${after}-`);
    result = result.split(`{${before}.`).join(`{${after}.`);
    result = result.split(`{${before}-`).join(`{${after}-`);
  }
  return result;
}

export function writeConfigForNode(node, mapping) {
  const raw = replacePreviewIds(copyNodeConfig(node.config || {}), mapping);
  const accepted = CONFIG_KEYS[node.type];
  if (!accepted) throw new Error(`节点类型 ${node.type} 尚未接入写入执行器。`);
  const config = Object.fromEntries(Object.entries(raw).filter(([key]) => accepted.has(key)));
  if (raw.conditions != null && config.operateCondition == null) config.operateCondition = raw.conditions;
  if (raw.specialNode?.execute !== undefined && !Object.hasOwn(config, 'execute')) {
    config.execute = raw.specialNode.execute;
  }
  if (node.type === 13) {
    config.numberFieldValue = raw.numberFieldValue ?? null;
    config.destroy = raw.destroy ?? raw.specialNode?.destroy ?? false;
    config.random = raw.random ?? raw.specialNode?.random ?? false;
  }
  config.actionId ??= raw.actionId || '';
  config.appId ??= raw.appId || '';
  if (node.type !== 13) config.appType ??= raw.appType || 1;
  return config;
}

export function buildNodeAddArgs(profile, processId, node, afterId) {
  if (!/^[a-f\d]{24}$/i.test(String(processId || ''))) throw new Error('父流程 ID 格式不正确。');
  if (!/^[a-f\d]{24}$/i.test(String(afterId || ''))) throw new Error('插入目标节点 ID 格式不正确。');
  const args = ['--profile', profile, 'workflow', 'node', 'add', processId,
    '--type', String(node.type), '--after', afterId, '--name', node.name || '', '--json'];
  if (node.config?.actionId) args.push('--action-id', String(node.config.actionId));
  if (node.config?.appId) args.push('--app-id', String(node.config.appId));
  if (node.config?.appType != null) args.push('--app-type', String(node.config.appType));
  return args;
}

export function buildNodeSaveArgs(profile, processId, realId, node, mapping) {
  const config = writeConfigForNode(node, mapping);
  return ['--profile', profile, 'workflow', 'node', 'save', processId, realId,
    '--type', String(node.type), '--config', JSON.stringify(config), '--name', node.name || '', '--json'];
}

export function extractNodeId(payload) {
  if (!payload || typeof payload !== 'object') return '';
  for (const key of ['nodeId', 'processNodeId', 'id']) {
    if (typeof payload[key] === 'string' && /^[a-f\d]{24}$/i.test(payload[key])) return payload[key];
  }
  for (const value of Object.values(payload)) {
    const found = extractNodeId(value);
    if (found) return found;
  }
  return '';
}

export function validateWriteRequest(plan, confirmation) {
  if (confirmation !== 'WRITE_ORIGINAL') throw new Error('写入确认标记不正确。');
  if (!plan || plan.status !== 'candidate') throw new Error('只有 candidate 方案可以写入。');
  if (plan.stats?.blockers) throw new Error('方案仍有阻塞项，不能写入。');
  if (plan.readOnly !== true || plan.executable !== false) throw new Error('方案状态字段不符合只读写入流程。');
  if (!/^[a-f\d]{24}$/i.test(String(plan.parentId || ''))) throw new Error('方案父流程 ID 格式不正确。');
  if (!/^[a-f\d]{24}$/i.test(String(plan.insertion?.targetId || ''))) throw new Error('方案插入目标 ID 格式不正确。');
  if (!plan.insertedNodes?.length) throw new Error('方案缺少待写入节点。');
}
