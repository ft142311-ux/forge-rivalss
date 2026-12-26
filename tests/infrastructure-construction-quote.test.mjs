import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONSTRUCTION_CONFIG,
  getInfrastructureConstructionQuote,
} from '../src/app/lib/infrastructure-construction.ts';

test('all five facility sections share the server construction price and duration schedule', () => {
  const cases = [
    ['arena', 'pressCenterLevel', 15000],
    ['hq', 'financeLevel', 25000],
    ['bootcamp', 'bootcampLevel', 40000],
    ['academy', 'youthBootcampLevel', 35000],
    ['medical', 'physiotherapyLevel', 30000],
  ];
  for (const [section, id, baseCost] of cases) {
    assert.equal(CONSTRUCTION_CONFIG[section].baseCost, baseCost);
    const quote = getInfrastructureConstructionQuote(section, id, 1, {});
    assert.equal(quote.nextLevel, 2);
    assert.equal(quote.grossCost, baseCost * 2);
    assert.equal(quote.cost, baseCost * 2);
    assert.equal(quote.discountAmount, 0);
    assert.equal(quote.durationHours, 8);
    assert.equal(quote.durationMs, 8 * 60 * 60 * 1000);
  }
});

test('finance and financier discounts produce the same exact payable quote as server charging', () => {
  const profile = {
    hq: { financeLevel: 10 },
    staff: { financier: { id: 'financier-quote', role: 'financier', salary: 1500 } },
  };
  const quote = getInfrastructureConstructionQuote('academy', 'scoutsLevel', 2, profile);
  assert.equal(quote.grossCost, 105000);
  assert.equal(quote.cost, 89775);
  assert.equal(quote.discountAmount, 15225);
  assert.equal(quote.durationHours, 12);
});

test('construction quotes reject unsupported facilities and malformed persisted levels', () => {
  assert.throws(() => getInfrastructureConstructionQuote('academy', 'unknownLevel', 0, {}), /INVALID_CONSTRUCTION/);
  assert.throws(() => getInfrastructureConstructionQuote('hq', 'financeLevel', -1, {}), /INVALID_CONSTRUCTION_STATE/);
});

test('every infrastructure page displays and guards the shared discounted quote', async () => {
  const { readFile } = await import('node:fs/promises');
  const cases = [
    ['arena', 'src/app/training/arena/page.tsx'],
    ['hq', 'src/app/training/hq/page.tsx'],
    ['bootcamp', 'src/app/training/bootcamp/page.tsx'],
    ['academy', 'src/app/training/academy/page.tsx'],
    ['medical', 'src/app/training/medical/page.tsx'],
  ];
  for (const [section, path] of cases) {
    const page = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert.ok(page.includes(`getInfrastructureConstructionQuote('${section}'`), section + ' does not use the shared quote');
    assert.ok(page.includes('selectedConstructionQuote?.cost'), section + ' does not display the payable cost');
    assert.ok(page.includes('credits < selectedConstructionQuote.cost'), section + ' does not guard affordability using the payable cost');
  }
  const arena = await readFile(new URL('../src/app/training/arena/page.tsx', import.meta.url), 'utf8');
  assert.ok(arena.includes('applyInfrastructureCostDiscount(expansionQuote.cost, { hq, staff })'));
  assert.ok(arena.includes('credits < expansionCost'));
});
