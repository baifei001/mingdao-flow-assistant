import {cp, mkdir, mkdtemp, readFile, readdir, rename} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const files = [
  'manifest.json', 'background.js', 'panel.html', 'panel.css', 'panel.js',
  'welcome.html', 'welcome.js', 'privacy.html', 'INSTALL.txt',
  'src/graph.js', 'src/planner.js', 'src/io.js', 'src/ui-state.js',
  'src/page-api.js', 'src/browser-client.js', 'src/browser-service.js', 'src/write-executor.js',
  'src/node-config.js', 'src/copy-context.js',
];
const dist = path.join(root, 'dist');
await mkdir(dist, {recursive: true});
const staging = await mkdtemp(path.join(dist, '.package-'));
for (const file of files) {
  const target = path.join(staging, file);
  await mkdir(path.dirname(target), {recursive: true});
  await cp(path.join(root, file), target, {errorOnExist: true});
}
const staged = (await readdir(staging, {recursive: true})).filter(file => file !== 'src');
if (staged.length !== files.length) throw new Error('分发目录存在额外文件。');
const output = path.join(dist, `mingdao-flow-assistant-${manifest.version}-${Date.now()}`);
await rename(staging, output);
if (process.platform !== 'win32') {
  console.log(`已生成扩展目录：${output}`);
} else {
  const archive = `${output}.zip`;
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$releaseArchive = [IO.Compression.ZipFile]::Open($env:HAP_PACKAGE_ZIP, [IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($releaseFile in Get-ChildItem -LiteralPath $env:HAP_PACKAGE_SOURCE -File -Recurse) {
    $entryName = $releaseFile.FullName.Substring($env:HAP_PACKAGE_SOURCE.Length + 1).Replace('\', '/')
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($releaseArchive, $releaseFile.FullName, $entryName, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $releaseArchive.Dispose() }`], {
    windowsHide: true, env: {...process.env, HAP_PACKAGE_SOURCE: output, HAP_PACKAGE_ZIP: archive},
  });
  console.log(`扩展目录：${output}\n分发 ZIP：${archive}`);
}
