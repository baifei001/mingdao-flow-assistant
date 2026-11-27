import {extensionRequest, workflowTabs} from './src/browser-client.js';

let pages = [];
const select = document.querySelector('#setup-tab');
const button = document.querySelector('#setup-connect');
const status = document.querySelector('#setup-status');
function say(message, tone = 'neutral') {
  status.className = `status ${tone}`;
  status.textContent = message;
}
async function refresh() {
  try {
    pages = await workflowTabs();
    select.replaceChildren(...pages.map(page => new Option(`${page.title} · ${page.origin}`, String(page.tabId))));
    if (!pages.length) select.add(new Option('还没有打开 HAP 流程设计器', ''));
    button.disabled = !pages.length;
    say(pages.length ? '选择目标流程后，点击“授权并连接”。' : '请先在浏览器打开并登录 HAP 流程设计器，再刷新列表。');
  } catch (error) { say(error.message, 'error'); }
}
button.addEventListener('click', async () => {
  const page = pages.find(item => String(item.tabId) === select.value);
  if (!page) return;
  // Permission prompts must originate in this explicit user gesture.
  const permission = chrome.permissions.request({origins: [`${page.origin}/*`]});
  button.disabled = true;
  say(`等待授权 ${page.origin}…`);
  try {
    if (!await permission) { say('未授权。点击“授权并连接”可重新申请。', 'warning'); return; }
    await extensionRequest('CONNECT', {context: page});
    say(`已连接 ${page.origin}。请回到目标流程，打开扩展侧边栏。`, 'success');
    await chrome.tabs.update(page.tabId, {active: true});
  } catch (error) { say(error.message, 'error'); }
  finally { button.disabled = false; }
});
document.querySelector('#setup-refresh').addEventListener('click', refresh);
document.querySelector('#setup-saas').addEventListener('click', () => chrome.tabs.create({url: 'https://www.mingdao.com/'}));
refresh();
