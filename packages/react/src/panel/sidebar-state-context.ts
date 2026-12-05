'use client';

import { createContext, useContext } from 'react';

/**
 * The desktop sidebar state read from the `fila_sidebar_state` cookie on the server
 * (`FilaSidebarState`). `undefined`: no cookie (or no server read), the sidebar starts open.
 */
export const FilaSidebarStateContext = createContext<boolean | undefined>(undefined);

export function useFilaSidebarCookieState(): boolean | undefined {
  return useContext(FilaSidebarStateContext);
}
