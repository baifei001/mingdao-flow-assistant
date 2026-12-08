export function retainSelection(values, preferred) {
  return values.includes(preferred) ? preferred : '';
}

export function sourceReadState({busy, hasContext, connected, mode, hasParent, hasCall, sourceValue}) {
  if (busy) return {disabled: true, hint: '正在处理上一个操作，请等待结束。'};
  if (!hasContext) return {disabled: true, hint: '请先打开 HAP 流程设计器，再点击上方“检查页面”。'};
  if (mode === 'inline') {
    if (!hasParent) return {disabled: true, hint: '请先读取第 1 步的接收流程，才能选择其中的子流程调用。'};
    if (!hasCall) return {disabled: true, hint: '接收流程中没有可读取的子流程调用。'};
  } else if (!String(sourceValue || '').trim()) {
    return {disabled: true, hint: '请先填写来源流程的 ID 或链接。'};
  }
  return {
    disabled: false,
    hint: !connected ? '读取时会连接当前 HAP 站点；尚未授权时会弹出确认。'
      : !hasParent ? '可以先读取来源，生成插入预览前需读取第 1 步的接收流程。' : '',
  };
}

export function planTitle(plan) {
  if (plan?.kind === 'mingdao-cross-flow-insert-plan') {
    return `从“${plan.childName}”复制 → 插入“${plan.parentName}”的“${plan.insertion?.targetName || '所选节点'}”之后${plan.selection?.mode === 'selected' ? `（仅 ${plan.insertedNodes.length} 个勾选节点）` : ''}`;
  }
  return `在“${plan?.parentName || '接收流程'}”中展开“${plan?.callName || plan?.childName || '子流程调用'}”（仅预览）`;
}
