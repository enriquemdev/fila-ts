'use client';

import type { AnyResource } from '@fila-ts/core';
import { createContext, useContext } from 'react';
import type { FilaRoute, FilaUrls } from '../routing/routes.ts';
import type { FilaResourceViewMap, ResolvedFilaViews } from './views.ts';

/** What `FilaPanel` shares with its pages and layout (`useFilaPanel`). */
export interface FilaPanelContextValue {
  /** Normalized: leading `/`, no trailing `/` (`''` for a panel at the root). */
  readonly basePath: string;
  readonly resources: readonly AnyResource[];
  readonly resourcesByName: ReadonlyMap<string, AnyResource>;
  readonly urls: FilaUrls;
  readonly views: ResolvedFilaViews;
  readonly resourceViews: FilaResourceViewMap;
  /** The panel's page cap (`FilaPanel maxPerPage`, docs/protocol.md §20.10). */
  readonly maxPerPage?: number;
}

export const FilaPanelContext = createContext<FilaPanelContextValue | null>(null);

/** The panel's configuration. Throws outside `<FilaPanel>`. */
export function useFilaPanel(): FilaPanelContextValue {
  const panel = useContext(FilaPanelContext);
  if (!panel) throw new Error('useFilaPanel() must be used inside <FilaPanel>');
  return panel;
}

/** A resource of the panel by name. Throws if the panel has no such resource. */
export function useFilaResource(name: string): AnyResource {
  const resource = useFilaPanel().resourcesByName.get(name);
  if (!resource) throw new Error(`The panel has no resource named "${name}"`);
  return resource;
}

/** URL builders of the panel (list, create, show, edit, home). */
export function useFilaUrls(): FilaUrls {
  return useFilaPanel().urls;
}

export const FilaRouteContext = createContext<FilaRoute | null>(null);

/**
 * The route of the page this component renders in, resolved from the catch-all's own params. Use
 * it instead of Refine's `useResourceParams()`, which reads the *current* URL and is wrong in the
 * hidden page instances Next keeps mounted. Throws outside a `FilaPage`.
 */
export function useFilaRoute(): FilaRoute {
  const route = useContext(FilaRouteContext);
  if (!route) throw new Error('useFilaRoute() must be used inside a <FilaPage>');
  return route;
}
