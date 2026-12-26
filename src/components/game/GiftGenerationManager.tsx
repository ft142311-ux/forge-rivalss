'use client';

import { useEffect, useRef } from 'react';
import { useGameState } from '@/app/lib/store';
import { getMoscowDateString } from '@/app/lib/time-utils';

/**
 * Gift stock is generated and persisted by the server. The manager component
 * only requests the daily S-Tier grant; it never fabricates client-side gifts.
 */
export function GiftGenerationManager() {
  const { isLoaded, activeLicenseTier, lastGiftGenDate, generateDailyGifts } = useGameState();
  const lastProcessedDateRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoaded || activeLicenseTier !== 1) return;

    const today = getMoscowDateString();
    if (lastGiftGenDate === today || lastProcessedDateRef.current === today) return;

    lastProcessedDateRef.current = today;
    void generateDailyGifts().then((success) => {
      if (!success) lastProcessedDateRef.current = null;
    });
  }, [isLoaded, activeLicenseTier, lastGiftGenDate, generateDailyGifts]);

  return null;
}
