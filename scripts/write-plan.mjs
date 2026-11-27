import {readFile, writeFile} from 'node:fs/promises';
import {buildWriteManifest} from '../src/writer.js';

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error('用法：node scripts/write-plan.mjs <preview.json> <write-manifest.json>');
  process.exitCode = 1;
} else {
  const plan = JSON.parse(await readFile(inputPath, 'utf8'));
  const manifest = buildWriteManifest(plan);
  await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`已生成只读写入清单：${outputPath}`);
}
