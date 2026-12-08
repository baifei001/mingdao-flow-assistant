import {hapPageOperation} from './page-api.js';
import {isHelper, normalizeBundle, parseEditorUrl, typeOf, unwrap} from './graph.js';
import {planInsertAfter, redact} from './planner.js';
import {validateWriteRequest, writeConfigForNode} from './write-executor.js';
import {recordCardinality, sameRecordSource, sameWorksheet} from './copy-context.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonical(value[key])]),
  );
  return value;
}

async function revision(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(value)));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function writablePlanError(plan) {
  if (plan?.kind !== 'mingdao-cross-flow-insert-plan') return '已有调用展开仅支持预览；需要新增节点时，请选择“复制其他流程的节点”。';
  if (plan.status !== 'candidate') return '方案仍有阻塞或待确认项。';
  if (plan.insertedNodes?.some(node => ![6, 13].includes(node.type) || node.config?.flowIds?.length)) {
    return '当前浏览器写入支持普通数据节点和多条查询单链；分支及其他类型暂不写入。';
  }
  if (!plan.insertedNodes?.length) return '没有待写入的节点。';
  return '';
}

export function createBrowserService(api) {
  const writing = new Set();

  async function checkedTab(context, writingParent = '') {
    if (!Number.isInteger(context?.tabId)) throw new Error('请先连接 HAP 流程页面。');
    const tab = await api.tabs.get(context.tabId);
    const page = parseEditorUrl(tab.url);
    if (!page || page.origin !== context.origin || page.processId !== context.processId) {
      throw new Error('页面已切换，请重新连接并读取目标流程。');
    }
    if (writingParent && page.processId !== writingParent) throw new Error('当前页面不是方案中的目标流程，请重新读取。');
    if (!await api.permissions.contains({origins: [`${page.origin}/*`]})) {
      throw new Error('尚未授权当前站点，请点击“连接当前 HAP 站点”。');
    }
    return page;
  }

  async function call(context, action, processId = '', payload = undefined, confirmation = '') {
    await checkedTab(context);
    const result = await api.scripting.executeScript({
      target: {tabId: context.tabId}, world: 'MAIN', func: hapPageOperation,
      args: [{action, origin: context.origin, editorProcessId: context.processId, processId, payload, confirmation}],
    });
    const response = result?.[0]?.result;
    if (!response?.ok) throw new Error(response?.error || '页面连接已断开，请刷新 HAP 页面后重新连接。');
    return response.data;
  }

  async function readFlow(context, id, onProgress = () => {}) {
    onProgress({phase: 'structure', processId: id, completed: 0, total: 0});
    const [process, structure] = await Promise.all([
      call(context, 'process', id), call(context, 'structure', id),
    ]);
    const wrapper = {id, process: unwrap(process), structure: unwrap(structure), details: {}};
    const flow = normalizeBundle(wrapper).flows[id];
    const nodes = Object.values(flow.nodes).filter(node => !isHelper(node) && typeOf(node) !== 1);
    if (nodes.length > 300) throw new Error('流程超过 300 个业务节点，当前版本不读取。');
    let cursor = 0;
    let completed = 0;
    let failed = false;
    onProgress({phase: 'details', processId: id, name: flow.name, completed, total: nodes.length});
    const worker = async () => {
      while (!failed && cursor < nodes.length) {
        const node = nodes[cursor++];
        try {
          const detail = unwrap(await call(context, 'detail', id, {nodeId: node.id, flowNodeType: typeOf(node)}));
          if (!detail || typeof detail !== 'object' || Array.isArray(detail)) throw new Error(`无法读取节点“${node.name || node.id}”的完整配置。`);
          wrapper.details[node.id] = detail;
          onProgress({phase: 'details', processId: id, name: flow.name, completed: ++completed, total: nodes.length});
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    const results = await Promise.allSettled(Array.from({length: Math.min(3, nodes.length)}, worker));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return wrapper;
  }

  async function readBundle(context, parentId, onProgress = () => {}) {
    if (!/^[a-f\d]{24}$/i.test(parentId || '')) throw new Error('请填写有效的流程 ID 或流程链接。');
    const wrapper = await readFlow(context, parentId, onProgress);
    const bundle = {parentId, processes: [wrapper], warnings: [], siteOrigin: context.origin};
    bundle.revision = await revision(bundle);
    onProgress({phase: 'complete', processId: parentId});
    return bundle;
  }

  async function write(context, plan, confirmation, options = {}) {
    validateWriteRequest(plan, confirmation);
    const unsupported = writablePlanError(plan);
    if (unsupported) throw new Error(unsupported);
    await checkedTab(context, plan.parentId);
    const lockKey = `${context.origin}:${plan.parentId}`;
    if (writing.has(lockKey)) throw new Error('该流程正在写入，请等待结果。');
    writing.add(lockKey);
    let backupId = '';
    let journal;
    try {
      const journalKey = `write:${lockKey}`;
      const previous = (await api.storage.local.get(journalKey))[journalKey];
      const planRevision = await revision(plan);
      if (previous?.phase === 'running' || previous?.phase === 'failed' || (previous?.phase === 'complete' && previous?.planRevision === planRevision)) {
        throw new Error('已有写入记录或未完成操作。请刷新 HAP 核对节点，并使用“检查上次写入”，避免重复创建。');
      }
      const parentRaw = await readFlow(context, plan.parentId);
      const childRaw = await readFlow(context, plan.childId);
      const parentBundle = normalizeBundle(parentRaw);
      const childBundle = normalizeBundle(childRaw);
      const bundle = {flows: {...parentBundle.flows, ...childBundle.flows}};
      const fresh = planInsertAfter(bundle, plan.parentId, plan.childId, plan.insertion.targetId, {
        confirmSingle: options.confirmSingle === true,
        ...(plan.selection?.mode === 'selected' ? {selectedNodeIds: plan.selection.nodeIds} : {}),
        referenceMapping: plan.referenceMapping || {},
      });
      const comparable = candidate => ({
        status: candidate.status, insertion: candidate.insertion,
        selection: candidate.selection || {mode: 'all'},
        sourceBinding: candidate.sourceBinding, referenceMapping: candidate.referenceMapping || {},
        nodes: candidate.insertedNodes, patches: candidate.parentPatches, before: candidate.before,
      });
      if (JSON.stringify(canonical(comparable(plan))) !== JSON.stringify(canonical(comparable(fresh)))) {
        throw new Error('流程或方案已发生变化，请重新读取来源和目标流程并生成预览。');
      }
      const target = parentBundle.flows[plan.parentId].nodes[plan.insertion.targetId];
      const source = childBundle.flows[plan.childId].nodes[fresh.sourceBinding.sourceNodeId];
      const confirmedSingle = options.confirmSingle === true && recordCardinality(source) === 'single'
        && !recordCardinality(target) && sameWorksheet(source, target);
      if (!sameRecordSource(source, target) && !confirmedSingle) {
        throw new Error('来源与目标的数据源无法确认一致，当前版本不写入。');
      }
      // Validate all configurations before the first mutating request.
      for (const node of plan.insertedNodes) writeConfigForNode(node, {});
      backupId = `backup:${Date.now()}:${plan.parentId}`;
      await api.storage.local.set({[backupId]: redact({
        id: backupId, createdAt: new Date().toISOString(), origin: context.origin,
        parentId: plan.parentId, parentName: plan.parentName, snapshot: parentRaw, plan,
      })});
      journal = {phase: 'running', planRevision, backupId, created: [], startedAt: new Date().toISOString()};
      await api.storage.local.set({[journalKey]: journal});
      const mapping = {};
      let previousId = plan.insertion.targetId;
      const continuation = target.nextId || '';
      try {
        for (const node of plan.insertedNodes) {
          const before = unwrap(await call(context, 'structure', plan.parentId));
          const knownIds = new Set(Object.keys(before.flowNodeMap || {}));
          await call(context, 'add', plan.parentId, {
            typeId: node.type, prveId: previousId, name: node.name,
            actionId: node.config.actionId, appId: node.config.appId, appType: node.config.appType || 1,
          }, confirmation);
          const after = unwrap(await call(context, 'structure', plan.parentId));
          const newIds = Object.keys(after.flowNodeMap || {}).filter(id => !knownIds.has(id));
          if (newIds.length !== 1) throw new Error('创建结果无法确认，请刷新流程核对，勿重复提交。');
          const realId = newIds[0];
          mapping[node.previewId] = realId;
          journal.created.push({previewId: node.previewId, realId, name: node.name});
          await api.storage.local.set({[journalKey]: journal});
          if (after.flowNodeMap[previousId]?.nextId !== realId || after.flowNodeMap[realId]?.nextId !== continuation) {
            throw new Error('新节点的前后连接与预期不同，已停止后续写入。');
          }
          previousId = realId;
        }
        for (const node of plan.insertedNodes) {
          await call(context, 'save', plan.parentId, {
            ...writeConfigForNode(node, mapping),
            nodeId: mapping[node.previewId], flowNodeType: node.type,
          }, confirmation);
        }
        const afterRaw = await readFlow(context, plan.parentId);
        const after = normalizeBundle(afterRaw).flows[plan.parentId];
        const realIds = journal.created.map(node => node.realId);
        const chain = [plan.insertion.targetId, ...realIds];
        for (let index = 0; index < chain.length; index++) {
          const expected = chain[index + 1] || continuation;
          if ((after.nodes[chain[index]]?.nextId || '') !== expected) throw new Error('回读校验失败：节点链不完整。');
        }
        for (const node of plan.insertedNodes) {
          const actual = after.nodes[mapping[node.previewId]];
          const expected = writeConfigForNode(node, mapping);
          const savedConfig = writeConfigForNode({type: node.type, config: actual}, {});
          for (const key of ['actionId', 'appId', 'sourceAppId', 'sourceAppType', 'selectNodeId', 'fields', 'filters', 'operateCondition', 'sorts', 'numberFieldValue', 'execute', 'destroy', 'random']) {
            if (expected[key] == null) continue;
            if (JSON.stringify(canonical(savedConfig[key])) !== JSON.stringify(canonical(expected[key]))) {
              throw new Error(`节点“${node.name}”的 ${key} 回读与预览不一致，请在 HAP 中核对。`);
            }
          }
        }
        journal.phase = 'complete';
        await api.storage.local.set({[journalKey]: journal});
        return {created: journal.created, backupId, verification: {parentId: plan.parentId, continuation}};
      } catch (error) {
        journal.phase = 'failed';
        journal.error = error.message;
        journal.finishedAt = new Date().toISOString();
        journal.uncertain = /超时|未知|断开|网络/.test(error.message);
        await api.storage.local.set({[journalKey]: journal});
        error.backupId = backupId;
        error.created = journal.created;
        throw error;
      }
    } finally {
      writing.delete(lockKey);
    }
  }

  async function checkLastWrite(context) {
    await checkedTab(context);
    const lockKey = `${context.origin}:${context.processId}`;
    const journalKey = `write:${lockKey}`;
    if (writing.has(lockKey)) throw new Error('该流程仍在写入，请等待操作结束。');
    const journal = (await api.storage.local.get(journalKey))[journalKey];
    if (!journal || journal.phase === 'cleared') return {safeToRetry: true, message: '没有未完成的写入。请重新读取流程并生成预览。'};
    if (journal.phase === 'complete') return {safeToRetry: false, message: '上次写入已成功。请重新读取目标流程核对节点，避免重复插入。'};
    const settledSince = new Date(journal.finishedAt || journal.startedAt).getTime();
    if ((journal.phase === 'running' || journal.uncertain) && Date.now() - settledSince < 120000) {
      throw new Error('上次请求结果尚未稳定，请两分钟后刷新 HAP 并检查。');
    }
    const backup = (await api.storage.local.get(journal.backupId))[journal.backupId];
    if (!backup?.snapshot) throw new Error('未找到对应备份，请先人工核对目标流程。');
    const current = normalizeBundle(await readFlow(context, context.processId)).flows[context.processId];
    const original = normalizeBundle(backup.snapshot).flows[context.processId];
    const topology = flow => Object.values(flow.nodes).filter(node => !isHelper(node)).map(node => ({
      id: node.id, type: typeOf(node), next: node.nextId || '', prev: node.prveId || '', arms: node.flowIds || [],
    })).sort((a, b) => a.id.localeCompare(b.id));
    if (JSON.stringify(topology(current)) !== JSON.stringify(topology(original))) {
      return {
        safeToRetry: false, created: journal.created, backupId: journal.backupId,
        message: '目标流程仍含部分写入结果或连接变化。请在 HAP 中对照备份处理残留节点，再点击检查。',
      };
    }
    journal.phase = 'cleared';
    journal.reconciledAt = new Date().toISOString();
    await api.storage.local.set({[journalKey]: journal});
    return {safeToRetry: true, message: '已确认流程结构恢复，重试锁已解除。请重新读取来源和目标流程，生成新预览。'};
  }

  return {
    connect: async context => {
      const metadata = await call(context, 'probe');
      const structure = unwrap(await call(context, 'structure', context.processId));
      if (!structure?.flowNodeMap || !structure.startEventId) throw new Error('未能读取当前流程，请在 HAP 页面确认登录和访问权限。');
      return metadata;
    },
    readBundle,
    write,
    checkLastWrite,
  };
}
