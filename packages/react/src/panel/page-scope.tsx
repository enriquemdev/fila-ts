'use client';

import { type ReactNode, useContext, useId, useLayoutEffect } from 'react';
import type { FilaRoute } from '../routing/routes.ts';
import { FilaPageHeaderStoreContext, FilaPageScopeContext } from './page-header.ts';

export interface FilaPageScopeProps {
  /** The page's own route (from its params), which gives the default breadcrumbs. */
  route: FilaRoute;
  children?: ReactNode;
}

/**
 * Registers one page with the panel's page-header store while it is visible, and attaches what its
 * view publishes with `useFilaPageHeader` to it. `FilaView` renders it; a hidden page (Activity)
 * has its layout effects torn down, so it is unregistered until shown again.
 */
export function FilaPageScope({ route, children }: FilaPageScopeProps) {
  const store = useContext(FilaPageHeaderStoreContext);
  const id = useId();

  useLayoutEffect(() => {
    if (!store) return;
    store.mountPage(id, route);
    return () => store.unmountPage(id);
  }, [store, id, route]);

  return <FilaPageScopeContext.Provider value={id}>{children}</FilaPageScopeContext.Provider>;
}
