"use server";

import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { syncPlayerLifecycleWithDb } from '@/app/lib/player-profile-maintenance';

export const JUNIOR_MIN_AGE = 14;
export const JUNIOR_PROMOTION_AGE = 18;
export const JUNIOR_MAX_AGE = 19;
export const ADULT_MIN_AGE = 18;
export const ADULT_MAX_AGE = 36;

export function canPromoteJunior(age: { years: number; month: number }) {
  return age.years > JUNIOR_PROMOTION_AGE || (age.years === JUNIOR_PROMOTION_AGE && age.month >= 0);
}

export async function syncPlayerLifecycleAction(idToken: string) {
  const { uid } = await requireServerActor(idToken);
  return syncPlayerLifecycleWithDb(getAdminDb(), uid);
}
