import {clone, typeOf, isHelper, innerId, walkFlow, TERMINALS} from './graph.js';
import {copyNodeConfig} from './node-config.js';
import {accessibleNode, recordCardinality, sameRecordSource, updateReferenceMetadata} from './copy-context.js';

const ID_KEYS = new Set(['nodeId', 'selectNodeId', 'sureNodeId', 'sourceNodeId', 'fromNodeId', 'toNodeId', 'fieldNodeId', 'prveId', 'prevId', 'nextId', 'parentId']);
const LITERAL_KEYS = new Set(['fieldId', 'filedId', 'controlId', 'fieldValueId', 'appId', 'worksheetId', 'nodeAppId', 'triggerId', 'subProcessId', 'processId', 'id']);
const SUPPORTED = new Set([1, 2, 6, 7, 9, 13, 21]);
const SECRETS = /^(authorization|access[_-]?token|auth[_-]?token|token|md_pss_id|cookie|set-cookie|password|api[_-]?key|secret|client[_-]?secret)$/i;

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRETS.test(k) ? '[REDACTED]' : redact(v)]));
  if (typeof value === 'string') return value.replace(/md_pss_id\s+[^\s"'<>]+/gi, 'md_pss_id [REDACTED]');
  return value;
}

function tokens(text) {
  const result = [];
  for (const match of text.matchAll(/\$([a-zA-Z\d_]+)-([^$]+)\$|\{([a-zA-Z\d_]+)[.-]([^{}]+)\}/g)) result.push({whole: match[0], id: match[1] || match[3], field: match[2] || match[4]});
  return result;
}

export function inspectReferences(value, visitor, path = '', key = '') {
  if (Array.isArray(value)) return value.forEach((v, i) => inspectReferences(v, visitor, `${path}[${i}]`, key));
  if (value && typeof value === 'object') return Object.entries(value).forEach(([k, v]) => inspectReferences(v, visitor, path ? `${path}.${k}` : k, k));
  if (typeof value !== 'string') return;
  if (ID_KEYS.has(key) && value) visitor({id: value, path, kind: 'node-id', value});
  for (const token of tokens(value)) visitor({id: token.id, field: token.field, path, kind: 'template', value});
}

function inspectUnselectedValues(value, omittedIds, visitor, path = '', key = '') {
  if (Array.isArray(value)) return value.forEach((item, index) => inspectUnselectedValues(item, omittedIds, visitor, `${path}[${index}]`, key));
  if (value && typeof value === 'object') return Object.entries(value).forEach(([name, item]) =>
    inspectUnselectedValues(item, omittedIds, visitor, path ? `${path}.${name}` : name, name));
  if (typeof value === 'string' && omittedIds.has(value) && !ID_KEYS.has(key) && !LITERAL_KEYS.has(key)) {
    visitor({id: value, path});
  }
}

export function rewriteReferences(value, mapping, changes = [], path = '', key = '', unknown = []) {
  if (Array.isArray(value)) {
    if (key === 'flowIds') return value.map((id, i) => replaceId(id, mapping, changes, `${path}[${i}]`));
    return value.map((v, i) => rewriteReferences(v, mapping, changes, `${path}[${i}]`, key, unknown));
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteReferences(v, mapping, changes, path ? `${path}.${k}` : k, k, unknown)]));
  if (typeof value !== 'string') return value;
  // Never rewrite arbitrary script bodies or data literals via global string replacement.
  if (key === 'code') {
    if (Object.keys(mapping).some(id => value.includes(id))) unknown.push({path, message: '代码正文包含旧节点ID，需要人工确认；未修改代码。'});
    return value;
  }
  if (ID_KEYS.has(key)) return replaceId(value, mapping, changes, path);
  let updated = value;
  for (const token of tokens(value)) {
    if (!Object.hasOwn(mapping, token.id)) continue;
    const replacement = token.whole.replace(token.id, mapping[token.id]);
    updated = updated.split(token.whole).join(replacement);
  }
  if (updated !== value) changes.push({path, before: value, after: updated});
  if (Object.hasOwn(mapping, value) && !LITERAL_KEYS.has(key) && !ID_KEYS.has(key)) unknown.push({path, message: `发现未识别的节点引用字段 ${key}，保持原值，需人工确认。`});
  return updated;
}

function replaceId(id, mapping, changes, path) {
  if (!Object.hasOwn(mapping, id) || mapping[id] === id) return id;
  changes.push({path, before: id, after: mapping[id]});
  return mapping[id];
}

export function planInline(bundle, parentId, callId, options = {}) {
  const parent = bundle.flows[parentId];
  if (!parent) throw new Error('没有找到父流程。');
  const call = parent.nodes[callId];
  if (!call || ![16, 20].includes(typeOf(call))) throw new Error('请选择子流程或PBP调用节点。');
  const issues = [], changes = [], unknown = [];
  const issue = (severity, code, message, nodeId = '') => issues.push({severity, code, message, nodeId});
  const childId = innerId(call), child = bundle.flows[childId];
  const sourceId = call.selectNodeId || call.specialNode?.selectNodeId || '';
  const source = parent.nodes[sourceId];
  const base = {schemaVersion: 1, kind: 'mingdao-inline-review-plan', readOnly: true, executable: false,
    parentId, parentName: parent.name, callId, callName: call.name, childId, childName: child?.name || childId,
    sourceId, sourceName: source?.name || sourceId, issues, changes, nodeMapping: {}, insertedNodes: [],
    before: [], after: [], parentPatches: [], executionGuard: {kind: 'source-record-exists', sourceNodeId: sourceId, onEmpty: 'skip-to-continuation', continuation: call.nextId || ''},
    note: '符号ID仅用于本地预览；导出不是可直接提交的API请求，也不证明执行结果等价。'};
  const finish = () => ({...base, status: issues.some(i => i.severity === 'blocker') ? 'blocked' : issues.some(i => i.severity === 'review') ? 'review' : 'candidate',
    stats: {inserted: base.insertedNodes.length, references: changes.length, blockers: issues.filter(i => i.severity === 'blocker').length, reviews: issues.filter(i => i.severity === 'review').length}});
  if (typeOf(call) === 20) issue('blocker', 'pbp_not_supported', '第一版仅展开普通子流程。PBP的输入/输出契约需单独转换，当前只展示原调用。', callId);
  const parentWalk = walkFlow(parent);
  base.before = parentWalk.rows.map(row => ({id: row.id, name: row.node.name || row.id, type: typeOf(row.node), depth: row.depth}));
  for (const p of parentWalk.problems) issue('blocker', p.code, `父流程：${p.message}`);
  const callRow = parentWalk.rows.find(row => row.id === callId);
  if (!callRow) issue('blocker', 'unreachable_call', '所选调用不在父流程可达路径上。');
  if (!child) { issue('blocker', 'missing_child', '尚未读取被调用子流程。请读取所选调用，或导入同时包含父、子流程的快照。'); return finish(); }
  const childWalk = walkFlow(child);
  for (const p of childWalk.problems) issue('blocker', p.code, `子流程：${p.message}`);
  if (childWalk.detached.length) issue('review', 'detached_nodes', `子流程有 ${childWalk.detached.length} 个未连接节点，不会纳入展开，请确认。`);
  if (!source) issue('blocker', 'missing_source', '没有找到父流程传入子流程的数据源节点。');
  const sourceRow = parentWalk.rows.find(row => row.id === sourceId);
  if (source && (!sourceRow || parentWalk.rows.indexOf(sourceRow) >= parentWalk.rows.indexOf(callRow) || !sourceRow.context.every((id, i) => callRow?.context[i] === id))) issue('blocker', 'source_scope', '数据源不在调用之前的可访问路径上。');
  const wait = call.nextExecute ?? call.specialNode?.nextExecute;
  if (wait !== true) issue('blocker', 'not_waiting', wait === false ? '原调用不等待子流程完成，直接串接会改变并发顺序。' : '未读取到“等待子流程完成”设置，不能认定可直接串接。');
  const sourceType = typeOf(source);
  const knownSingle = sourceType === 7 || (sourceType === 0 && [1, 6, 8, 9].includes(Number(source?.appType)));
  if (sourceType === 13 || (sourceType === 0 && !knownSingle)) issue('blocker', 'collection_source', '数据源属于多条/数组或无法确认的触发类型。即使这次只有一行，第一版也不按单记录直接展开。');
  else if (!knownSingle && !options.confirmSingle) issue('review', 'confirm_single', '请确认该调用的数据源在业务上始终为单条记录。');
  if (call.executeAll === true || call.specialNode?.executeAll === true) issue('blocker', 'batch_call', '调用启用了批量执行，不能直接展开为单次节点链。');
  if ((call.fields || []).length || (call.specialNode?.fields || []).length) issue('blocker', 'passed_parameters', '调用配置了传参；第一版保留参数清单，需要显式映射后才能合并。');
  for (const key of ['triggerType', 'processIds']) {
    if (JSON.stringify(child.config?.[key] ?? null) !== JSON.stringify(parent.config?.[key] ?? null)) issue('review', 'different_process_config', `父子流程的 ${key} 配置不同，可能改变后续触发行为。`);
  }
  const childStart = child.nodes[child.startId];
  const selectedRows = childWalk.rows.filter(row => row.id !== child.startId && !isHelper(row.node));
  const mapping = Object.create(null);
  mapping[child.startId] = sourceId;
  const namespace = `preview_${callId}_`;
  for (const {node} of selectedRows) mapping[node.id] = namespace + node.id;
  const helperIds = new Set(Object.keys(child.nodes).filter(id => isHelper(child.nodes[id])));
  for (const id of helperIds) {
    const n = child.nodes[id];
    const match = Object.values(parent.nodes).find(p => isHelper(p) && (p.alias && p.alias === n.alias || p.name && p.name === n.name));
    if (match) mapping[id] = match.id;
  }
  base.nodeMapping = {...mapping};
  if (TERMINALS.has(childStart.nextId) || !selectedRows.length) issue('review', 'empty_child', '子流程没有可展开的业务节点。');
  for (const {node} of selectedRows) {
    if (!SUPPORTED.has(typeOf(node))) issue('blocker', 'unsupported_node', `节点“${node.name || node.id}”类型 ${typeOf(node)} 尚不支持等价展开。`, node.id);
    if (node.isException || node.exceptionId || node.exceptionFlowId) issue('blocker', 'exception_scope', '存在异常处理路径，需要保留原异常作用范围。', node.id);
    inspectReferences(node, ref => {
      if (helperIds.has(ref.id)) issue('blocker', 'helper_scope', `“${node.name || node.id}”引用子流程独立的系统/局部参数，不能直接借用父流程参数。`, node.id);
      else if (!TERMINALS.has(ref.id) && !Object.hasOwn(mapping, ref.id) && ref.kind !== 'node-id' /* templates must always resolve */) issue('blocker', 'unresolved_template', `“${node.name || node.id}”引用了未识别节点：${ref.id}`, node.id);
      else if (ref.kind === 'node-id' && !TERMINALS.has(ref.id) && !child.nodes[ref.id] && !['id', 'parentId'].includes(ref.path.split('.').at(-1))) issue('blocker', 'unresolved_reference', `“${node.name || node.id}”引用了子流程外节点：${ref.id}`, node.id);
      if (ref.id === child.startId && (['caid','uaid','ctime','utime','wfcaid','wfctime','wfname'].includes(ref.field))) issue('review', 'trigger_context', `“${node.name || node.id}”使用触发身份/时间字段 ${ref.field}，需核对与父数据源的差别。`, node.id);
    });
  }
  // Parent consumers of a call result cannot be guessed to mean the source record.
  for (const {node} of parentWalk.rows) {
    if (node.id === callId) continue;
    inspectReferences(node, ref => {
      if (ref.id === callId && !/(^|\.)(nextId|prveId|prevId|parentId)$/.test(ref.path)) issue('blocker', 'parent_consumes_call', `父流程节点“${node.name || node.id}”使用调用节点的输出，需明确结果映射。`, node.id);
    });
  }
  for (const row of selectedRows) {
    const config = rewriteReferences(clone(row.node), mapping, changes, `nodes.${row.id}`, '', unknown);
    config.id = mapping[row.id];
    config.alias = ''; // native aliases must be re-issued; exported symbolic ID is the stable review key
    if (row.depth === 0 && TERMINALS.has(row.node.nextId)) config.nextId = call.nextId || '';
    if (row.depth === 0 && row.node.prveId === child.startId) config.prveId = call.prveId || '';
    base.insertedNodes.push({oldId: row.id, previewId: config.id, name: config.name || row.id, type: typeOf(row.node), depth: row.depth, config});
  }
  for (const p of unknown) issue('review', 'unmapped_value', `${p.message} 位置：${p.path}`);
  const entry = mapping[childStart.nextId] || call.nextId || '';
  base.executionGuard.entry = entry;
  const guardId = `guard_${callId}`;
  for (const {node} of parentWalk.rows) {
    if (node.id !== callId && node.nextId === callId) base.parentPatches.push({nodeId: node.id, field: 'nextId', before: callId, after: guardId});
    if (node.id !== callId && node.prveId === callId) base.parentPatches.push({nodeId: node.id, field: 'prveId', before: callId, after: 'GUARDED_JOIN'});
  }
  base.after = base.before.flatMap(row => row.id !== callId ? [row] : [
    {id: guardId, name: '数据源存在才执行（待配置保护分支）', type: 1, depth: row.depth, virtual: true},
    ...base.insertedNodes.map(n => ({id: n.previewId, name: n.name, type: n.type, depth: row.depth + n.depth + 1, inserted: true}))
  ]);
  issue('info', 'readonly_plan', '本结果是本地合并设计稿，含符号节点ID和数据源存在性保护要求；没有向平台提交。');
  issue('info', 'verify_execution', '候选方案需在独立测试环境核对分支、空记录、失败范围、触发身份和字段结果。');
  return finish();
}

export function planInsertAfter(bundle, parentId, childId, targetId, options = {}) {
  const parent = bundle.flows[parentId];
  const child = bundle.flows[childId];
  const target = parent?.nodes[targetId];
  const issues = [], changes = [], unknown = [];
  const issue = (severity, code, message, nodeId = '') => issues.push({severity, code, message, nodeId});
  const base = {
    schemaVersion: 1,
    kind: 'mingdao-cross-flow-insert-plan',
    readOnly: true,
    executable: false,
    parentId,
    parentName: parent?.name || parentId,
    childId,
    childName: child?.name || childId,
    insertion: {targetId, targetName: target?.name || targetId, position: 'after'},
    selection: {mode: 'all'},
    referenceMapping: {},
    referenceBindings: [],
    issues,
    changes,
    nodeMapping: {},
    insertedNodes: [],
    before: [],
    after: [],
    parentPatches: [],
    executionGuard: {kind: 'target-record-exists', sourceNodeId: targetId, onEmpty: 'skip-to-continuation', continuation: target?.nextId || ''},
    note: '符号ID仅用于本地预览；导出不是可直接提交的API请求，也不证明执行结果等价。',
  };
  const finish = () => ({
    ...base,
    status: issues.some(item => item.severity === 'blocker')
      ? 'blocked'
      : issues.some(item => item.severity === 'review') ? 'review' : 'candidate',
    stats: {
      inserted: base.insertedNodes.length,
      references: changes.length,
      blockers: issues.filter(item => item.severity === 'blocker').length,
      reviews: issues.filter(item => item.severity === 'review').length,
    },
  });
  if (!parent) {
    issue('blocker', 'missing_parent', '没有找到目标父流程。');
    return finish();
  }
  if (!child) {
    issue('blocker', 'missing_child', '没有找到要展开的子流程。');
    return finish();
  }
  if (!target) {
    issue('blocker', 'missing_target', '没有找到目标插入节点。', targetId);
    return finish();
  }
  const parentWalk = walkFlow(parent);
  const childWalk = walkFlow(child);
  base.before = parentWalk.rows.map(row => ({id: row.id, name: row.node.name || row.id, type: typeOf(row.node), depth: row.depth}));
  for (const problem of parentWalk.problems) issue('blocker', problem.code, `父流程：${problem.message}`);
  for (const problem of childWalk.problems) issue('blocker', problem.code, `子流程：${problem.message}`);
  if (!parentWalk.rows.some(row => row.id === targetId)) issue('blocker', 'unreachable_target', '目标插入节点不在父流程可达路径上。', targetId);
  if (childWalk.detached.length) issue('review', 'detached_nodes', `子流程有 ${childWalk.detached.length} 个未连接节点，不会纳入展开，请确认。`);
  const childStart = child.nodes[child.startId];
  const availableRows = childWalk.rows.filter(row => row.id !== child.startId && !isHelper(row.node));
  const partial = options.selectedNodeIds !== undefined;
  let selectedRows = availableRows;
  if (partial) {
    base.selection = {mode: 'selected', nodeIds: []};
    const requested = options.selectedNodeIds;
    const availableIds = new Set(availableRows.map(row => row.id));
    if (!Array.isArray(requested) || !requested.length || requested.length > availableRows.length
      || new Set(requested).size !== requested.length
      || requested.some(id => typeof id !== 'string' || !availableIds.has(id))) {
      issue('blocker', 'invalid_selection', '请选择至少一个有效的来源业务节点；已删除、重复或开始节点不能作为复制范围。');
      return finish();
    }
    const requestedIds = new Set(requested);
    selectedRows = availableRows.filter(row => requestedIds.has(row.id));
    base.selection.nodeIds = selectedRows.map(row => row.id);
  }
  const scopedRows = partial ? selectedRows : childWalk.rows;
  if (scopedRows.some(row => row.depth > 0 || row.node.flowIds?.length || [1, 2].includes(typeOf(row.node)))) {
    issue('blocker', 'branch_insertion_not_supported', '本次复制范围包含分支或分支内节点，当前只支持主链业务节点。');
  }
  let source = childStart;
  const selectedIds = new Set(selectedRows.map(row => row.id));
  const upstreamId = selectedRows[0]?.node.selectNodeId;
  if (partial && upstreamId && !selectedIds.has(upstreamId)
    && accessibleNode(childWalk.rows, upstreamId, selectedRows[0].id)
    && sameRecordSource(child.nodes[upstreamId], target)) {
    source = child.nodes[upstreamId];
  }
  const sourceMatches = sameRecordSource(source, target);
  base.sourceBinding = {
    sourceNodeId: source.id, sourceName: source.name || source.id,
    targetNodeId: targetId, targetName: target.name || targetId,
    appId: source.appId || '', appType: source.appType ?? null,
    cardinality: recordCardinality(source), validated: sourceMatches,
  };
  const sourceType = typeOf(target);
  const knownSingle = recordCardinality(target) === 'single';
  const matchingMany = partial && sourceMatches && recordCardinality(source) === 'many';
  if (sourceType === 0 && !sourceMatches) {
    issue('blocker', 'trigger_target', '目标触发节点与来源数据源无法确认一致。', targetId);
  }
  if (recordCardinality(target) === 'many' && !matchingMany) issue('blocker', 'collection_source', '插入点输出多条记录，需与所选节点原来使用的上游多条数据源匹配，不能替换单条开始记录。', targetId);
  else if (!knownSingle && !matchingMany && !options.confirmSingle) issue('review', 'confirm_single', '请确认目标节点输出在业务上始终是单条记录。', targetId);
  const mapping = Object.create(null);
  mapping[source.id] = targetId;
  const namespace = `preview_insert_${targetId}_`;
  for (const {node} of selectedRows) mapping[node.id] = namespace + node.id;
  const externalIds = new Set();
  for (const row of selectedRows) inspectReferences(copyNodeConfig(row.node), ref => {
    if (ref.kind === 'node-id' && ['nextId', 'prveId', 'prevId'].includes(ref.path)) return;
    if (child.nodes[ref.id] && !selectedIds.has(ref.id) && ref.id !== source.id && !isHelper(child.nodes[ref.id])) externalIds.add(ref.id);
  });
  const requestedMapping = options.referenceMapping === undefined ? {} : options.referenceMapping;
  if (!requestedMapping || typeof requestedMapping !== 'object' || Array.isArray(requestedMapping)) {
    issue('blocker', 'invalid_binding', '数据引用对应关系格式错误，请重新选择。');
  } else {
    for (const [id, parentNodeId] of Object.entries(requestedMapping).sort(([a], [b]) => a.localeCompare(b))) {
      if (!externalIds.has(id) || typeof parentNodeId !== 'string'
        || !accessibleNode(parentWalk.rows, parentNodeId, targetId)
        || !sameRecordSource(child.nodes[id], parent.nodes[parentNodeId])) {
        issue('blocker', 'invalid_binding', '数据引用必须对应插入位置之前、同工作表且记录类型相同的节点，请重新选择。', id);
      } else {
        mapping[id] = parentNodeId;
        base.referenceMapping[id] = parentNodeId;
      }
    }
  }
  base.referenceBindings = [...externalIds].map(id => ({
    sourceId: id, sourceName: child.nodes[id].name || id, cardinality: recordCardinality(child.nodes[id]),
    targetId: base.referenceMapping[id] || '',
    candidates: parentWalk.rows.filter(row => accessibleNode(parentWalk.rows, row.id, targetId)
      && sameRecordSource(child.nodes[id], row.node)).map(row => ({id: row.id, name: row.node.name || row.id})),
  }));
  base.nodeMapping = {...mapping};
  const referenceTargets = Object.create(null);
  for (const id of [targetId, ...Object.values(base.referenceMapping)]) referenceTargets[id] = parent.nodes[id];
  const omittedIds = new Set(Object.keys(child.nodes).filter(id => !Object.hasOwn(mapping, id)));
  if (!selectedRows.length || TERMINALS.has(childStart?.nextId)) issue('review', 'empty_child', '子流程没有可展开的业务节点。');
  const helperIds = new Set(Object.keys(child.nodes).filter(id => isHelper(child.nodes[id])));
  for (const id of helperIds) {
    const node = child.nodes[id];
    const match = Object.values(parent.nodes).find(item => isHelper(item) && (
      item.alias && item.alias === node.alias || item.name && item.name === node.name
    ));
    if (match) mapping[id] = match.id;
  }
  for (const {node} of selectedRows) {
    if (!SUPPORTED.has(typeOf(node))) issue('blocker', 'unsupported_node', `节点“${node.name || node.id}”类型 ${typeOf(node)} 尚不支持等价展开。`, node.id);
    if (node.isException || node.exceptionId || node.exceptionFlowId) issue('blocker', 'exception_scope', '存在异常处理路径，需要保留原异常作用范围。', node.id);
    const dependencies = new Map();
    const nodeConfig = copyNodeConfig(node);
    inspectReferences(nodeConfig, ref => {
      if (partial && ref.kind === 'node-id' && ['nextId', 'prveId', 'prevId'].includes(ref.path)) return;
      if (partial && omittedIds.has(ref.id) && !helperIds.has(ref.id)) {
        const paths = dependencies.get(ref.id) || [];
        paths.push(ref.path);
        dependencies.set(ref.id, paths);
        return;
      }
      if (helperIds.has(ref.id)) issue('blocker', 'helper_scope', `“${node.name || node.id}”引用子流程独立的系统/局部参数，不能直接借用父流程参数。`, node.id);
      else if (!TERMINALS.has(ref.id) && !Object.hasOwn(mapping, ref.id) && ref.kind !== 'node-id') issue('blocker', 'unresolved_template', `“${node.name || node.id}”引用了未识别节点：${ref.id}`, node.id);
      else if (ref.kind === 'node-id' && !TERMINALS.has(ref.id) && !child.nodes[ref.id] && !['id', 'parentId'].includes(ref.path.split('.').at(-1))) issue('blocker', 'unresolved_reference', `“${node.name || node.id}”引用了子流程外节点：${ref.id}`, node.id);
    });
    for (const [id, paths] of dependencies) issue('blocker', 'unselected_dependency',
      `“${node.name || node.id}”依赖未勾选的节点“${child.nodes[id]?.name || id}”（${paths.length} 处引用）。请一并勾选，或在“数据引用对应关系”中选择目标节点。位置：${paths.slice(0, 3).join('、')}`, node.id);
    if (partial) inspectUnselectedValues(nodeConfig, omittedIds, ref => {
      issue('review', 'unselected_value', `“${node.name || node.id}”的 ${ref.path} 含有未勾选节点“${child.nodes[ref.id]?.name || ref.id}”的编号，无法确认是否为数据引用，暂不写入。`, node.id);
    });
  }
  for (const [index, row] of selectedRows.entries()) {
    const rewritten = rewriteReferences(clone(copyNodeConfig(row.node)), mapping, changes, `nodes.${row.id}`, '', unknown);
    const config = updateReferenceMetadata(rewritten, referenceTargets);
    config.id = mapping[row.id];
    config.alias = '';
    config.nextId = selectedRows[index + 1] ? mapping[selectedRows[index + 1].id] : target.nextId || '';
    config.prveId = index ? mapping[selectedRows[index - 1].id] : targetId;
    if (Object.hasOwn(config, 'prevId')) config.prevId = config.prveId;
    base.insertedNodes.push({
      oldId: row.id,
      previewId: config.id,
      name: config.name || row.id,
      type: typeOf(row.node),
      depth: row.depth,
      config,
    });
  }
  for (const item of unknown) issue('review', 'unmapped_value', `${item.message} 位置：${item.path}`);
  const entry = base.insertedNodes[0]?.previewId || target.nextId || '';
  base.executionGuard.entry = entry;
  if (selectedRows.length) base.parentPatches.push({nodeId: targetId, field: 'nextId', before: target.nextId || '', after: entry});
  base.after = base.before.flatMap(row => row.id !== targetId ? [row] : [
    row,
    ...base.insertedNodes.map(node => ({id: node.previewId, name: node.name, type: node.type, depth: row.depth + node.depth + 1, inserted: true})),
  ]);
  issue('info', 'readonly_plan', '本结果是本地跨流程展开设计稿，没有向平台提交。');
  issue('info', 'verify_execution', '候选方案需在独立测试环境核对空记录、失败范围、触发身份和字段结果。');
  return finish();
}
