import {readFile, writeFile} from 'node:fs/promises';
import {parseSnapshotText, serializePlan} from '../src/io.js';

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error('用法：node scripts/export-cli.mjs <plan.json> <output.json>');
  process.exitCode = 1;
} else {
  const input = JSON.parse(await readFile(inputPath, 'utf8'));
  // Validate that the input is JSON-shaped without inventing a platform write operation.
  if (input.snapshot) parseSnapshotText(JSON.stringify(input.snapshot), '流程快照');
  await writeFile(outputPath, serializePlan(input), 'utf8');
  console.log(`已导出只读方案：${outputPath}`);
}
