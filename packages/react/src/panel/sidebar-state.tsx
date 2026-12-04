/**
 * Server side of the sidebar state (WP1.4 review I1). No `'use client'`: `FilaSidebarState` is a
 * Server Component. The package never imports `next/headers`; the host passes Next's `cookies`.
 */
import { type ReactNode, Suspense } from 'react';
import { FilaSidebarStateProvider } from './sidebar-state-provider.tsx';

/**
 * Name of the cookie the sidebar writes on every toggle (`'true'`/`'false'`). Same value as the
 * sidebar primitive's `SIDEBAR_COOKIE_NAME`, repeated here because that module is a client module
 * (a Server Component importing it would get a client reference, not the string).
 */
export const FILA_SIDEBAR_COOKIE = 'fila_sidebar_state';

/** What `FilaSidebarState` needs from a cookie store (Next's `cookies()` result fits). */
export interface FilaCookieReader {
  get(name: string): { readonly value: string } | undefined;
}

/** `true`/`false` from the cookie; `undefined` when it is missing or malformed. */
export function readSidebarState(cookies: FilaCookieReader): boolean | undefined {
  const value = cookies.get(FILA_SIDEBAR_COOKIE)?.value;
  return value === 'true' ? true : value === 'false' ? false : undefined;
}

export interface FilaSidebarStateProps {
  /** Next's `cookies` (`import { cookies } from 'next/headers'`). */
  cookies: () => Promise<FilaCookieReader>;
  /** The panel (`<FilaPanel>`, usually through the host's client wrapper). */
  children?: ReactNode;
  /** Shown in the prerendered shell while the cookie is read. Default `null`. */
  fallback?: ReactNode;
}

/**
 * Reads the sidebar cookie on the server and passes it to every `FilaPanel` below as its
 * `defaultSidebarOpen`, so a collapsed sidebar is collapsed in the server HTML (no flash).
 * Wrap the panel in the route's layout:
 *
 * ```tsx
 * // app/admin/layout.tsx
 * import { cookies } from 'next/headers';
 * export default function Layout({ children }: LayoutProps<'/admin'>) {
 *   return <FilaSidebarState cookies={cookies}><AdminPanel>{children}</AdminPanel></FilaSidebarState>;
 * }
 * ```
 *
 * Reading cookies makes the panel dynamic, so with `cacheComponents` it must happen inside
 * `<Suspense>`: this component brings its own boundary. That costs nothing, because the panel
 * already renders under `FilaPanel`'s boundary (Refine's router reads the URL).
 */
export function FilaSidebarState({ cookies, children, fallback = null }: FilaSidebarStateProps) {
  return (
    <Suspense fallback={fallback}>
      <SidebarStateFromCookies cookies={cookies}>{children}</SidebarStateFromCookies>
    </Suspense>
  );
}

async function SidebarStateFromCookies({
  cookies,
  children,
}: Pick<FilaSidebarStateProps, 'cookies' | 'children'>) {
  const open = readSidebarState(await cookies());
  return <FilaSidebarStateProvider open={open}>{children}</FilaSidebarStateProvider>;
}
