export const TERMINALS = new Set(['', '99', null, undefined]);
export const NODE_NAMES = Object.freeze({0: '开始', 1: '分支', 2: '分支路径', 3: '填写', 4: '审批', 5: '抄送', 6: '数据处理', 7: '查询单条', 8: 'API请求', 9: '公式 / 汇总', 12: '延时', 13: '多条数据', 14: '代码块', 16: '子流程', 20: 'PBP', 21: 'JSON解析', 23: '流程参数', 26: '审批流程', 27: '通知', 29: '循环', 30: '返回 / 中止', 35: '跳转', 100: '系统参数'});
export const clone = value => JSON.parse(JSON.stringify(value));
export const typeOf = node => Number(node?.typeId ?? node?.type ?? -1);
export const isHelper = node => typeOf(node) === 100 || (typeOf(node) === 13 && String(node.actionId) === '405');
export const innerId = node => node?.subProcessId || node?.specialNode?.subProcessId || (typeOf(node) === 20 && String(node.actionId) === '500' ? node.appId : '');

export function unwrap(value) {
  for (let count = 0; count < 5; count++) {
    if (!value || typeof value !== 'object') break;
    if (value.flowNodeMap || value.startEventId || value.process || value.structure || value.processes) break;
    if (value.data && typeof value.data === 'object') value = value.data;
    else break;
  }
  return value;
}

function assertSafe(value, depth = 0) {
  if (depth > 80) throw new Error('导入数据嵌套过深。');
  if (!value || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('导入包含不安全的属性名。');
    assertSafe(value[key], depth + 1);
  }
}

export function normalizeFlow(input, fallbackId = '') {
  const wrapper = unwrap(input);
  if (!wrapper || typeof wrapper !== 'object') throw new Error('流程配置必须为 JSON 对象。');
  const process = unwrap(wrapper.process || wrapper);
  const structure = unwrap(wrapper.structure || {});
  const maps = [process.flowNodeMap || {}, structure.flowNodeMap || {}];
  const nodes = Object.create(null);
  for (const map of maps) {
    if (Array.isArray(map) || typeof map !== 'object') throw new Error('flowNodeMap 格式错误。');
    for (const [key, raw] of Object.entries(map)) {
      if (!raw || typeof raw !== 'object') throw new Error('节点配置格式错误。');
      nodes[key] = {...(nodes[key] || {}), ...clone(raw), id: raw.id || key};
    }
  }
  // Node-detail contains full filters/formulas; structure contains child IDs/topology.
  for (const [key, detail] of Object.entries(wrapper.details || {})) {
    if (nodes[key] && detail && typeof detail === 'object') nodes[key] = {...nodes[key], ...clone(unwrap(detail)), id: key};
  }
  if (!Object.keys(nodes).length) throw new Error('没有找到 flowNodeMap；请导入完整流程配置，而非 --summary 输出。');
  if (Object.keys(nodes).length > 1000) throw new Error('单个流程超过 1000 个节点，第一版不处理。');
  const id = wrapper.id || process.id || structure.id || fallbackId;
  const startId = structure.startEventId || process.startEventId || Object.keys(nodes).find(key => typeOf(nodes[key]) === 0);
  if (!id || !startId || !nodes[startId]) throw new Error('缺少流程ID或有效开始节点。');
  const config = unwrap(wrapper.config || process.config || {});
  return {id, name: process.name || wrapper.name || id, startId, nodes, config, raw: clone(wrapper)};
}

export function normalizeBundle(input) {
  assertSafe(input);
  const raw = unwrap(input);
  let entries;
  if (raw?.processes) entries = Array.isArray(raw.processes) ? raw.processes.map(item => [item.id || item.process?.id || '', item]) : Object.entries(raw.processes);
  else if (Array.isArray(raw)) entries = raw.map(item => [item.id || item.process?.id || '', item]);
  else entries = [[raw?.id || '', raw]];
  if (entries.length > 30) throw new Error('一次最多导入 30 条流程。');
  const flows = Object.create(null);
  for (const [id, value] of entries) {
    const flow = normalizeFlow(value, id);
    if (flows[flow.id]) throw new Error(`导入包含重复流程ID：${flow.id}`);
    flows[flow.id] = flow;
  }
  return {parentId: raw?.parentId || entries[0]?.[0] || Object.keys(flows)[0], flows, raw: clone(raw)};
}

export function walkFlow(flow) {
  const rows = [], problems = [], seen = new Set(), active = new Set();
  function visit(id, depth = 0, stop = '', context = []) {
    while (!TERMINALS.has(id) && id !== stop) {
      const node = flow.nodes[id];
      if (!node) { problems.push({code: 'missing_node', message: `连接指向不存在的节点：${id}`}); return; }
      if (active.has(id)) { problems.push({code: 'cycle', message: `流程含有循环连接：${node.name || id}`}); return; }
      if (seen.has(id)) { problems.push({code: 'shared_path', message: `节点被多条路径共用，需要检查汇合关系：${node.name || id}`}); return; }
      seen.add(id); active.add(id);
      rows.push({id, node, depth, context: [...context]});
      const arms = node.flowIds || [];
      if (arms.length) {
        if (typeOf(node) !== 1) problems.push({code: 'unknown_container', message: `未支持的节点容器：${node.name || id}`});
        for (const arm of arms) visit(arm, depth + 1, node.nextId, [...context, arm]);
      }
      active.delete(id);
      const next = node.nextId;
      // Keep ancestors on the path so A → B → A is detected, too.
      if (!TERMINALS.has(next) && seen.has(next) && next !== stop) {
        problems.push({code: 'cycle_or_join', message: `重复连接或循环：${id} → ${next}`}); return;
      }
      id = next;
    }
  }
  visit(flow.startId);
  return {rows, problems, detached: Object.keys(flow.nodes).filter(id => !seen.has(id) && !isHelper(flow.nodes[id]))};
}

export function listCalls(flow) {
  return walkFlow(flow).rows.filter(({node}) => [16, 20].includes(typeOf(node)) && (typeOf(node) !== 20 || String(node.actionId) === '500')).map(({node, depth}) => ({id: node.id, name: node.name || node.id, childId: innerId(node), sourceId: node.selectNodeId || '', type: typeOf(node), depth}));
}

export function parseEditorUrl(value) {
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/workflowedit\/([a-f\d]{24})(?:\/|$)/i);
    return ['http:', 'https:'].includes(url.protocol) && match ? {origin: url.origin, processId: match[1], url: url.href} : null;
  } catch { return null; }
}
