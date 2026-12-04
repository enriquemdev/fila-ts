'use client';

import * as React from 'react';
import { type AdminShellLabels, defaultShellLabels, type ShellLinkComponent } from './types.ts';

export interface ShellContextValue {
  link: ShellLinkComponent;
  labels: AdminShellLabels;
}

/** Shared by the shell pieces so `linkComponent`/`labels` are passed once, to `<AdminShell>`. */
export const ShellContext = React.createContext<ShellContextValue>({
  link: 'a',
  labels: defaultShellLabels,
});

export function useShellContext(): ShellContextValue {
  return React.useContext(ShellContext);
}
