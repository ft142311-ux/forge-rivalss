import assert from 'node:assert/strict';
import test from 'node:test';
import { createFriendGiftId } from '../src/app/lib/social-gift-id.ts';

test('friend gift ids are globally collision-resistant and Firestore-safe', () => {
  const ids = Array.from({ length: 2048 }, () => createFriendGiftId());
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^g_[a-f0-9]{32}$/.test(id)));
});
