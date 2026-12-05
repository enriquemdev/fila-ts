'use client';

import { useWarnAboutChange } from '@refinedev/core';
import { useEffect, useRef } from 'react';

export const DEFAULT_UNSAVED_CHANGES_MESSAGE =
  'You have unsaved changes. Leave this page and discard them?';

interface NavigationEntryLike {
  readonly index: number;
}

interface NavigationLike {
  readonly currentEntry?: NavigationEntryLike | null;
}

function currentHistoryIndex(): number | null {
  const nav = (window as Window & { navigation?: NavigationLike }).navigation;
  const index = nav?.currentEntry?.index;
  return typeof index === 'number' && Number.isFinite(index) ? index : null;
}

/**
 * Warns before closing/reloading the tab (`beforeunload`), following an in-app `<a>` link, or
 * traversing browser history (`popstate` back/forward) while `dirty` is true, and keeps Refine's
 * `warnWhen` context in sync. Calls `onDiscard` when the user confirms leaving so discarded edits
 * do not survive React `<Activity mode="hidden">` caching.
 *
 * Known Next.js App Router limits (Next exposes no pre-navigation blocker API):
 * - On cancelled Back/Forward, `popstate` fires after the browser moves the history entry, so we
 *   restore the guarded entry with `history.go(delta)` (using `window.navigation.currentEntry.index`
 *   for exact Back/Forward/multi-step direction). Without the Navigation API, undo falls back to
 *   `history.go(1)` (handles Back; on Forward, keeping dirty state across `<Activity>` still lets
 *   returning via Back recover the draft).
 * - Imperative navigation (`router.push` / Refine `go()`) outside `<a>` clicks is not intercepted.
 */
export function useUnsavedChangesGuard(
  dirty: boolean,
  enabled = true,
  message = DEFAULT_UNSAVED_CHANGES_MESSAGE,
  onDiscard?: () => void,
): void {
  const { setWarnWhen } = useWarnAboutChange();
  const active = enabled && dirty;
  const onDiscardRef = useRef(onDiscard);
  onDiscardRef.current = onDiscard;

  useEffect(() => {
    setWarnWhen(active);
    if (!active) return;

    const stayPathname = window.location.pathname;
    const staySearch = window.location.search;
    const stayIndex = currentHistoryIndex();

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    // Capture phase on window: runs before React's and Next Link's click handlers.
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      let next: URL;
      try {
        next = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (next.origin !== window.location.origin) return;
      if (next.pathname === window.location.pathname && next.search === window.location.search) {
        return;
      }
      if (window.confirm(message)) {
        setWarnWhen(false);
        onDiscardRef.current?.();
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const onPopState = () => {
      // Ignore hash-only changes and our own `history.go(delta)` returning to the guarded URL.
      if (window.location.pathname === stayPathname && window.location.search === staySearch) {
        return;
      }
      if (window.confirm(message)) {
        setWarnWhen(false);
        onDiscardRef.current?.();
      } else {
        const nextIndex = currentHistoryIndex();
        const delta =
          stayIndex !== null && nextIndex !== null && nextIndex !== stayIndex
            ? stayIndex - nextIndex
            : 1;
        window.history.go(delta);
      }
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      setWarnWhen(false);
    };
  }, [active, message, setWarnWhen]);
}
