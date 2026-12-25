export type SavedNotificationState = {
  read: string[];
  dismissed: string[];
};

export const NOTIFICATION_STORAGE_PREFIX = 'forge_rivals_club_notifications_v1_';
export const NOTIFICATIONS_UPDATED_EVENT = 'forge-rivals-notifications-updated';

export function getNotificationStorageKey(userId: string): string {
  return `${NOTIFICATION_STORAGE_PREFIX}${userId || 'guest'}`;
}

export function readSavedNotificationState(key: string): SavedNotificationState {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      read: Array.isArray(raw.read) ? raw.read.filter((id: unknown) => typeof id === 'string') : [],
      dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.filter((id: unknown) => typeof id === 'string') : [],
    };
  } catch {
    return { read: [], dismissed: [] };
  }
}
