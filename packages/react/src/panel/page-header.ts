'use client';

import { createContext, useContext, useId, useLayoutEffect, useSyncExternalStore } from 'react';
import type {
  FilaPageHeader,
  FilaPageHeaderState,
  FilaPageHeaderStore,
} from './page-header-store.ts';

/** The panel's page-header store (`FilaPanel` creates one). */
export const FilaPageHeaderStoreContext = createContext<FilaPageHeaderStore | null>(null);

/** The page (a `FilaView`) a component renders in: publications are attached to it. */
export const FilaPageScopeContext = createContext<string | null>(null);

/** Shared page key for `useFilaPageHeader` calls outside any `<FilaPageScope>`. */
const UNSCOPED_PAGE = '$unscoped';

/**
 * Sets the shell header of the page this component renders in: the record title (used by the
 * default breadcrumbs) and custom breadcrumbs.
 *
 * ```tsx
 * function OrderEdit({ resource, id }: FilaRecordViewProps) {
 *   const { result } = useOne({ resource: resource.name, id });
 *   useFilaPageHeader({ recordTitle: recordTitleOf(resource, result) }); // "Orders / #A-1093 / Edit"
 *   …
 * }
 * ```
 *
 * Call it on every render with the current values (it publishes after each commit, and nothing
 * changes when the values are equal; breadcrumbs are compared by label and href). A page hidden by
 * Next (Activity) withdraws its header and publishes again when shown, so it never overwrites the
 * visible page. Several components of one page may call it: their fields merge, the last one wins
 * per field. Outside a `<FilaPage>` (a custom page under the panel layout), unscoped calls share a
 * fallback page so they merge too; wrap a custom page in `<FilaPageScope>` for explicit isolation.
 * A no-op outside `FilaPanel`.
 */
export function useFilaPageHeader(header: FilaPageHeader): void {
  const store = useContext(FilaPageHeaderStoreContext);
  const scope = useContext(FilaPageScopeContext);
  const key = useId();
  const page = scope ?? UNSCOPED_PAGE;

  useLayoutEffect(() => {
    if (!store) return;
    if (scope === null) store.mountPage(UNSCOPED_PAGE, undefined);
    return () => {
      store.withdraw(key);
      if (scope === null) store.unmountPage(UNSCOPED_PAGE);
    };
  }, [store, scope, key]);

  // After every commit (the store ignores unchanged values). Declared after the effect above, so
  // when a hidden page is shown again it registers first and then publishes.
  useLayoutEffect(() => {
    store?.publish(key, page, header);
  });
}

const noSubscribe = () => () => {};
const noSnapshot = () => null;

/** The header of the visible page, or `null` before any page registered (server, first render). */
export function useFilaPageHeaderState(): FilaPageHeaderState | null {
  const store = useContext(FilaPageHeaderStoreContext);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
}
