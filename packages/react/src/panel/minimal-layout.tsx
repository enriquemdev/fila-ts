'use client';

import { useParsed } from '@refinedev/core';
import type { ReactNode } from 'react';
import { useFilaPanel } from './context.ts';
import { PanelLink } from './panel-link.tsx';

/** Props of a panel layout (`FilaPanel`'s `layout`). */
export interface FilaLayoutProps {
  children: ReactNode;
}

/**
 * Bare layout: a navigation list of the resources and the page. `FilaPanel`'s default is
 * `PanelLayout` (sidebar, top bar, breadcrumbs, user menu); pass `layout={MinimalLayout}` for this.
 */
export function MinimalLayout({ children }: FilaLayoutProps) {
  const { resources, urls } = useFilaPanel();
  const pathname = useParsed().pathname ?? '';
  const visible = resources
    .filter((resource) => !resource.navigation.hidden)
    .toSorted((a, b) => (a.navigation.sort ?? 0) - (b.navigation.sort ?? 0));

  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      <nav
        aria-label="Panel"
        className="border-fila-border border-b p-4 md:w-56 md:border-r md:border-b-0"
      >
        <PanelLink href={urls.home()} className="mb-3 block font-semibold">
          Admin
        </PanelLink>
        <ul className="flex flex-wrap gap-1 md:flex-col">
          {visible.map((resource) => {
            const href = urls.list(resource);
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <li key={resource.name}>
                <PanelLink
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className="block rounded-fila-md px-2 py-1 text-sm hover:bg-fila-muted aria-[current=page]:bg-fila-muted aria-[current=page]:font-medium"
                >
                  {resource.pluralLabel}
                </PanelLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <main className="flex-1 p-4 md:p-6">{children}</main>
    </div>
  );
}
