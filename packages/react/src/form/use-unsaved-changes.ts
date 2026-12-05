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

interface ActivePopStateGuard {
  readonly token: symbol;
  readonly stayPathname: string;
  readonly staySearch: string;
  readonly stayIndex: number | null;
  readonly message: string;
  readonly setWarnWhen: (value: boolean) => void;
  readonly onDiscard: () => void;
}

let activePopStateGuard: ActivePopStateGuard | null = null;
let popStateListenerAttached = false;

function handleGlobalPopState(): void {
  const guard = activePopStateGuard;
  if (!guard) return;
  // Ignore hash-only changes and our own `history.go(delta)` returning to the guarded URL.
  if (
    window.location.pathname === guard.stayPathname &&
    window.location.search === guard.staySearch
  ) {
    return;
  }
  if (window.confirm(guard.message)) {
    clearPopStateGuard(guard.token);
    guard.setWarnWhen(false);
    guard.onDiscard();
  } else {
    const nextIndex = currentHistoryIndex();
    const delta =
      guard.stayIndex !== null && nextIndex !== null && nextIndex !== guard.stayIndex
        ? guard.stayIndex - nextIndex
        : 1;
    window.history.go(delta);
  }
}

function setPopStateGuard(guard: ActivePopStateGuard): void {
  activePopStateGuard = guard;
  if (!popStateListenerAttached) {
    window.addEventListener('popstate', handleGlobalPopState);
    popStateListenerAttached = true;
  }
}

function clearPopStateGuard(token: symbol): void {
  if (activePopStateGuard?.token !== token) return;
  activePopStateGuard = null;
  if (popStateListenerAttached) {
    window.removeEventListener('popstate', handleGlobalPopState);
    popStateListenerAttached = false;
  }
}

/**
 * Warns before closing/reloading the tab (`beforeunload`), following an in-app `<a>` link, or
 * traversing browser history (`popstate` back/forward) while `dirty` is true, and keeps Refine's
 * `warnWhen` context in sync. Calls `onDiscard` when the user confirms leaving so discarded edits
 * do not survive React `<Activity mode="hidden">` caching.
 *
 * Known Next.js App Router limits (Next exposes no pre-navigation blocker API):
 * - Next's App Router registers its `popstate` listener before page components mount and hides
 *   the outgoing page under `<Activity mode="hidden">` synchronously during `popstate`, tearing
 *   down effects before a component-scoped `popstate` listener would run. Keeping the `popstate`
 *   guard at module scope and deferring its teardown to the next macrotask lets it run in the same
 *   `popstate` dispatch, prompt, and either call `onDiscard` or reverse the traversal with
 *   `history.go(delta)` (using `window.navigation.currentEntry.index` for exact Back/Forward
 *   direction). Without the Navigation API, undo falls back to `history.go(1)` (handles Back;
 *   on Forward, keeping dirty state across `<Activity>` still lets returning via Back recover it).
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
  const tokenRef = useRef<symbol | null>(null);

  useEffect(() => {
    setWarnWhen(active);
    if (!active) {
      if (tokenRef.current) {
        clearPopStateGuard(tokenRef.current);
        tokenRef.current = null;
      }
      return;
    }

    const token = Symbol('fila-unsaved-guard');
    tokenRef.current = token;

    setPopStateGuard({
      token,
      stayPathname: window.location.pathname,
      staySearch: window.location.search,
      stayIndex: currentHistoryIndex(),
      message,
      setWarnWhen,
      onDiscard: () => onDiscardRef.current?.(),
    });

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
        clearPopStateGuard(token);
        setWarnWhen(false);
        onDiscardRef.current?.();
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
      // Defer clearing the popstate guard to the next macrotask: browsers run a microtask
      // checkpoint between individual event listeners, so a microtask would still fire between
      // Next's earlier `popstate` listener (which hides `<Activity>`) and our `popstate` handler.
      setTimeout(() => clearPopStateGuard(token), 0);
    };
  }, [active, message, setWarnWhen]);
}
