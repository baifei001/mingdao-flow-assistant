const NODE_TYPES = Object.freeze({
  6: 'update_record',
  13: 'get_multiple',
});

export function buildWriteManifest(plan) {
  if (!plan || typeof plan !== 'object') throw new Error('没有可写入的方案。');
  if (plan.status !== 'candidate') throw new Error('只有 candidate 方案可以生成写入清单。');
  if (plan.stats?.blockers) throw new Error('方案仍有阻塞项，不能生成写入清单。');
  if (!plan.parentId || !plan.insertion?.targetId) throw new Error('方案缺少父流程或插入目标。');
  const unsupported = plan.insertedNodes.filter(node => !NODE_TYPES[node.type]);
  if (unsupported.length) {
    throw new Error(`包含尚未接入写入适配器的节点类型：${unsupported.map(node => node.type).join(', ')}`);
  }
  const aliases = plan.insertedNodes.map((node, index) => ({
    alias: `merge_${index + 1}`,
    previewId: node.previewId,
    name: node.name,
    nodeType: NODE_TYPES[node.type],
    sourceType: node.type,
  }));
  return {
    schemaVersion: 1,
    kind: 'mingdao-write-manifest',
    mode: 'dry-run',
    readOnly: true,
    executable: false,
    requiresFinalConfirmation: true,
    parentId: plan.parentId,
    parentName: plan.parentName,
    childId: plan.childId,
    childName: plan.childName,
    insertion: plan.insertion,
    aliases,
    parentPatches: plan.parentPatches,
    verification: {
      rereadProcessId: plan.parentId,
      expectInsertedCount: aliases.length,
      expectTargetContinuation: plan.executionGuard?.continuation || '',
      rejectIfAnyNodeMissing: true,
    },
    steps: [
      '创建父流程备份或保存当前版本',
      '以 aliases 顺序创建节点并记录真实节点 ID',
      '将 previewId 引用替换为真实节点 ID',
      '应用 parentPatches',
      '重新读取父流程并校验节点、连接和引用',
    ],
    note: '这是写入前清单，不是可直接执行的 API 请求。',
  };
}
