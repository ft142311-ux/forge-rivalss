import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const page = fs.readFileSync(new URL('src/app/associations/page.tsx', root), 'utf8');
const actions = fs.readFileSync(new URL('src/app/actions/associations.ts', root), 'utf8');
const rules = fs.readFileSync(new URL('firestore.rules', root), 'utf8');

test('association page routes every mutation through authenticated server actions', () => {
  assert.match(page, /createAssociationAction/);
  assert.match(page, /requestAssociationMembershipAction/);
  assert.match(page, /processAssociationRequestAction/);
  assert.match(page, /leaveAssociationAction/);
  assert.match(page, /kickAssociationMemberAction/);
  assert.match(page, /setAssociationDeputyAction/);
  assert.match(page, /disbandAssociationAction/);
  assert.doesNotMatch(page, /updateDocumentNonBlocking|setDocumentNonBlocking|writeBatch|arrayUnion|arrayRemove/);
});

test('association actions verify the authenticated actor and use Firestore transactions', () => {
  assert.match(actions, /requireServerActor/);
  assert.match(actions, /runTransaction/);
  assert.match(actions, /ownerId !== uid/);
  assert.match(actions, /deputyId !== uid/);
  assert.match(actions, /ASSOCIATION_JOIN_COOLDOWN/);
  assert.match(actions, /ASSOCIATION_LEAVE_COOLDOWN/);
  assert.match(actions, /INSUFFICIENT_CRYSTALS/);
});

test('association directory is signed-in readable but never client writable', () => {
  const match = rules.match(/match \/associations_v4\/\{associationId\} \{([\s\S]*?)\n    \}/);
  assert.ok(match, 'associations_v4 rule block exists');
  assert.match(match[1], /allow read: if signedIn\(\)/);
  assert.match(match[1], /allow create, update, delete: if false/);
});

test('association member navigation exposes roster and Association Cup only after joining', () => {
  assert.match(page, /id: 'roster', \.\.\.t\.tabs\.roster/);
  assert.match(page, /id: 'cup', \.\.\.t\.tabs\.cup/);
  assert.match(page, /case 'roster'/);
  assert.match(page, /case 'cup'/);
  assert.match(page, /if \(!myAssoc\) return null/);
  assert.match(page, /Управление составом будет доступно только лидеру ассоциации/);
});

test('association roster endpoint authenticates membership and returns only club entitlement fields', () => {
  assert.match(actions, /export async function getAssociationRosterAction/);
  assert.match(actions, /if \(!members\.some\(\(member\) => member\.uid === uid\)\) throw new Error\('FORBIDDEN'\)/);
  assert.match(actions, /licenseTier: entitlements\.licenseTier/);
  assert.match(actions, /isVip: entitlements\.isVip/);
  assert.match(page, /getAssociationRosterAction/);
  assert.match(page, /club\.clubName/);
});

test('association request processing rejects non-boolean decisions and malformed identifiers', () => {
  const start = actions.indexOf('export async function processAssociationRequestAction');
  const end = actions.indexOf('export async function leaveAssociationAction', start);
  assert.ok(start >= 0 && end > start);
  const action = actions.slice(start, end);
  assert.match(action, /typeof accept !== 'boolean'/);
  assert.match(action, /INVALID_ASSOCIATION_DECISION/);
  assert.match(action, /typeof associationId !== 'string'/);
  assert.match(action, /INVALID_ASSOCIATION_ID/);
  assert.match(action, /typeof applicantId !== 'string'/);
  assert.match(action, /INVALID_APPLICANT_ID/);
});
