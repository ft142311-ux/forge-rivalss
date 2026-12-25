'use client';

import { useEffect } from 'react';
import { useUser } from '@/firebase';
import { recordManagerPresenceAction } from '@/app/actions/manager-presence';

const HEARTBEAT_INTERVAL_MS = 60_000;

/** Publishes only the authenticated manager's server-timestamped presence. */
export function ManagerPresenceHeartbeat() {
  const { user } = useUser();

  useEffect(() => {
    if (!user?.uid) return;
    let active = true;
    let inFlight = false;

    const heartbeat = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const result = await recordManagerPresenceAction(await user.getIdToken());
        if (!result.success && active) {
          console.warn('[MANAGER PRESENCE] heartbeat rejected', result.error);
        }
      } catch (error) {
        if (active) console.warn('[MANAGER PRESENCE] heartbeat failed', error);
      } finally {
        inFlight = false;
      }
    };

    void heartbeat();
    const interval = window.setInterval(() => { void heartbeat(); }, HEARTBEAT_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void heartbeat();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user]);

  return null;
}
