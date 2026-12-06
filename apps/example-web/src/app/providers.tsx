'use client';

import { FilaToaster } from '@fila-ts/react';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
      {/* The single Toaster: the panel's notifications (sonner) render here. */}
      <FilaToaster richColors closeButton />
    </ThemeProvider>
  );
}
