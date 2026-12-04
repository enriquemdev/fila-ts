'use client';

import type { ReactNode } from 'react';
import { FilaSidebarStateContext } from './sidebar-state-context.ts';

/** Client side of `FilaSidebarState`: hands the server-read sidebar state to `FilaPanel`. */
export function FilaSidebarStateProvider({
  open,
  children,
}: {
  open: boolean | undefined;
  children?: ReactNode;
}) {
  return (
    <FilaSidebarStateContext.Provider value={open}>{children}</FilaSidebarStateContext.Provider>
  );
}
