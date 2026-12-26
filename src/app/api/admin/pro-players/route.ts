import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAdminActor } from '@/lib/server-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SKILLS = [
  'lastHitting', 'mapAwareness', 'positioning', 'reflexes', 'manaManagement',
  'objectiveControl', 'communication', 'tiltResistance', 'versatility', 'ganking',
] as const;
const ROLES = ['carry', 'mid', 'offlane', 'support', 'hardSupport'] as const;
const BETA_PROJECT = 'forge-rivals-beta';
const PREVIEW_BRANCH = 'feature/admin-pro-player-database';

type PlayerInput = {
  realName?: unknown;
  nickname?: unknown;
  country?: unknown;
  age?: unknown;
  role?: unknown;
  secondaryRoles?: unknown;
  teamName?: unknown;
  photoUrl?: unknown;
  overallRating?: unknown;
  skills?: unknown;
  notes?: unknown;
};

function respond(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' },
  });
}

function assertBetaPreview() {
  const emulator = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === 'true';
  if (emulator) {
    const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    if (project !== 'demo-forge-rivals') throw new Error('BETA_ADMIN_SCOPE_MISMATCH');
    return;
  }
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== PREVIEW_BRANCH ||
      project !== BETA_PROJECT ||
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== BETA_PROJECT) {
    throw new Error('BETA_PREVIEW_SCOPE_MISMATCH');
  }
}

async function authorize(request: NextRequest) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  if (!match) throw new Error('AUTHENTICATION_REQUIRED');
  assertBetaPreview();
  return requireAdminActor(match[1]);
}

function cleanString(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeInput(input: PlayerInput) {
  const realName = cleanString(input.realName, 80);
  const nickname = cleanString(input.nickname, 40);
  const country = cleanString(input.country, 56);
  const teamName = cleanString(input.teamName, 80);
  const notes = cleanString(input.notes, 1000);
  const role = typeof input.role === 'string' && (ROLES as readonly string[]).includes(input.role) ? input.role : '';
  const ageNumber = input.age === '' || input.age == null ? null : Number(input.age);
  const ratingNumber = input.overallRating === '' || input.overallRating == null ? null : Number(input.overallRating);
  const photoUrl = cleanString(input.photoUrl, 500);
  if (!nickname) throw new Error('NICKNAME_REQUIRED');
  if (!role) throw new Error('VALID_ROLE_REQUIRED');
  if (ageNumber !== null && (!Number.isInteger(ageNumber) || ageNumber < 13 || ageNumber > 70)) throw new Error('INVALID_AGE');
  if (ratingNumber !== null && (!Number.isFinite(ratingNumber) || ratingNumber < 0 || ratingNumber > 100)) throw new Error('INVALID_OVERALL_RATING');
  if (photoUrl) {
    try {
      const url = new URL(photoUrl);
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
    } catch { throw new Error('INVALID_PHOTO_URL'); }
  }

  const rawSkills = input.skills && typeof input.skills === 'object' ? input.skills as Record<string, unknown> : {};
  const skills: Record<string, number> = {};
  for (const key of SKILLS) {
    const value = Number(rawSkills[key] ?? 50);
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('INVALID_SKILL_VALUE');
    skills[key] = Math.round(value);
  }
  const secondaryRoles = Array.isArray(input.secondaryRoles)
    ? [...new Set(input.secondaryRoles.filter((item): item is string => typeof item === 'string' && (ROLES as readonly string[]).includes(item) && item !== role))].slice(0, 4)
    : [];
  const calculated = Math.round(Object.values(skills).reduce((sum, value) => sum + value, 0) / SKILLS.length);

  return {
    kind: 'professional',
    realName, nickname, country, age: ageNumber, role, secondaryRoles,
    teamName, photoUrl, skills,
    overallRating: ratingNumber === null ? calculated : Math.round(ratingNumber),
    overallRatingMode: ratingNumber === null ? 'calculated' : 'manual',
    notes,
  };
}

function statusFor(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'AUTHENTICATION_REQUIRED') return 401;
  if (message === 'ADMIN_REQUIRED') return 403;
  if (message.includes('SCOPE_MISMATCH')) return 403;
  if (message.endsWith('_REQUIRED') || message.startsWith('INVALID_') || message === 'VALID_ROLE_REQUIRED') return 400;
  if (message === 'SERVER_DATABASE_UNAVAILABLE') return 503;
  return 500;
}

export async function GET(request: NextRequest) {
  try {
    await authorize(request);
    const db = getAdminDb();
    const snapshot = await db.collection('pro_players_v1').limit(300).get();
    const players = snapshot.docs
      .map((doc) => ({ id: doc.id, ...JSON.parse(JSON.stringify(doc.data())) }))
      .sort((a: any, b: any) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return respond(200, { success: true, players, count: players.length, project: BETA_PROJECT });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PRO_PLAYER_LIST_FAILED';
    console.error('[PRO PLAYER ADMIN] List failed:', message);
    return respond(statusFor(error), { success: false, error: message === 'ADMIN_REQUIRED' || message.includes('SCOPE_MISMATCH') || message === 'AUTHENTICATION_REQUIRED' ? message : 'PRO_PLAYER_LIST_FAILED' });
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await authorize(request);
    const body = await request.json() as PlayerInput;
    const player = normalizeInput(body);
    const db = getAdminDb();
    const ref = db.collection('pro_players_v1').doc();
    await ref.create({
      ...player,
      status: 'active',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: actor.uid,
      updatedBy: actor.uid,
    });
    return respond(201, { success: true, id: ref.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PRO_PLAYER_CREATE_FAILED';
    console.error('[PRO PLAYER ADMIN] Create failed:', message);
    return respond(statusFor(error), { success: false, error: message === 'ADMIN_REQUIRED' || message.includes('SCOPE_MISMATCH') || message === 'AUTHENTICATION_REQUIRED' || message.endsWith('_REQUIRED') || message.startsWith('INVALID_') || message === 'VALID_ROLE_REQUIRED' ? message : 'PRO_PLAYER_CREATE_FAILED' });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const actor = await authorize(request);
    const body = await request.json() as PlayerInput & { id?: unknown };
    const id = cleanString(body.id, 128);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('INVALID_PLAYER_ID');
    const player = normalizeInput(body);
    const db = getAdminDb();
    const ref = db.collection('pro_players_v1').doc(id);
    const existing = await ref.get();
    if (!existing.exists) return respond(404, { success: false, error: 'PRO_PLAYER_NOT_FOUND' });
    await ref.set({
      ...player,
      status: existing.data()?.status === 'archived' ? 'archived' : 'active',
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    }, { merge: true });
    return respond(200, { success: true, id });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PRO_PLAYER_UPDATE_FAILED';
    console.error('[PRO PLAYER ADMIN] Update failed:', message);
    return respond(statusFor(error), { success: false, error: message === 'ADMIN_REQUIRED' || message.includes('SCOPE_MISMATCH') || message === 'AUTHENTICATION_REQUIRED' || message.startsWith('INVALID_') || message === 'VALID_ROLE_REQUIRED' ? message : 'PRO_PLAYER_UPDATE_FAILED' });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await authorize(request);
    const id = cleanString(new URL(request.url).searchParams.get('id'), 128);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('INVALID_PLAYER_ID');
    const db = getAdminDb();
    const ref = db.collection('pro_players_v1').doc(id);
    const existing = await ref.get();
    if (!existing.exists) return respond(404, { success: false, error: 'PRO_PLAYER_NOT_FOUND' });
    await ref.set({ status: 'archived', archivedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    return respond(200, { success: true, id, archived: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PRO_PLAYER_ARCHIVE_FAILED';
    console.error('[PRO PLAYER ADMIN] Archive failed:', message);
    return respond(statusFor(error), { success: false, error: message === 'ADMIN_REQUIRED' || message.includes('SCOPE_MISMATCH') || message === 'AUTHENTICATION_REQUIRED' || message.startsWith('INVALID_') ? message : 'PRO_PLAYER_ARCHIVE_FAILED' });
  }
}
