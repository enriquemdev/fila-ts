'use client';

import { useWarnAboutChange } from '@refinedev/core';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

const MESSAGE = 'You have unsaved changes. Leave this page and discard them?';

/**
 * `@refinedev/nextjs-router/app` has no UnsavedChangesNotifier (only the pages router does), and
 * the app router offers no navigation-blocking API. While a form is dirty (Refine's `warnWhen`)
 * this asks before closing/reloading the tab and before following an in-app link.
 */
export function UnsavedChangesNotifier() {
  const { warnWhen, setWarnWhen } = useWarnAboutChange();
  const pathname = usePathname();

  // A completed navigation (e.g. the redirect after saving) starts clean.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on every pathname change
  useEffect(() => {
    setWarnWhen(false);
  }, [pathname, setWarnWhen]);

  useEffect(() => {
    if (!warnWhen) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    // Capture phase on window: runs before React's (and next/link's) click handlers.
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      const next = new URL(anchor.href);
      if (next.origin !== window.location.origin) return;
      if (next.pathname === window.location.pathname && next.search === window.location.search) {
        return;
      }
      if (window.confirm(MESSAGE)) {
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
    };
  }, [warnWhen, setWarnWhen]);

  return null;
}
