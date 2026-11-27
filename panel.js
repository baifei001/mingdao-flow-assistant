import {isHelper, listCalls, NODE_NAMES, parseEditorUrl, walkFlow} from './src/graph.js';
import {extensionRequest, workflowId} from './src/browser-client.js';
import {writablePlanError} from './src/browser-service.js';
import {planInline, planInsertAfter} from './src/planner.js';
import {parseSnapshotText, serializePlan} from './src/io.js';
import {planTitle, retainSelection} from './src/ui-state.js';

const $ = selector => document.querySelector(selector);
const state = {bundle: null, parentBundle: null, childBundle: null, plan: null, context: null, connected: false, busy: false, consumed: false};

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
  $('#read-child').disabled ||= !state.connected || !state.parentBundle;
  $('#export').disabled ||= !state.plan;
  $('#backup-export').disabled ||= !$('#backup-select').value;
  $('#write').disabled = state.busy || state.consumed || !state.connected
    || !state.plan || !!writablePlanError(state.plan) || !$('#confirm-write').checked;
  for (const id of ['parent-json', 'child-json', 'child-process-id', 'confirm-single', 'confirm-write']) $(`#${id}`).disabled = state.busy;
  if (state.busy) { $('#target-select').disabled = true; $('#call-select').disabled = true; }
  else {
    $('#target-select').disabled = !state.parentBundle;
    $('#call-select').disabled = !state.bundle || !listCalls(state.bundle.flows[state.bundle.parentId]).length;
  }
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
    select.add(new Option('先读取目标流程', ''));
    select.disabled = true;
    return;
  }
  select.add(new Option('请选择插入位置', ''));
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
  const parentBundle = parseSnapshotText($('#parent-json').value, '父流程快照');
  const childText = $('#child-json').value.trim();
  const childBundle = childText ? parseSnapshotText(childText, '子流程快照') : null;
  state.parentBundle = parentBundle;
  state.childBundle = childBundle;
  state.bundle = mergeBundles(parentBundle, childBundle);
  renderCalls();
  renderTargets();
  setStatus($('#input-status'), `已读取 ${Object.keys(state.bundle.flows).length} 条流程，可以选择调用节点。`, 'success');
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
    announce('站点连接成功，可以读取目标流程。', 'success');
  } catch (error) {
    state.connected = false;
    setStatus($('#connection-status'), error.message, 'error');
    announce(`连接失败：${error.message}`, 'error');
  } finally { setBusy(button, false); }
}

async function readCurrentFlow() {
  const button = $('#read-current');
  setBusy(button, true, '读取中…');
  announce('正在读取当前流程…');
  try {
    if (!state.connected) throw new Error('请先连接当前 HAP 站点。');
    invalidatePreview();
    const raw = await extensionRequest('READ', {context: state.context, processId: state.context.processId});
    const bundle = parseSnapshotText(JSON.stringify(raw), '读取的流程配置');
    state.parentBundle = bundle;
    state.childBundle = null;
    state.bundle = bundle;
    state.plan = null;
    $('#parent-json').value = JSON.stringify(raw, null, 2);
    $('#child-json').value = '';
    $('#child-process-id').value = '';
    $('#result').hidden = true;
    renderCalls();
    renderTargets();
    const warnings = raw.warnings?.length || 0;
    setStatus($('#input-status'), `已自动读取 ${Object.keys(bundle.flows).length} 条流程${warnings ? `，${warnings} 条子流程读取需确认` : ''}。`, warnings ? 'warning' : 'success');
    const flow = bundle.flows[bundle.parentId];
    $('#destination-label').textContent = `${flow.name} · ${flow.id}`;
    setStatus($('#child-status'), '尚未读取来源流程。');
    announce(`已读取目标：${flow.name}，${Object.keys(bundle.flows).length} 条流程、${Object.keys(flow.nodes).length} 个节点${warnings ? `，${warnings} 条警告` : ''}。`, warnings ? 'warning' : 'success');
  } catch (error) {
    setStatus($('#input-status'), error.message, 'error');
    announce(`读取当前流程失败：${error.message}`, 'error');
  } finally {
    setBusy(button, false);
  }
}

async function readChildFlow() {
  const button = $('#read-child');
  setBusy(button, true, '读取中…');
  announce('正在读取来源流程…');
  try {
    if (!state.connected || !state.parentBundle) throw new Error('请先读取目标流程。');
    const processId = workflowId($('#child-process-id').value, state.context.origin);
    if (processId === state.parentBundle.parentId) throw new Error('来源流程与目标流程不能相同。');
    invalidatePreview();
    const raw = await extensionRequest('READ', {context: state.context, processId});
    const childBundle = parseSnapshotText(JSON.stringify(raw), '读取的子流程配置');
    state.childBundle = childBundle;
    if (!state.parentBundle) {
      const parentBundle = parseSnapshotText($('#parent-json').value, '父流程快照');
      state.parentBundle = parentBundle;
    }
    state.bundle = mergeBundles(state.parentBundle, childBundle);
    $('#child-json').value = JSON.stringify(raw, null, 2);
    $('#child-process-id').value = processId;
    renderCalls();
    renderTargets();
    setStatus($('#child-status'), `来源：${childBundle.flows[childBundle.parentId]?.name || processId} · ${processId}`, 'success');
    setStatus($('#input-status'), `已合并读取 ${Object.keys(state.bundle.flows).length} 条流程，可以生成跨流程预览。`, 'success');
    const child = childBundle.flows[childBundle.parentId];
    announce(`已读取来源：${child?.name || processId}，${Object.keys(child?.nodes || {}).length} 个节点。`, 'success');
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
  $('#write-confirm-row').hidden = !!writeError;
  $('#confirm-write').checked = false;
  $('#write').disabled = true;
  $('#write-confirm-label').textContent = `将“${plan.childName}”的 ${plan.insertedNodes.length} 个节点写入“${plan.parentName}”，位置：${plan.insertion?.targetName || plan.callName}之后。`;
  setStatus($('#write-status'), writeError || '核对目标流程和插入位置后，勾选确认并写入草稿。', writeError ? 'neutral' : 'warning');
  const summary = [
    ['状态', plan.status === 'candidate' ? '可候选' : plan.status === 'review' ? '需确认' : '已阻塞'],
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
  $('#result').scrollIntoView({behavior: 'smooth', block: 'start'});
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
      $('#parent-json').value = '';
      $('#child-json').value = '';
      $('#child-process-id').value = '';
      $('#destination-label').textContent = '尚未读取目标流程。';
      renderCalls();
      renderTargets();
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
  renderCalls();
  renderTargets();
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
    readInputs();
    const targetId = $('#target-select').value;
    const childValue = $('#child-process-id').value.trim();
    const childProcessId = childValue ? workflowId(childValue, state.context?.origin) : '';
    if (childProcessId && !targetId) throw new Error('请选择插入位置。');
    if (targetId && childProcessId) {
      if (!state.childBundle || !state.bundle.flows[childProcessId]) throw new Error('请先读取来源流程。');
      const plan = planInsertAfter(
        state.bundle,
        state.parentBundle.parentId,
        childProcessId,
        targetId,
        {confirmSingle: $('#confirm-single').checked},
      );
      renderPlan(plan);
      announce(`合并预览已生成：${planTitle(plan)}，新增 ${plan.stats.inserted} 个节点。`, plan.status === 'blocked' ? 'warning' : 'success');
      return;
    }
    const callId = $('#call-select').value;
    if (!callId) throw new Error('请先选择一个子流程调用节点。');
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
for (const id of ['parent-json', 'child-json', 'child-process-id']) $(`#${id}`).addEventListener('input', invalidatePreview);
for (const id of ['target-select', 'call-select', 'confirm-single']) $(`#${id}`).addEventListener('change', invalidatePreview);
chrome.tabs.onActivated.addListener(() => readCurrentPage());
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === state.context?.tabId && (change.url || change.status === 'complete')) readCurrentPage();
});
chrome.permissions.onRemoved.addListener(() => readCurrentPage());
readCurrentPage();
