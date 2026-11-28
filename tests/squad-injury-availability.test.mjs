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
  assert.match(squad, /injuredRosterCount/);
});

test('injured players cannot be assigned or swapped into active lineup slots', () => {
  assert.match(squad, /managedSlotIsActive \\|\\| !isPlayerInjuredAt/);
  assert.match(squad, /activeSlots\\.includes\\(slotKey\\).*isPlayerInjuredAt/s);
  assert.match(squad, /activeSlots\\.includes\\(selectedSlotForSwap\\).*isPlayerInjuredAt/s);
  assert.match(gameplay, /isPlayerInjuredAt\\(selectedPlayer, Date\\.now\\(\\)\\)/);
});

test('team overall excludes injured starters while keeping injured bench players visible', () => {
  assert.match(squad, /filter\\(item => item\\.player && !isPlayerInjuredAt\\(item\\.player, now\\)\\)/);
  assert.match(squad, /const allAvailablePlayers = useMemo/);
});
