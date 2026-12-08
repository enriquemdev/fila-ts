'use client';

import { createContext, type RefObject, useContext } from 'react';

/**
 * fila-ts (WP2.11): where the primitives portal their popups (dialogs, sheets, menus, popovers,
 * selects, tooltips, comboboxes). `FilaScope` provides a container inside the panel root, so the
 * popups inherit the panel's `--fila-*` tokens, density and the host-CSS guard. Without a provider
 * Base UI portals into `<body>`.
 */
export const FilaPortalContainerContext = createContext<RefObject<HTMLElement | null> | undefined>(
  undefined,
);

/** The portal container of the nearest `FilaScope` (`undefined`: `<body>`). */
export function usePortalContainer(): RefObject<HTMLElement | null> | undefined {
  return useContext(FilaPortalContainerContext);
}
