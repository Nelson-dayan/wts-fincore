"use client";

import { useEffect, useState } from "react";

/**
 * Debounces a rapidly changing value (e.g., search input) to avoid firing
 * unnecessary API requests on every keystroke.
 */
export function useDebounce<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
