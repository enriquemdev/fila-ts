'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * `false` during SSR and the hydration render, `true` afterwards. Use it to render values that only
 * exist in the browser (the stored theme, `matchMedia`…) without a hydration mismatch (S3 §5).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
