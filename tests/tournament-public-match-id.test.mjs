import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNumericMatchId } from '../src/app/lib/match-id-allocator.ts';

test('tournament public match IDs use the shared canonical positive numeric namespace', () => {
  for (const id of ['1', '42', '896', '9007199254740991']) {
    assert.doesNotThrow(() => assertNumericMatchId(id));
  }
  for (const id of ['', '0', '00', '01', '00042', '-1', '+1', '1.0', '1e3', 'abc']) {
    assert.throws(() => assertNumericMatchId(id), /INVALID_NUMERIC_MATCH_ID/);
  }
});
