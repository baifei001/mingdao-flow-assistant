import {typeOf} from './graph.js';

export function recordCardinality(node) {
  if (typeOf(node) === 13) return 'many';
  if (typeOf(node) === 7 || (typeOf(node) === 0 && [1, 6, 8, 9].includes(Number(node.appType)))) return 'single';
  if (typeOf(node) === 6) {
    if (String(node.actionId) === '20') return 'single';
    // HAP switches create-record nodes to batch mode through selectNodeId.
    if (String(node.actionId) === '1') return node.selectNodeId ? 'many' : 'single';
    if (String(node.actionId) === '21') return 'many';
  }
  return '';
}

export function sameWorksheet(source, target) {
  return !!source?.appId && source.appId === target?.appId
    && source.appType != null && target.appType != null
    && Number(source.appType) > 0 && Number(source.appType) === Number(target.appType);
}

export function sameRecordSource(source, target) {
  const kind = recordCardinality(source);
  return sameWorksheet(source, target) && !!kind && kind === recordCardinality(target);
}

export function accessibleNode(rows, id, anchorId) {
  const index = rows.findIndex(row => row.id === id);
  const anchor = rows.findIndex(row => row.id === anchorId);
  return index >= 0 && anchor >= index
    && rows[index].context.every((part, offset) => rows[anchor].context[offset] === part);
}

export function updateReferenceMetadata(value, targets) {
  if (Array.isArray(value)) return value.map(item => updateReferenceMetadata(item, targets));
  if (!value || typeof value !== 'object') return value;
  const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, updateReferenceMetadata(item, targets)]));
  const target = typeof value.nodeId === 'string' ? targets[value.nodeId] : null;
  if (target) {
    const metadata = {
      nodeName: target.name || target.id, nodeTypeId: typeOf(target),
      nodeAppId: target.appId, nodeAppType: target.appType, nodeActionId: target.actionId || '',
    };
    for (const [key, item] of Object.entries(metadata)) {
      if (Object.hasOwn(result, key) && item !== undefined) result[key] = item;
    }
  }
  return result;
}
