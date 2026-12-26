import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../src/app/actions/finances-server.ts', import.meta.url), 'utf8');
const indexes = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8'));

test('finance ledger reads are authenticated and scoped to the caller UID', () => {
  assert.match(server, /getMyFinanceLedgerAction\(idToken: string\)/);
  assert.match(server, /requireServerActor\(idToken\)/);
  assert.match(server, /where\('userId', '==', uid\)/);
  assert.match(server, /where\('timestamp', '>=', windowStart\)/);
  assert.match(server, /orderBy\('timestamp', 'desc'\)/);
  assert.match(server, /limit\(500\)/);
  assert.doesNotMatch(server, /collection\('economy_transactions'\)\.get\(\)/);
});

test('finance ledger composite index supports the user and descending timestamp query', () => {
  const index = indexes.indexes.find(entry => entry.collectionGroup === 'economy_transactions');
  assert.ok(index);
  assert.deepEqual(index.fields, [
    { fieldPath: 'userId', order: 'ASCENDING' },
    { fieldPath: 'timestamp', order: 'DESCENDING' },
  ]);
});

test('finance ledger response exposes only normalized transaction fields', () => {
  assert.match(server, /id: document\.id/);
  assert.match(server, /amount,[\s\S]*currency,[\s\S]*type:[\s\S]*description:[\s\S]*referenceId:[\s\S]*timestamp:/);
  assert.match(server, /FINANCE_HISTORY_UNAVAILABLE/);
});
