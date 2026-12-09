import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeTournamentCatalogEntries } from '../src/app/lib/tournament-catalog.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('catalog keeps today registrations and active tournaments from previous dates', () => {
  const merged = mergeTournamentCatalogEntries(
    [
      { id: '2026-11-29-iron-kettle', date: '2026-11-29', status: 'registration' },
      { id: '2026-11-29-bronze-cup', date: '2026-11-29', status: 'groups' },
    ],
    [
      { id: '2026-11-28-initializing', date: '2026-11-28', status: 'initializing' },
      { id: '2026-11-28-groups', date: '2026-11-28', status: 'groups' },
      { id: '2026-11-28-gold-globe', date: '2026-11-28', status: 'active' },
    ],
  );

  assert.deepEqual(merged.map(item => item.id), [
    '2026-11-29-iron-kettle',
    '2026-11-29-bronze-cup',
    '2026-11-28-initializing',
    '2026-11-28-groups',
    '2026-11-28-gold-globe',
  ]);
});

test('active query snapshot wins for duplicate tournament records', () => {
  const merged = mergeTournamentCatalogEntries(
    [{ id: 'same', status: 'registration', participantCount: 8 }],
    [{ id: 'same', status: 'groups', participantCount: 16 }],
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'groups');
  assert.equal(merged[0].participantCount, 16);
});

test('catalog merge ignores malformed records and non-array inputs', () => {
  const merged = mergeTournamentCatalogEntries(
    [null, {}, { id: '   ' }, { id: 'valid', status: 'registration' }, ['array']],
    { id: 'not-an-array' },
  );

  assert.deepEqual(merged, [{ id: 'valid', status: 'registration' }]);
});

test("server catalog queries today's registrations and all active lifecycle states", () => {
  const source = read('../src/app/actions/tournament-system.ts');
  const start = source.indexOf('export async function getTournamentCatalogAction');
  const end = source.indexOf('export async function getTournamentDetailsAction', start);
  const action = source.slice(start, end);

  assert.ok(action.includes("where('date', '==', date)"));
  assert.ok(action.includes("where('status', 'in', ['initializing', 'groups', 'active'])"));
  assert.ok(action.includes('mergeTournamentCatalogEntries('));
});
