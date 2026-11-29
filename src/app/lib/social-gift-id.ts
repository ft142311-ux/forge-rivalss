import { randomUUID } from 'node:crypto';

/**
 * Gift IDs are used as recipient-side idempotency keys. They must be unique
 * across managers, not merely within one manager's daily inventory.
 */
export function createFriendGiftId(): string {
  return 'g_' + randomUUID().replace(/-/g, '');
}
