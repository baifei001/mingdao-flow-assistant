import {createBrowserService} from './src/browser-service.js';

const service = createBrowserService(chrome);
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true}).catch(() => {});
chrome.storage.local.setAccessLevel?.({accessLevel: 'TRUSTED_CONTEXTS'}).catch(() => {});
chrome.runtime.onInstalled.addListener(({reason}) => {
  chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true}).catch(() => {});
  if (reason === 'install') chrome.tabs.create({url: chrome.runtime.getURL('welcome.html')});
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const permittedPages = ['panel.html', 'welcome.html'].map(file => chrome.runtime.getURL(file));
  if (sender.id !== chrome.runtime.id || !permittedPages.includes(sender.url?.split('?')[0])) return false;
  (async () => {
    switch (message?.type) {
      case 'CONNECT':
        return service.connect(message.context);
      case 'READ':
        return service.readBundle(message.context, message.processId, progress => {
          if (message.requestId) chrome.runtime.sendMessage({
            type: 'READ_PROGRESS', requestId: message.requestId, progress,
          }).catch(() => {});
        });
      case 'WRITE':
        return service.write(message.context, message.plan, message.confirmation, message.options);
      case 'CHECK_WRITE':
        return service.checkLastWrite(message.context);
      case 'BACKUP_LIST': {
        const data = await chrome.storage.local.get(null);
        return Object.entries(data).filter(([key]) => key.startsWith('backup:')).map(([key, backup]) => ({
          id: key, parentName: backup.parentName, parentId: backup.parentId, origin: backup.origin, createdAt: backup.createdAt,
        })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
      case 'BACKUP_GET': {
        if (!String(message.id).startsWith('backup:')) throw new Error('无效的备份编号。');
        const data = await chrome.storage.local.get(message.id);
        if (!data[message.id]) throw new Error('备份不存在。');
        return data[message.id];
      }
      default:
        throw new Error('不支持的扩展操作。');
    }
  })().then(data => reply({ok: true, data})).catch(error => reply({
    ok: false, error: error.message, created: error.created || [], backupId: error.backupId || '',
  }));
  return true;
});
