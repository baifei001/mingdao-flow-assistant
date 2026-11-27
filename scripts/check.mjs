import {access, readFile} from 'node:fs/promises';
import {parseSnapshotText} from '../src/io.js';

const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
if (manifest.manifest_version !== 3) throw new Error('manifest 必须使用 Manifest V3。');
if (!manifest.side_panel?.default_path) throw new Error('缺少 side panel 入口。');
if (manifest.host_permissions?.length) throw new Error('分发版不能默认要求全部站点访问权。');
if (!manifest.permissions.includes('scripting') || !manifest.permissions.includes('storage')) throw new Error('缺少浏览器连接或备份权限。');
const entry = new URL('..', import.meta.url);
const visited = new Set();
async function inspectModule(file) {
  if (visited.has(file)) return;
  visited.add(file);
  const source = await readFile(new URL(file, entry), 'utf8');
  if (/\bfrom\s+['"]node:|\brequire\s*\(|127\.0\.0\.1|localhost|npm run bridge/.test(source)) {
    throw new Error(`分发运行代码仍依赖本机环境：${file}`);
  }
  for (const match of source.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)) {
    const dependency = new URL(match[1], new URL(file, entry));
    await inspectModule(dependency.href.slice(entry.href.length));
  }
}
for (const file of ['background.js', 'panel.js', 'welcome.js']) await inspectModule(file);
for (const file of ['panel.html', 'welcome.html', 'privacy.html', 'panel.css']) await access(new URL(file, entry));
parseSnapshotText(JSON.stringify({
  id: 'check',
  startEventId: 'start',
  flowNodeMap: {start: {id: 'start', typeId: 0, nextId: ''}},
}), 'check');
console.log('extension checks passed');
