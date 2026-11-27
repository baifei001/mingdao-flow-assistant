import {normalizeBundle} from './graph.js';
import {redact} from './planner.js';

export function parseSnapshotText(text, label = '流程快照') {
  if (typeof text !== 'string' || !text.trim()) throw new Error(`${label}不能为空。`);
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label}不是有效的 JSON：${error.message}`);
  }
  try {
    return normalizeBundle(value);
  } catch (error) {
    throw new Error(`${label}格式不正确：${error.message}`);
  }
}

export function serializePlan(plan) {
  if (!plan || typeof plan !== 'object') throw new Error('没有可导出的合并方案。');
  return `${JSON.stringify(redact(plan), null, 2)}\n`;
}
