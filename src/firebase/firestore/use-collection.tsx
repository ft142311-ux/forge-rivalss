'use client';

import { useState, useEffect, useRef } from 'react';
import {
  Query,
  onSnapshot,
  DocumentData,
  FirestoreError,
  QuerySnapshot,
  CollectionReference,
} from 'firebase/firestore';

export type WithId<T> = T & { id: string };

export interface UseCollectionResult<T> {
  data: WithId<T>[] | null;
  isLoading: boolean;
  error: FirestoreError | Error | null;
  fromCache: boolean;
}

/**
 * Hook for subscribing to Firestore collections.
 * Keeps the last materialized collection when Firestore emits metadata-only
 * snapshots, avoiding an unnecessary full document mapping and React update.
 */
export function useCollection<T = any>(
    memoizedTargetRefOrQuery: (CollectionReference<DocumentData> | Query<DocumentData>) | null | undefined,
): UseCollectionResult<T> {
  const [data, setData] = useState<WithId<T>[] | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [fromCache, setFromCache] = useState<boolean>(true);
  const [error, setError] = useState<FirestoreError | Error | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const dataRef = useRef<WithId<T>[] | null>(null);

  useEffect(() => {
    dataRef.current = null;

    if (!memoizedTargetRefOrQuery) {
      setData(null);
      setIsLoading(false);
      setFromCache(false);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);

    let active = true;

    const timer = setTimeout(() => {
      if (!active) return;

      unsubscribeRef.current = onSnapshot(
        memoizedTargetRefOrQuery,
        { includeMetadataChanges: true },
        (snapshot: QuerySnapshot<DocumentData>) => {
          if (!active) return;

          // docChanges() excludes metadata-only changes by default, even though
          // the listener includes metadata events. Materialize only when the
          // collection is first received or its documents actually changed.
          const documentChanges = snapshot.docChanges();
          if (dataRef.current === null || documentChanges.length > 0) {
            const results: WithId<T>[] = [];
            snapshot.forEach((doc) => {
              results.push({ ...(doc.data() as T), id: doc.id });
            });
            dataRef.current = results;
            setData(results);
          }

          setFromCache(snapshot.metadata.fromCache);
          setIsLoading(false);
        },
        (fError: FirestoreError) => {
          if (!active) return;
          console.warn('Firestore Collection Stream Error:', fError.code, fError.message);
          setError(fError);
          setIsLoading(false);
        }
      );
    }, 20);

    return () => {
      active = false;
      clearTimeout(timer);
      if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
      }
    };
  }, [memoizedTargetRefOrQuery]);

  return { data, isLoading, error, fromCache };
}
