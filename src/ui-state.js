export function retainSelection(values, preferred) {
  return values.includes(preferred) ? preferred : '';
}

export function planTitle(plan) {
  if (plan?.kind === 'mingdao-cross-flow-insert-plan') {
    return `目标：${plan.parentName} · 来源：${plan.childName} · 插入：${plan.insertion?.targetName || '目标节点'}之后`;
  }
  return `目标：${plan?.parentName || '流程'} · 展开：${plan?.callName || plan?.childName || '合并预览'}`;
}
