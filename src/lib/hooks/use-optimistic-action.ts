"use client";

import { useCallback, useState } from "react";

/**
 * Runs an optimistic state update immediately and rolls back automatically
 * if the underlying async mutation fails.
 */
export function useOptimisticAction<T>(initialState: T) {
  const [state, setState] = useState<T>(initialState);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (optimisticUpdater: (prev: T) => T, mutation: () => Promise<void>) => {
      const snapshot = state;
      setError(null);
      setPending(true);
      setState(optimisticUpdater);
      try {
        await mutation();
      } catch (err) {
        setState(snapshot);
        setError(err instanceof Error ? err.message : "Action failed");
        throw err;
      } finally {
        setPending(false);
      }
    },
    [state]
  );

  return { state, setState, pending, error, run };
}
