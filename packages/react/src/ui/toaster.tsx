'use client';

// fila-ts: lucide icons in place of the registry's IconPlaceholder (what `shadcn add` emits for
// iconLibrary lucide).
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import type * as React from 'react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

export type FilaToasterProps = ToasterProps;

/**
 * The app's single toast outlet (sonner, styled with the shadcn tokens and following next-themes).
 * Mount it **once**, in the host's root layout inside `<ThemeProvider>`. `toast()` from `sonner`
 * (a peer dependency, so host and package share one instance) renders here.
 */
// fila-ts: `FilaToaster` (upstream `Toaster`), so it doesn't clash with a host's shadcn <Toaster>.
export function FilaToaster(props: FilaToasterProps) {
  const { theme = 'system' } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          '--normal-bg': 'var(--fila-popover)',
          '--normal-text': 'var(--fila-popover-foreground)',
          '--normal-border': 'var(--fila-border)',
          '--border-radius': 'var(--fila-radius)',
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: 'cn-toast' } }}
      {...props}
    />
  );
}
