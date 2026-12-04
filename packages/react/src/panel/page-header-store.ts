/**
 * Page → shell channel (WP1.4 review I4): each page publishes its breadcrumbs and record title; the
 * panel layout shows those of the visible page, and registers the header DOM slot where
 * `<FilaPageHeaderActions>` portals page actions inside the page's own React subtree.
 *
 * Pages publish from layout effects and withdraw in their cleanup. Next keeps visited pages
 * mounted but hidden (`cacheComponents`/Activity), and React tears down the effects of a hidden
 * subtree (and re-runs them when it is shown again), so a hidden page has no entry here and can
 * never overwrite the visible page's header, even if it re-renders. When several pages are
 * registered, the most recently registered one wins.
 */
import type { BreadcrumbEntry } from '../layout/types.ts';
import type { FilaRoute } from '../routing/routes.ts';

/** What a page can set in the shell header (`useFilaPageHeader`). Every field is optional. */
export interface FilaPageHeader {
  /**
   * The record's display title (show/edit pages), e.g. `record[resource.recordTitle]`. It replaces
   * the id in the default breadcrumbs: "Customers / Ada Lovelace / Edit".
   */
  readonly recordTitle?: string;
  /** Replaces the default breadcrumbs entirely (the last entry is the current page). */
  readonly breadcrumbs?: readonly BreadcrumbEntry[];
}

/** The header of the visible page: its route (when it is a `FilaView`) and what it published. */
export interface FilaPageHeaderState {
  readonly route: FilaRoute | undefined;
  readonly header: FilaPageHeader;
}

interface Publication {
  readonly page: string;
  readonly header: FilaPageHeader;
}

export interface FilaPageHeaderStore {
  /** Registers a visible page (`route` is `undefined` for a page that is not a `FilaView`). */
  mountPage(page: string, route: FilaRoute | undefined): void;
  unmountPage(page: string): void;
  /** Sets what one publisher (`key`) of `page` publishes. Several publishers merge, in order. */
  publish(key: string, page: string, header: FilaPageHeader): void;
  withdraw(key: string): void;
  subscribe(listener: () => void): () => void;
  /** `null` while no page is registered (server render, first client render). */
  getSnapshot(): FilaPageHeaderState | null;
  /** Registers the header DOM slot for `<FilaPageHeaderActions>` portals. */
  setActionsSlot(element: HTMLElement | null): void;
  /** Clears the actions slot if `element` is still the registered slot. */
  clearActionsSlot(element: HTMLElement): void;
  subscribeSlot(listener: () => void): () => void;
  getActionsSlot(): HTMLElement | null;
}

function sameBreadcrumbs(
  a: readonly BreadcrumbEntry[] | undefined,
  b: readonly BreadcrumbEntry[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((entry, i) => Object.is(entry.label, b[i]?.label) && entry.href === b[i]?.href);
}

function sameHeader(a: FilaPageHeader, b: FilaPageHeader): boolean {
  return a.recordTitle === b.recordTitle && sameBreadcrumbs(a.breadcrumbs, b.breadcrumbs);
}

/** Merges publications in order; an `undefined` field never overrides a defined one. */
function mergeHeaders(headers: readonly FilaPageHeader[]): FilaPageHeader {
  const merged: { -readonly [K in keyof FilaPageHeader]: FilaPageHeader[K] } = {};
  for (const header of headers) {
    if (header.recordTitle !== undefined) merged.recordTitle = header.recordTitle;
    if (header.breadcrumbs !== undefined) merged.breadcrumbs = header.breadcrumbs;
  }
  return merged;
}

interface PageEntry {
  route: FilaRoute | undefined;
  count: number;
}

export function createPageHeaderStore(): FilaPageHeaderStore {
  // Insertion order = registration order; the last page is the visible one. Ref-counted so
  // multiple unscoped publishers on a custom route share one page entry and merge cleanly.
  const pages = new Map<string, PageEntry>();
  const publications = new Map<string, Publication>();
  const listeners = new Set<() => void>();
  const slotListeners = new Set<() => void>();
  let snapshot: FilaPageHeaderState | null = null;
  let actionsSlot: HTMLElement | null = null;

  function compute(): FilaPageHeaderState | null {
    const page = [...pages.keys()].at(-1);
    if (page === undefined) return null;
    const headers = [...publications.values()]
      .filter((publication) => publication.page === page)
      .map((publication) => publication.header);
    return { route: pages.get(page)?.route, header: mergeHeaders(headers) };
  }

  function update(): void {
    const next = compute();
    const unchanged =
      next === snapshot ||
      (next !== null &&
        snapshot !== null &&
        next.route === snapshot.route &&
        sameHeader(next.header, snapshot.header));
    if (unchanged) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function notifySlot(): void {
    for (const listener of slotListeners) listener();
  }

  return {
    mountPage(page, route) {
      const existing = pages.get(page);
      if (existing) {
        existing.count += 1;
        existing.route = route;
      } else {
        pages.set(page, { route, count: 1 });
      }
      update();
    },
    unmountPage(page) {
      const existing = pages.get(page);
      if (!existing) return;
      existing.count -= 1;
      if (existing.count <= 0) {
        pages.delete(page);
        update();
      }
    },
    publish(key, page, header) {
      const previous = publications.get(key);
      if (previous && previous.page === page && sameHeader(previous.header, header)) return;
      publications.set(key, { page, header });
      update();
    },
    withdraw(key) {
      if (publications.delete(key)) update();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    setActionsSlot(element) {
      if (actionsSlot === element) return;
      actionsSlot = element;
      notifySlot();
    },
    clearActionsSlot(element) {
      if (actionsSlot !== element) return;
      actionsSlot = null;
      notifySlot();
    },
    subscribeSlot(listener) {
      slotListeners.add(listener);
      return () => {
        slotListeners.delete(listener);
      };
    },
    getActionsSlot: () => actionsSlot,
  };
}
