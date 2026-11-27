import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSnapshotText, serializePlan} from '../src/io.js';

test('parses a JSON snapshot and returns normalized flows', () => {
  const snapshot = JSON.stringify({
    parentId: 'parent',
    processes: [
      {id: 'parent', startEventId: 'p-start', flowNodeMap: {
        'p-start': {id: 'p-start', typeId: 0, nextId: ''},
      }},
    ],
  });

  const bundle = parseSnapshotText(snapshot, '父流程');

  assert.equal(bundle.parentId, 'parent');
  assert.equal(bundle.flows.parent.startId, 'p-start');
});

test('serializes plans without executable or secret material', () => {
  const text = serializePlan({
    readOnly: true,
    executable: false,
    token: 'should-not-appear',
    issues: [],
  });

  assert.match(text, /"readOnly": true/);
  assert.match(text, /"executable": false/);
  assert.doesNotMatch(text, /should-not-appear/);
});
