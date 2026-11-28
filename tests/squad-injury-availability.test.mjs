import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const squad = read('../src/app/roster/squad/page.tsx');
const gameplay = read('../src/app/actions/gameplay.ts');

test('squad roster exposes injury status and links managers to medical care', () => {
  assert.match(squad, /isPlayerInjuredAt/);
  assert.ok(squad.includes('INJURED · ${remainingHours}h'));
  assert.ok(squad.includes('href="/training/medical"'));
  assert.ok(squad.includes('injuredRosterCount'));
});

test('injured players cannot be assigned or swapped into active lineup slots', () => {
  assert.ok(squad.includes('managedSlotIsActive || !isPlayerInjuredAt'));
  assert.ok(squad.includes('activeSlots.includes(slotKey) && incomingToTarget && isPlayerInjuredAt'));
  assert.ok(squad.includes('activeSlots.includes(selectedSlotForSwap) && incomingToSource && isPlayerInjuredAt'));
  assert.ok(gameplay.includes('isPlayerInjuredAt(selectedPlayer, Date.now())'));
});

test('team overall excludes injured starters while keeping injured bench players visible', () => {
  assert.ok(squad.includes('.filter(item => item.player && !isPlayerInjuredAt(item.player, now))'));
  assert.ok(squad.includes('const allAvailablePlayers = useMemo'));
});
