import {isHelper, listCalls, NODE_NAMES, parseEditorUrl, walkFlow} from './src/graph.js';
import {extensionRequest, workflowId} from './src/browser-client.js';
import {writablePlanError} from './src/browser-service.js';
import {planInline, planInsertAfter} from './src/planner.js';
import {parseSnapshotText, serializePlan} from './src/io.js';
import {planTitle, retainSelection, sourceReadState} from './src/ui-state.js';
import {recordCardinality} from './src/copy-context.js';

const $ = selector => document.querySelector(selector);
const state = {
  bundle: null, parentBundle: null, childBundle: null, plan: null, context: null,
  connected: false, busy: false, consumed: false, mode: 'insert',
  copyScope: 'all', selectionSourceId: '', selectedNodeIds: new Set(),
  referenceMapping: {},
};

const sampleParent = {
  parentId: 'parent',
  processes: [{
    id: 'parent',
    name: '父流程示例',
    startEventId: 'p-start',
    flowNodeMap: {
      'p-start': {id: 'p-start', typeId: 0, name: '开始', nextId: 'source'},
      source: {id: 'source', typeId: 7, name: '获取订单', nextId: 'call'},
      call: {id: 'call', typeId: 16, name: '处理订单子流程', subProcessId: 'child', selectNodeId: 'source', nextExecute: true, nextId: 'after'},
      after: {id: 'after', typeId: 6, name: '后续更新', nextId: ''},
    },
  }],
};
const sampleChild = {
  processes: [{
    id: 'child',
    name: '订单处理示例',
    startEventId: 'c-start',
    flowNodeMap: {
      'c-start': {id: 'c-start', typeId: 0, name: '子流程开始', nextId: 'query'},
      query: {id: 'query', typeId: 7, name: '查询库存', nextId: 'update'},
      update: {id: 'update', typeId: 6, name: '更新订单', nextId: ''},
    },
  }],
};

function setStatus(target, message, tone = 'neutral') {
  target.className = `status ${tone}`;
  target.textContent = message;
}

function timeLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date());
}

function announce(message, tone = 'neutral') {
  const target = $('#operation-status');
  target.className = `operation-status ${tone}`;
  target.textContent = `${timeLabel()} · ${message}`;
}

async function readWithProgress(processId, role) {
  const started = performance.now();
  let progress = {phase: 'structure'};
  const showProgress = () => {
    const elapsed = Math.floor((performance.now() - started) / 1000);
    const detail = progress.phase === 'details'
      ? `节点 ${progress.completed}/${progress.total}`
      : progress.phase === 'complete' ? '整理读取结果' : '读取流程结构';
    announce(`${role}${progress.name ? `“${progress.name}”` : ''}：${detail} · 已用 ${elapsed} 秒`);
  };
  showProgress();
  const timer = setInterval(showProgress, 1000);
  try {
    return await extensionRequest('READ', {context: state.context, processId}, value => {
      progress = value;
      showProgress();
    });
  } finally {
    clearInterval(timer);
  }
}

function renderDirection() {
  const parent = state.parentBundle?.flows[state.parentBundle.parentId];
  const call = parent && listCalls(parent).find(item => item.id === $('#call-select').value);
  const child = state.childBundle?.flows[state.childBundle.parentId];
  const target = parent?.nodes[$('#target-select').value];
  const range = child ? (state.copyScope === 'selected' ? `已勾选的 ${state.selectedNodeIds.size} 个节点` : '全部业务节点') : '';
  $('#transfer-direction').textContent = state.mode === 'inline'
    ? `在“${parent?.name || '未读取的接收流程'}”中展开“${call?.name || '未选择的子流程调用'}”（仅预览）。`
    : `从“${child?.name || '未读取的复制来源'}”复制${range} → 插入“${parent?.name || '未读取的接收流程'}”的“${target?.name || '未选择的节点'}”之后。`;
}

function renderSourceNodes() {
  const child = state.childBundle?.flows[state.childBundle.parentId];
  $('#copy-range').hidden = state.mode !== 'insert' || !child;
  const list = $('#source-node-list');
  list.replaceChildren();
  if (!child) return;
  const rows = walkFlow(child).rows.filter(row => row.id !== child.startId && !isHelper(row.node));
  if (state.selectionSourceId !== child.id) {
    state.selectionSourceId = child.id;
    state.selectedNodeIds.clear();
    clearReferenceBindings();
  }
  const available = new Set(rows.map(row => row.id));
  state.selectedNodeIds = new Set([...state.selectedNodeIds].filter(id => available.has(id)));
  for (const [index, row] of rows.entries()) {
    const label = document.createElement('label');
    label.className = 'source-node-row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.nodeId = row.id;
    checkbox.checked = state.selectedNodeIds.has(row.id);
    checkbox.disabled = state.busy;
    const text = document.createElement('span');
    text.textContent = `${index + 1}. ${row.node.name || row.id}`;
    const detail = document.createElement('small');
    const type = typeOfNode(row.node);
    detail.textContent = `${NODE_NAMES[type] || `类型 ${type}`}${[6, 13].includes(type) ? '' : ' · 暂不支持写入'}`;
    text.append(detail);
    label.append(checkbox, text);
    list.append(label);
  }
  updateSelectionStatus(rows.length);
}

function updateSelectionStatus(total = $('#source-node-list').children.length) {
  const selected = state.copyScope === 'selected';
  $('#node-picker').hidden = !selected;
  setStatus($('#node-selection-status'), selected
    ? `已勾选 ${state.selectedNodeIds.size} / ${total} 个节点 · 按来源流程顺序插入`
    : `将复制全部 ${total} 个业务节点`,
  selected && !state.selectedNodeIds.size ? 'warning' : 'neutral');
  renderDirection();
}

function clearReferenceBindings({keepMapping = false} = {}) {
  if (!keepMapping) state.referenceMapping = {};
  $('#reference-controls').hidden = true;
  $('#source-binding-status').hidden = true;
  $('#reference-mapping-list').replaceChildren();
}

function renderReferenceBindings(plan) {
  const binding = plan.sourceBinding;
  $('#source-binding-status').hidden = !binding;
  if (binding) {
    setStatus($('#source-binding-status'),
      `数据源替换：来源“${binding.sourceName}” → 接收“${binding.targetName}” · ${{many: '多条记录', single: '单条记录'}[binding.cardinality] || '记录类型待确认'}${binding.validated ? ' · 工作表一致' : ' · 数据源尚需核对'}`,
      binding.validated ? 'success' : 'warning');
  }
  const bindings = plan.referenceBindings || [];
  $('#reference-controls').hidden = !bindings.length;
  const list = $('#reference-mapping-list');
  list.replaceChildren();
  for (const item of bindings) {
    const field = document.createElement('label');
    field.className = 'field';
    const title = document.createElement('span');
    title.textContent = `来源“${item.sourceName}”的数据改从哪个目标节点取？`;
    const select = document.createElement('select');
    select.dataset.sourceId = item.sourceId;
    select.add(new Option(item.candidates.length ? '请选择目标流程已有节点' : '没有同工作表、同记录类型的可用节点', ''));
    for (const node of item.candidates) select.add(new Option(node.name, node.id));
    select.value = item.targetId || '';
    select.disabled = state.busy || !item.candidates.length;
    select.dataset.unavailable = item.candidates.length ? '' : 'true';
    field.append(title, select);
    list.append(field);
  }
}

function setBusy(button, busy, busyLabel) {
  if (!button) return;
  if (busy) {
    button.dataset.idleLabel ||= button.textContent;
    button.disabled = true;
    button.textContent = busyLabel;
  } else {
    if (button.dataset.idleLabel) button.textContent = button.dataset.idleLabel;
  }
  state.busy = busy;
  updateControls();
}

function updateControls() {
  for (const id of ['connect-site', 'refresh-page', 'read-current', 'read-child', 'analyze', 'load-sample', 'clear', 'export', 'backup-refresh', 'backup-export', 'write-check']) {
    const button = $(`#${id}`);
    button.disabled = state.busy;
  }
  $('#connect-site').disabled ||= !state.context;
  $('#read-current').disabled ||= !state.connected;
  $('#write-check').disabled ||= !state.connected;
  const sourceRead = sourceReadState({
    busy: state.busy, hasContext: !!state.context, connected: state.connected,
    mode: state.mode, hasParent: !!state.parentBundle, hasCall: !!$('#call-select').value,
    sourceValue: $('#child-process-id').value,
  });
  $('#read-child').disabled = sourceRead.disabled;
  $('#read-child').title = sourceRead.hint;
  $('#read-child-hint').textContent = sourceRead.hint;
  $('#read-child-hint').hidden = !sourceRead.hint;
  $('#export').disabled ||= !state.plan;
  $('#backup-export').disabled ||= !$('#backup-select').value;
  $('#write').disabled = state.busy || state.consumed || !state.connected
    || !state.plan || !!writablePlanError(state.plan) || !$('#confirm-write').checked;
  for (const id of ['parent-json', 'child-json', 'child-process-id', 'confirm-single', 'confirm-write']) $(`#${id}`).disabled = state.busy;
  for (const radio of document.querySelectorAll('[name="merge-mode"]')) radio.disabled = state.busy;
  for (const control of document.querySelectorAll('#copy-range input, #copy-range button')) control.disabled = state.busy;
  for (const select of document.querySelectorAll('#reference-controls select')) select.disabled = state.busy || select.dataset.unavailable === 'true';
  const insertionTarget = state.parentBundle?.flows[state.parentBundle.parentId]?.nodes[$('#target-select').value];
  const showSingleConfirmation = state.mode === 'inline' || (!!insertionTarget && !recordCardinality(insertionTarget));
  $('#confirm-single-row').hidden = !showSingleConfirmation;
  if (!showSingleConfirmation) $('#confirm-single').checked = false;
  if (state.busy) { $('#target-select').disabled = true; $('#call-select').disabled = true; }
  else {
    $('#target-select').disabled = !state.parentBundle;
    $('#call-select').disabled = !state.bundle || !listCalls(state.bundle.flows[state.bundle.parentId]).length;
  }
  renderDirection();
}

function invalidatePreview() {
  state.plan = null;
  state.consumed = false;
  $('#result').hidden = true;
  $('#confirm-write').checked = false;
  updateControls();
}

function renderCalls() {
  const select = $('#call-select');
  const preferred = select.value;
  select.replaceChildren();
  const calls = state.bundle ? listCalls(state.bundle.flows[state.bundle.parentId]) : [];
  if (!calls.length) {
    select.add(new Option('没有找到可展开的子流程调用', ''));
    select.disabled = true;
    return;
  }
  for (const call of calls) select.add(new Option(`${call.name} · ${call.childId || '未读取子流程'}`, call.id));
  select.value = retainSelection(calls.map(call => call.id), preferred) || calls[0].id;
  select.disabled = false;
}

function renderTargets() {
  const select = $('#target-select');
  const preferred = select.value;
  select.replaceChildren();
  const parent = state.parentBundle?.flows[state.parentBundle.parentId];
  const rows = parent ? walkFlow(parent).rows.filter(row => !isHelper(row.node)) : [];
  if (!rows.length) {
    select.add(new Option('先读取接收流程', ''));
    select.disabled = true;
    return;
  }
  select.add(new Option('请选择接收流程中的节点', ''));
  for (const row of rows) {
    select.add(new Option(`${row.node.name || row.id} · ${NODE_NAMES[typeOfNode(row.node)] || `类型 ${typeOfNode(row.node)}`}`, row.id));
  }
  select.value = retainSelection(rows.map(row => row.id), preferred);
  select.disabled = false;
}

function typeOfNode(node) {
  return Number(node?.typeId ?? node?.type ?? -1);
}

function mergeBundles(parentBundle, childBundle) {
  const flows = {...parentBundle.flows};
  if (childBundle) Object.assign(flows, childBundle.flows);
  return {parentId: parentBundle.parentId, flows};
}

function readInputs() {
  const parentBundle = parseSnapshotText($('#parent-json').value, '接收流程快照');
  const childText = $('#child-json').value.trim();
  const childBundle = childText ? parseSnapshotText(childText, '复制来源快照') : null;
  state.parentBundle = parentBundle;
  state.childBundle = childBundle;
  state.bundle = mergeBundles(parentBundle, childBundle);
  renderCalls();
  renderTargets();
  renderSourceNodes();
  $('#destination-label').textContent = `将被修改：${parentBundle.flows[parentBundle.parentId].name} · ${parentBundle.parentId}`;
  renderDirection();
  setStatus($('#input-status'), '快照已读取，请核对复制方向和插入位置。', 'success');
}

async function connectSite() {
  if (!state.context || state.busy) return;
  const context = {...state.context};
  const permission = chrome.permissions.request({origins: [`${context.origin}/*`]});
  const button = $('#connect-site');
  setBusy(button, true, '连接中…');
  try {
    if (!await permission) throw new Error('未授权当前站点，可点击连接重新申请。');
    await extensionRequest('CONNECT', {context});
    state.connected = true;
    setStatus($('#connection-status'), `已连接 ${context.origin}，使用当前 HAP 登录状态。`, 'success');
    announce('站点连接成功，可以读取当前页面的接收流程。', 'success');
  } catch (error) {
    state.connected = false;
    setStatus($('#connection-status'), error.message, 'error');
    announce(`连接失败：${error.message}`, 'error');
  } finally { setBusy(button, false); }
}

async function readCurrentFlow() {
  const button = $('#read-current');
  setBusy(button, true, '读取中…');
  const started = performance.now();
  try {
    if (!state.connected) throw new Error('请先连接当前 HAP 站点。');
    state.parentBundle = null;
    state.bundle = null;
    clearReferenceBindings({keepMapping: true});
    $('#parent-json').value = '';
    $('#destination-label').textContent = '正在读取接收流程…';
    renderSourceNodes();
    invalidatePreview();
    const raw = await readWithProgress(state.context.processId, '接收流程');
    const bundle = parseSnapshotText(JSON.stringify(raw), '读取的流程配置');
    state.parentBundle = bundle;
    state.bundle = mergeBundles(bundle, state.childBundle);
    state.plan = null;
    $('#parent-json').value = JSON.stringify(raw, null, 2);
    $('#result').hidden = true;
    renderCalls();
    renderTargets();
    renderSourceNodes();
    const flow = bundle.flows[bundle.parentId];
    setStatus($('#input-status'), `接收流程“${flow.name}”已读取，${state.childBundle ? '已保留复制来源和勾选，请选择插入位置。' : '请继续选择复制来源。'}`, 'success');
    $('#destination-label').textContent = `将被修改：${flow.name} · ${flow.id}`;
    if (!state.childBundle) setStatus($('#child-status'), '复制来源：尚未读取。');
    announce(`接收流程“${flow.name}”已读取，${Object.keys(flow.nodes).length} 个节点 · 用时 ${((performance.now() - started) / 1000).toFixed(1)} 秒。`, 'success');
  } catch (error) {
    $('#destination-label').textContent = '接收流程读取失败，请重试。';
    setStatus($('#input-status'), error.message, 'error');
    announce(`读取当前流程失败：${error.message}`, 'error');
  } finally {
    setBusy(button, false);
  }
}

async function readChildFlow() {
  if (state.busy) return;
  const button = $('#read-child');
  const started = performance.now();
  try {
    if (!state.context) throw new Error('请先打开 HAP 流程设计器，并点击“检查页面”。');
    if (state.mode === 'inline' && !state.parentBundle) throw new Error('请先读取第 1 步的接收流程。');
    const selectedCall = state.parentBundle
      ? listCalls(state.parentBundle.flows[state.parentBundle.parentId]).find(call => call.id === $('#call-select').value)
      : null;
    const processId = state.mode === 'inline'
      ? workflowId(selectedCall?.childId, state.context.origin)
      : workflowId($('#child-process-id').value, state.context.origin);
    if (processId === state.parentBundle?.parentId) throw new Error('复制来源与接收流程不能相同。');
    clearSource();
    if (!state.connected) {
      await connectSite();
      if (!state.connected) throw new Error('站点尚未连接，请完成上方授权后重试。');
    }
    setBusy(button, true, '读取中…');
    const raw = await readWithProgress(processId, '复制来源');
    const childBundle = parseSnapshotText(JSON.stringify(raw), '读取的子流程配置');
    state.childBundle = childBundle;
    state.bundle = state.parentBundle ? mergeBundles(state.parentBundle, childBundle) : null;
    $('#child-json').value = JSON.stringify(raw, null, 2);
    $('#child-process-id').value = processId;
    renderCalls();
    renderTargets();
    renderSourceNodes();
    setStatus($('#child-status'), `复制来源：${childBundle.flows[childBundle.parentId]?.name || processId} · ${processId}（原流程保留）`, 'success');
    setStatus($('#input-status'), state.parentBundle ? '两条流程已读取，请核对下面的复制方向。' : '来源已读取，请读取第 1 步的接收流程，再选择插入位置。', 'success');
    const child = childBundle.flows[childBundle.parentId];
    announce(`复制来源“${child?.name || processId}”已读取，${Object.keys(child?.nodes || {}).length} 个节点 · 用时 ${((performance.now() - started) / 1000).toFixed(1)} 秒。`, 'success');
  } catch (error) {
    setStatus($('#child-status'), error.message, 'error');
    announce(`读取来源流程失败：${error.message}`, 'error');
  } finally {
    setBusy(button, false);
  }
}

function renderPlan(plan) {
  state.plan = plan;
  $('#result').hidden = false;
  $('#result-title').textContent = planTitle(plan);
  $('#export').disabled = false;
  state.consumed = false;
  const writeError = writablePlanError(plan);
  renderReferenceBindings(plan);
  $('#write-confirm-row').hidden = !!writeError;
  $('#confirm-write').checked = false;
  $('#write').disabled = true;
  $('#write-confirm-label').textContent = `确认从“${plan.childName}”复制${plan.selection?.mode === 'selected' ? '勾选的' : ''} ${plan.insertedNodes.length} 个节点，插入“${plan.parentName}”的“${plan.insertion?.targetName || plan.callName}”之后。修改的是“${plan.parentName}”的草稿，来源流程保留。`;
  setStatus($('#write-status'), writeError || `待写入：“${plan.parentName}”的草稿。请核对上面的复制方向和插入位置。`, writeError ? 'neutral' : 'warning');
  const summary = [
    ['状态', plan.status === 'candidate' ? (writeError ? '仅可预览' : '待确认写入') : plan.status === 'review' ? '需核对' : '无法插入'],
    ['新增节点', plan.stats.inserted],
    ['引用调整', plan.stats.references],
    ['阻塞项', plan.stats.blockers],
  ];
  $('#summary').replaceChildren(...summary.map(([label, value]) => {
    const card = document.createElement('div');
    card.className = 'summary-card';
    card.innerHTML = `<strong>${value}</strong><span>${label}</span>`;
    return card;
  }));
  const issues = $('#issues');
  issues.replaceChildren();
  for (const item of plan.issues) {
    const row = document.createElement('li');
    row.className = `issue ${item.severity}`;
    row.dataset.code = item.code;
    row.textContent = item.message;
    if (item.nodeId) {
      const meta = document.createElement('small');
      meta.textContent = `节点：${item.nodeId}`;
      row.append(meta);
    }
    issues.append(row);
  }
  if (!plan.issues.length) {
    const row = document.createElement('li');
    row.className = 'issue info';
    row.textContent = '没有发现需要提示的问题。';
    issues.append(row);
  }
  const nodes = $('#nodes');
  nodes.replaceChildren();
  plan.insertedNodes.forEach((node, index) => {
    const row = document.createElement('div');
    row.className = 'node-row';
    for (const [className, text] of [['node-index', index + 1], ['', node.name], ['node-type', NODE_NAMES[node.type] || `类型 ${node.type}`]]) {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = text;
      row.append(span);
    }
    nodes.append(row);
  });
  if (!plan.insertedNodes.length) {
    const row = document.createElement('div');
    row.className = 'issue info';
    row.textContent = '没有可展示的新增节点。';
    nodes.append(row);
  }
  $('#raw-plan').textContent = serializePlan(plan);
  const missingBinding = plan.referenceBindings?.some(binding => !binding.targetId);
  $(missingBinding ? '#reference-controls' : '#result').scrollIntoView({behavior: 'smooth', block: 'start'});
}

async function readCurrentPage({fromUser = false} = {}) {
  if (state.busy) return;
  const button = $('#refresh-page');
  if (fromUser) {
    setBusy(button, true, '读取中…');
    announce('正在读取当前页面…');
  }
  try {
    const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
    const parsed = parseEditorUrl(tab?.url || '');
    const changed = !parsed || state.context?.tabId !== tab.id || state.context.origin !== parsed.origin || state.context.processId !== parsed.processId;
    if (changed) {
      invalidatePreview();
      state.connected = false;
      state.context = parsed ? {...parsed, tabId: tab.id} : null;
      state.parentBundle = null;
      state.childBundle = null;
      state.bundle = null;
      state.selectionSourceId = '';
      state.selectedNodeIds.clear();
      clearReferenceBindings();
      $('#parent-json').value = '';
      $('#child-json').value = '';
      $('#child-process-id').value = '';
      $('#destination-label').textContent = '接收新增节点：尚未读取。';
      setStatus($('#child-status'), '复制来源：尚未读取。');
      renderCalls();
      renderTargets();
      renderSourceNodes();
    }
    if (!parsed) {
      setStatus($('#page-status'), '当前页面不是可识别的明道云流程设计器地址。', 'warning');
      setStatus($('#connection-status'), '打开并登录 HAP 流程设计器后，点击“检查页面”。');
      if (fromUser) announce('当前页面不是可识别的明道云流程设计器地址。', 'warning');
      return;
    }
    $('#site-label').textContent = parsed.origin;
    setStatus($('#page-status'), `已识别流程 ID：${parsed.processId} · ${parsed.origin}`, 'success');
    if (await chrome.permissions.contains({origins: [`${parsed.origin}/*`]})) {
      await extensionRequest('CONNECT', {context: state.context});
      state.connected = true;
      setStatus($('#connection-status'), '已授权，使用当前页面的 HAP 登录状态。', 'success');
    } else {
      state.connected = false;
      setStatus($('#connection-status'), '首次使用此站点，请点击“连接当前 HAP 站点”授权。', 'warning');
    }
    if (fromUser) announce(`已识别当前页面，流程 ID：${parsed.processId}。`, 'success');
  } catch (error) {
    state.connected = false;
    setStatus($('#page-status'), `读取当前页面失败：${error.message}`, 'error');
    setStatus($('#connection-status'), error.message, 'error');
    if (fromUser) announce(`读取当前页面失败：${error.message}`, 'error');
  } finally {
    if (fromUser) setBusy(button, false);
    else updateControls();
  }
}

$('#refresh-page').addEventListener('click', () => readCurrentPage({fromUser: true}));
$('#connect-site').addEventListener('click', connectSite);
$('#open-guide').addEventListener('click', () => chrome.tabs.create({url: chrome.runtime.getURL('welcome.html')}));
$('#read-current').addEventListener('click', readCurrentFlow);
$('#read-child').addEventListener('click', readChildFlow);
for (const radio of document.querySelectorAll('[name="merge-mode"]')) radio.addEventListener('change', () => {
  if (!radio.checked) return;
  state.mode = radio.value;
  clearReferenceBindings();
  const inline = state.mode === 'inline';
  $('#source-input-row').hidden = inline;
  $('#call-row').hidden = !inline;
  $('#target-row').hidden = inline;
  $('#source-heading').textContent = inline ? '2. 选择要展开的子流程调用' : '2. 从哪个流程复制';
  $('#read-child').textContent = inline ? '读取选中的子流程' : '读取要复制的流程';
  $('#read-child').dataset.idleLabel = $('#read-child').textContent;
  $('#analyze').textContent = inline ? '预览调用展开（仅预览）' : '预览插入结果';
  $('#analyze').dataset.idleLabel = $('#analyze').textContent;
  clearSource();
});

function clearSource({resetSelection = false} = {}) {
  state.childBundle = null;
  state.bundle = state.parentBundle;
  $('#child-json').value = '';
  clearReferenceBindings({keepMapping: !resetSelection});
  if (resetSelection) {
    state.selectionSourceId = '';
    state.selectedNodeIds.clear();
  }
  renderSourceNodes();
  setStatus($('#child-status'), state.mode === 'inline' ? '选中调用后，读取该调用的子流程。' : '复制来源：尚未读取。');
  invalidatePreview();
}

$('#load-sample').addEventListener('click', () => {
  invalidatePreview();
  $('#child-process-id').value = '';
  $('#parent-json').value = JSON.stringify(sampleParent, null, 2);
  $('#child-json').value = JSON.stringify(sampleChild, null, 2);
  readInputs();
  announce('示例配置已载入。', 'success');
});
$('#clear').addEventListener('click', () => {
  $('#parent-json').value = '';
  $('#child-json').value = '';
  state.bundle = null;
  state.parentBundle = null;
  state.childBundle = null;
  state.plan = null;
  state.selectionSourceId = '';
  state.selectedNodeIds.clear();
  clearReferenceBindings();
  $('#child-process-id').value = '';
  $('#destination-label').textContent = '接收新增节点：尚未读取。';
  setStatus($('#child-status'), '复制来源：尚未读取。');
  renderCalls();
  renderTargets();
  renderSourceNodes();
  $('#result').hidden = true;
  $('#write-confirm-row').hidden = true;
  $('#write').disabled = true;
  $('#confirm-write').checked = false;
  setStatus($('#write-status'), '写入功能仅对无阻塞候选方案开放。');
  setStatus($('#input-status'), '已清空导入配置。');
  announce('导入配置已清空。', 'success');
  updateControls();
});
$('#analyze').addEventListener('click', () => {
  const button = $('#analyze');
  setBusy(button, true, '生成中…');
  announce('正在生成合并预览…');
  try {
    if (!$('#parent-json').value.trim()) throw new Error('请先读取第 1 步的接收流程，再生成插入预览。');
    readInputs();
    const targetId = $('#target-select').value;
    if (state.mode === 'insert') {
      if (!targetId) throw new Error('请选择接收流程中要插在其后的节点。');
      const childValue = $('#child-process-id').value.trim();
      const childProcessId = childValue ? workflowId(childValue, state.context?.origin) : state.childBundle?.parentId;
      if (!childProcessId || !state.childBundle || state.childBundle.parentId !== childProcessId) {
        throw new Error('请先读取要复制的来源流程。');
      }
      if (childProcessId === state.parentBundle.parentId) throw new Error('复制来源与接收流程不能相同。');
      const plan = planInsertAfter(
        state.bundle,
        state.parentBundle.parentId,
        childProcessId,
        targetId,
        {
          confirmSingle: $('#confirm-single').checked,
          ...(state.copyScope === 'selected' ? {selectedNodeIds: [...state.selectedNodeIds]} : {}),
          referenceMapping: {...state.referenceMapping},
        },
      );
      renderPlan(plan);
      const missing = plan.referenceBindings?.filter(binding => !binding.targetId).length || 0;
      announce(missing ? `还需选择 ${missing} 项数据引用对应关系，再重新生成预览。`
        : `合并预览已生成：${planTitle(plan)}，新增 ${plan.stats.inserted} 个节点。`, plan.status === 'blocked' ? 'warning' : 'success');
      return;
    }
    const callId = $('#call-select').value;
    if (!callId) throw new Error('请选择接收流程中要展开的子流程调用。');
    const call = listCalls(state.parentBundle.flows[state.parentBundle.parentId]).find(item => item.id === callId);
    if (!state.bundle.flows[call.childId]) throw new Error('请先点击“读取选中的子流程”，再生成展开预览。');
    const plan = planInline(state.bundle, state.bundle.parentId, callId, {confirmSingle: $('#confirm-single').checked});
    renderPlan(plan);
    announce(`合并预览已生成：${planTitle(plan)}，新增 ${plan.stats.inserted} 个节点。`, plan.status === 'blocked' ? 'warning' : 'success');
  } catch (error) {
    setStatus($('#input-status'), error.message, 'error');
    announce(`生成合并预览失败：${error.message}`, 'error');
  } finally {
    setBusy(button, false);
  }
});
$('#export').addEventListener('click', () => {
  if (!state.plan) return;
  const button = $('#export');
  setBusy(button, true, '导出中…');
  const blob = new Blob([serializePlan(state.plan)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const filename = `mingdao-inline-plan-${state.plan.callId || state.plan.childId || 'preview'}.json`;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  setBusy(button, false);
  announce(`已发起下载：${filename}。`, 'success');
});

$('#confirm-write').addEventListener('change', updateControls);

$('#write').addEventListener('click', async () => {
  if (state.busy || state.consumed || !state.connected || !state.plan || writablePlanError(state.plan) || !$('#confirm-write').checked) return;
  const button = $('#write');
  setBusy(button, true, '写入中…');
  announce('正在写入原流程，请不要关闭侧边栏…');
  try {
    const result = await extensionRequest('WRITE', {
      context: state.context,
      confirmation: 'WRITE_ORIGINAL',
      plan: state.plan,
      options: {confirmSingle: $('#confirm-single').checked},
    });
    const created = (result.created || []).map(node => node.name).join('、');
    setStatus($('#write-status'), `草稿写入完成：${created}。写入前快照已保存到“本地备份”；请刷新 HAP 设计器查看。`, 'success');
    $('#write-confirm-row').hidden = true;
    const originalNotice = $('#issues [data-code="readonly_plan"]');
    if (originalNotice) originalNotice.textContent = '此预览已写入目标流程草稿，尚未发布。';
    announce(`已创建 ${result.created?.length || 0} 个节点，通过回读校验，尚未发布。`, 'success');
    await refreshBackups();
  } catch (error) {
    const partial = error.created?.length ? ` 已创建 ${error.created.length} 个节点，请在 HAP 核对后再处理。` : '';
    setStatus($('#write-status'), `${error.message}${partial}${error.backupId ? ' 写入前快照可从“本地备份”导出。' : ''}`, 'error');
    announce(`写入原流程失败：${error.message}`, 'error');
  } finally {
    state.consumed = true;
    $('#confirm-write').checked = false;
    setBusy(button, false);
  }
});

async function refreshBackups() {
  const backups = await extensionRequest('BACKUP_LIST');
  const select = $('#backup-select');
  select.replaceChildren(...backups.map(backup => new Option(
    `${new Date(backup.createdAt).toLocaleString('zh-CN')} · ${backup.parentName} · ${backup.origin}`,
    backup.id,
  )));
  if (!backups.length) select.add(new Option('还没有本地备份', ''));
  setStatus($('#backup-status'), `${backups.length} 份备份保存在当前浏览器中。`);
  updateControls();
}

$('#backup-refresh').addEventListener('click', () => refreshBackups().catch(error => setStatus($('#backup-status'), error.message, 'error')));
$('#write-check').addEventListener('click', async () => {
  if (!state.connected || state.busy) return;
  const button = $('#write-check');
  setBusy(button, true, '检查中…');
  try {
    const result = await extensionRequest('CHECK_WRITE', {context: state.context});
    if (result.safeToRetry) invalidatePreview();
    setStatus($('#backup-status'), result.message, result.safeToRetry ? 'success' : 'warning');
    announce(result.message, result.safeToRetry ? 'success' : 'warning');
  } catch (error) { setStatus($('#backup-status'), error.message, 'error'); }
  finally { setBusy(button, false); }
});
$('#backup-select').addEventListener('change', updateControls);
$('#backup-export').addEventListener('click', async () => {
  try {
    const backup = await extensionRequest('BACKUP_GET', {id: $('#backup-select').value});
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `hap-backup-${backup.parentId}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus($('#backup-status'), '已发起备份下载。', 'success');
  } catch (error) { setStatus($('#backup-status'), error.message, 'error'); }
});
for (const id of ['parent-json', 'child-json']) $(`#${id}`).addEventListener('input', () => {
  clearReferenceBindings();
  invalidatePreview();
});
$('#child-process-id').addEventListener('input', () => clearSource({resetSelection: true}));
for (const radio of document.querySelectorAll('[name="copy-scope"]')) radio.addEventListener('change', () => {
  if (!radio.checked) return;
  state.copyScope = radio.value;
  clearReferenceBindings();
  updateSelectionStatus();
  invalidatePreview();
});
$('#source-node-list').addEventListener('change', event => {
  const id = event.target.dataset.nodeId;
  if (!id || state.busy) return;
  clearReferenceBindings();
  if (event.target.checked) state.selectedNodeIds.add(id);
  else state.selectedNodeIds.delete(id);
  updateSelectionStatus();
  invalidatePreview();
});
for (const [button, all] of [['select-all-nodes', true], ['deselect-all-nodes', false]]) {
  $(`#${button}`).addEventListener('click', () => {
    clearReferenceBindings();
    state.selectedNodeIds = all
      ? new Set([...document.querySelectorAll('#source-node-list input')].map(input => input.dataset.nodeId))
      : new Set();
    renderSourceNodes();
    invalidatePreview();
  });
}
$('#call-select').addEventListener('change', () => {
  if (state.mode === 'inline') clearSource();
  else invalidatePreview();
});
$('#reference-mapping-list').addEventListener('change', event => {
  const id = event.target.dataset.sourceId;
  if (!id || state.busy) return;
  if (event.target.value) state.referenceMapping[id] = event.target.value;
  else delete state.referenceMapping[id];
  invalidatePreview();
  setStatus($('#input-status'), '数据引用对应关系已修改，请重新生成预览并确认。', 'warning');
});
$('#target-select').addEventListener('change', () => {
  clearReferenceBindings();
  invalidatePreview();
});
$('#confirm-single').addEventListener('change', invalidatePreview);
chrome.tabs.onActivated.addListener(() => readCurrentPage());
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === state.context?.tabId && (change.url || change.status === 'complete')) readCurrentPage();
});
chrome.permissions.onRemoved.addListener(() => readCurrentPage());
readCurrentPage();
