import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFriendConnections } from '../src/app/lib/friends.ts';

test('friend connections merge duplicate accepted requests in both directions', () => {
  const friends = normalizeFriendConnections(
    [
      { toId: 'manager-b', toName: 'Beta' },
      { toId: 'manager-a', toName: 'Alpha' },
    ],
    [
      { fromId: 'manager-b', fromName: 'Beta Manager' },
      { fromId: 'manager-c', fromName: 'Gamma' },
    ],
    'manager-self',
  );

  assert.deepEqual(friends, [
    { id: 'manager-a', name: 'Alpha' },
    { id: 'manager-b', name: 'Beta Manager' },
    { id: 'manager-c', name: 'Gamma' },
  ]);
});

test('friend connections ignore malformed IDs and the current manager', () => {
  const friends = normalizeFriendConnections(
    [
      { toId: '', toName: 'Invalid' },
      { toId: 'manager-self', toName: 'Self' },
      { toId: 'manager-valid', toName: '  Valid  ' },
    ],
    [
      { fromId: null, fromName: 'Missing' },
      { fromId: 'manager-valid', fromName: '' },
    ],
    'manager-self',
  );

  assert.deepEqual(friends, [{ id: 'manager-valid', name: 'Valid' }]);
});
