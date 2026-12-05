'use client';

import { type ReactNode, useCallback, useContext, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { FilaPageHeaderStoreContext } from './page-header.ts';

const noSubscribe = () => () => {};
const noSlot = () => null;

export interface FilaPageHeaderActionsSlotProps {
  className?: string;
}

/**
 * DOM target in the shell's top bar where `<FilaPageHeaderActions>` portals the visible page's
 * actions. `PanelLayout` renders it before `shell.headerActions`; custom layouts can place it
 * anywhere in their header.
 */
export function FilaPageHeaderActionsSlot({
  className = 'contents',
}: FilaPageHeaderActionsSlotProps) {
  const store = useContext(FilaPageHeaderStoreContext);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!store || !node) return;
      store.setActionsSlot(node);
      return () => store.clearActionsSlot(node);
    },
    [store],
  );
  return <div ref={ref} className={className} data-slot="fila-page-header-actions" />;
}

export interface FilaPageHeaderActionsProps {
  children?: ReactNode;
}

/**
 * Renders page-specific actions in the shell's top bar via a React portal, keeping them inside the
 * page's React subtree. Actions retain `useFilaRoute()`, form context (`FormProvider`), and the
 * page's error/`<Suspense>` boundaries, and are automatically hidden by React `<Activity>` when the
 * page is inactive. A no-op on the server, outside `<FilaPanel>`, or when the layout renders no
 * `<FilaPageHeaderActionsSlot>`.
 */
export function FilaPageHeaderActions({ children }: FilaPageHeaderActionsProps) {
  const store = useContext(FilaPageHeaderStoreContext);
  const slot = useSyncExternalStore(
    store?.subscribeSlot ?? noSubscribe,
    store?.getActionsSlot ?? noSlot,
    noSlot,
  );
  if (!slot) return null;
  return createPortal(children, slot);
}
