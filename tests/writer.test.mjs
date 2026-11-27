import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWriteManifest} from '../src/writer.js';

function candidatePlan() {
  return {
    status: 'candidate',
    stats: {blockers: 0},
    parentId: 'parent',
    parentName: '父流程',
    childId: 'child',
    childName: '子流程',
    insertion: {targetId: 'source', targetName: '获取订单', position: 'after'},
    insertedNodes: [
      {previewId: 'preview_1', name: '查询明细', type: 13},
      {previewId: 'preview_2', name: '更新状态', type: 6},
    ],
    parentPatches: [{nodeId: 'source', field: 'nextId', before: 'after', after: 'preview_1'}],
    executionGuard: {continuation: 'after'},
  };
}

test('builds a confirmation-gated dry-run manifest from a candidate plan', () => {
  const manifest = buildWriteManifest(candidatePlan());

  assert.equal(manifest.kind, 'mingdao-write-manifest');
  assert.equal(manifest.readOnly, true);
  assert.equal(manifest.executable, false);
  assert.equal(manifest.requiresFinalConfirmation, true);
  assert.deepEqual(manifest.aliases.map(item => item.nodeType), ['get_multiple', 'update_record']);
});

test('rejects blocked plans before any write manifest is built', () => {
  assert.throws(() => buildWriteManifest({...candidatePlan(), status: 'blocked'}), /candidate/);
});
