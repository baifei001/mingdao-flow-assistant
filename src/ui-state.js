export function retainSelection(values, preferred) {
  return values.includes(preferred) ? preferred : '';
}

export function planTitle(plan) {
  if (plan?.kind === 'mingdao-cross-flow-insert-plan') {
    return `从“${plan.childName}”复制 → 插入“${plan.parentName}”的“${plan.insertion?.targetName || '所选节点'}”之后${plan.selection?.mode === 'selected' ? `（仅 ${plan.insertedNodes.length} 个勾选节点）` : ''}`;
  }
  return `在“${plan?.parentName || '接收流程'}”中展开“${plan?.callName || plan?.childName || '子流程调用'}”（仅预览）`;
}
