'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Whether a media query matches (WP2.11). `false` on the server and before hydration, so the first
 * paint is the wide layout; narrow screens switch right after mounting.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/**
 * The content-box width of an element (pass it from a callback ref: `useState` + `ref={set}`), updated on resize (`ResizeObserver`); `undefined` until it is
 * measured (server, first render, environments without layout).
 */
export function useElementWidth(element: HTMLElement | null): number | undefined {
  const [width, setWidth] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
