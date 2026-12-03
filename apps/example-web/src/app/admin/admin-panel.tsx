'use client';

import { Refine } from '@refinedev/core';
import routerProvider from '@refinedev/nextjs-router/app';
import { type ReactNode, Suspense } from 'react';
import { stubDataProvider } from '@/lib/stub-data-provider';

// Placeholder until `FilaPanel` (WP1.3) owns this. Resources are declared with full paths so the
// single catch-all route `app/admin/[[...slug]]` serves every resource page.
const resources = [
  {
    name: 'customers',
    list: '/admin/customers',
    create: '/admin/customers/create',
    edit: '/admin/customers/:id/edit',
    show: '/admin/customers/:id',
  },
];

export function AdminPanel({ children }: { children: ReactNode }) {
  return (
    // Required with cacheComponents: Refine's router reads usePathname()/useSearchParams().
    <Suspense fallback={null}>
      <Refine
        dataProvider={stubDataProvider}
        routerProvider={routerProvider}
        resources={resources}
        options={{ syncWithLocation: true, disableTelemetry: true }}
      >
        {children}
      </Refine>
    </Suspense>
  );
}
