'use client';

import { useWarnAboutChange } from '@refinedev/core';
import { useEffect } from 'react';

export const DEFAULT_UNSAVED_CHANGES_MESSAGE =
  'You have unsaved changes. Leave this page and discard them?';

/**
 * Warns before closing/reloading the tab (`beforeunload`) and before following an in-app `<a>`
 * link while `dirty` is true, and keeps Refine's `warnWhen` context in sync.
 *
 * `@refinedev/nextjs-router/app` does not ship an `UnsavedChangesNotifier`, and Next's App Router
 * keeps visited pages mounted under React `<Activity mode="hidden">`. Because the listeners live
 * inside a `useEffect` owned by the visible form, hiding or unmounting the form automatically
 * tears down the listeners and resets `warnWhen`.
 */
export function useUnsavedChangesGuard(
  dirty: boolean,
  enabled = true,
  message = DEFAULT_UNSAVED_CHANGES_MESSAGE,
): void {
  const { setWarnWhen } = useWarnAboutChange();
  const active = enabled && dirty;

  useEffect(() => {
    setWarnWhen(active);
    if (!active) return;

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
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('click', onClick, true);
      setWarnWhen(false);
    };
  }, [active, message, setWarnWhen]);
}
