import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssignments, secureShuffle } from '../server/draw.js';

test('secureShuffle returns a permutation without mutating its input', () => {
  const input = [1, 2, 3, 4, 5];
  const shuffled = secureShuffle(input);
  assert.deepEqual([...shuffled].sort(), input);
  assert.deepEqual(input, [1, 2, 3, 4, 5]);
});

test('assignments form a derangement with each participant selected once', () => {
  for (let count = 3; count <= 20; count += 1) {
    const participants = Array.from({ length: count }, (_, index) => index + 10);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const assignments = createAssignments(participants);
      assert.equal(assignments.length, count);
      assert.equal(new Set(assignments.map(({ giverId }) => giverId)).size, count);
      assert.equal(new Set(assignments.map(({ recipientId }) => recipientId)).size, count);
      for (const assignment of assignments) {
        assert.ok(participants.includes(assignment.giverId));
        assert.ok(participants.includes(assignment.recipientId));
        assert.notEqual(assignment.giverId, assignment.recipientId);
      }
    }
  }
});

test('draw refuses fewer than three participants', () => {
  assert.throws(() => createAssignments([1, 2]), /At least three/);
});

test('draw rejects duplicate and malformed participant IDs', () => {
  for (const ids of [[1,1,1], ['a','b','a'], [1,'1',2], [null,1,2], ['',1,2], null]) assert.throws(() => createAssignments(ids));
});
