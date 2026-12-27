import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync(new URL('../app/api/seasons/route.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');

test('season control API is Beta admin-only and supports only pause/resume', () => {
  assert.match(route, /requireControlAdmin\(bearer\[1\]\)/);
  assert.match(route, /body\.action !== 'pause' && body\.action !== 'resume'/);
  assert.match(route, /const PROJECT|forge-rivals-beta/);
  assert.match(route, /season_admin_audit_v1/);
  assert.match(route, /actorUid: actor\.uid/);
});

test('season pause writes config and audit entry in one transaction', () => {
  assert.match(route, /db\.runTransaction/);
  assert.match(route, /schedulerPaused,/);
  assert.match(route, /tx\.create\(auditRef/);
  assert.match(route, /tx\.set\(configRef/);
});

test('season health endpoint reports canonical league fixture and numeric ID integrity', () => {
  assert.match(route, /EXPECTED_LEAGUE_MATCHES = 840/);
  assert.match(route, /invalidNumericIds/);
  assert.match(route, /\^\[1-9\]\[0-9\]\*\$/);
  assert.match(route, /duplicateIds/);
  assert.match(route, /unfinishedMatches/);
  assert.match(route, /expectedTables: 15/);
  assert.match(route, /expectedSlots: 120/);
  assert.match(route, /match_id_registry_v1/);
  assert.match(route, /duplicateGlobalIds/);
  assert.match(route, /registryHashMismatches/);
  assert.match(route, /sequenceHealthy/);
  assert.match(page, /Глобальный реестр Match ID/);
});

test('control dashboard exposes explicit confirmation and explains pause is not an interrupt', () => {
  assert.match(page, /Управление сезонами/);
  assert.match(page, /window\.confirm/);
  assert.match(page, /Уже выполняющийся цикл не будет прерван/);
  assert.match(page, /Приостановить сезонный цикл/);
  assert.match(page, /Возобновить сезонный цикл/);
});


test('season administration dashboard exposes recent auditable operator actions', () => {
  assert.match(route, /orderBy\('createdAt', 'desc'\)\.limit\(20\)/);
  assert.match(route, /recentActions:/);
  assert.match(route, /actorUid:/);
  assert.match(page, /Журнал действий администратора/);
  assert.match(page, /item\.actorUid/);
});
