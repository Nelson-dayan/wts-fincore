"use client";

import { useEffect } from "react";

/**
 * Persists and restores scroll position across page reloads and back/forward navigation.
 */
export function useScrollRestoration(storageKey: string): void {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const key = `scroll-pos:${storageKey}`;

    const saved = sessionStorage.getItem(key);
    if (saved) {
      const y = Number(saved);
      if (Number.isFinite(y) && y > 0) {
        requestAnimationFrame(() => window.scrollTo(0, y));
      }
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const handleScroll = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        sessionStorage.setItem(key, String(window.scrollY));
      }, 150);
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      window.removeEventListener("scroll", handleScroll);
    };
  }, [storageKey]);
}
