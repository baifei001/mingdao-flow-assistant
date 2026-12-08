import {parseEditorUrl} from './graph.js';

export async function extensionRequest(type, values = {}, onProgress) {
  const requestId = onProgress ? crypto.randomUUID() : undefined;
  const listener = (message, sender) => {
    if (sender.id === chrome.runtime.id && message?.type === 'READ_PROGRESS' && message.requestId === requestId) {
      onProgress(message.progress);
    }
  };
  if (onProgress) chrome.runtime.onMessage.addListener(listener);
  let result;
  try {
    result = await chrome.runtime.sendMessage({type, ...values, requestId});
  } finally {
    if (onProgress) chrome.runtime.onMessage.removeListener(listener);
  }
  if (!result?.ok) {
    const error = new Error(result?.error || '扩展后台连接中断，请重新打开侧边栏。');
    error.created = result?.created || [];
    error.backupId = result?.backupId || '';
    throw error;
  }
  return result.data;
}

export async function workflowTabs() {
  return (await chrome.tabs.query({})).flatMap(tab => {
    const page = parseEditorUrl(tab.url);
    return page ? [{...page, tabId: tab.id, title: tab.title || page.processId, active: tab.active}] : [];
  });
}

export function workflowId(value, origin) {
  const trimmed = String(value || '').trim();
  if (/^[a-f\d]{24}$/i.test(trimmed)) return trimmed;
  const page = parseEditorUrl(trimmed);
  if (!page) throw new Error('请输入来源流程的 ID 或流程设计器链接。');
  if (page.origin !== origin) throw new Error('来源与目标必须在同一个 HAP 站点，请切换站点后重新连接。');
  return page.processId;
}
