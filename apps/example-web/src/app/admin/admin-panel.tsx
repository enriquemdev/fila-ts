'use client';

import { Refine } from '@refinedev/core';
import routerProvider from '@refinedev/nextjs-router/app';
import { type ReactNode, Suspense } from 'react';
import { AdminShell } from '@/components/admin/admin-shell';
import { createDataProvider, DEFAULT_API_URL } from '@/lib/data-provider';
import { notificationProvider } from '@/lib/notification-provider';
import { customersResource } from '@/resources/customers';

// Placeholder until `FilaPanel` (WP1.3) owns this.
const dataProvider = createDataProvider(process.env.NEXT_PUBLIC_API_URL ?? DEFAULT_API_URL);
const resources = [customersResource];

export function AdminPanel({ children }: { children: ReactNode }) {
  return (
    // Required with cacheComponents: Refine's router reads usePathname()/useSearchParams().
    <Suspense fallback={null}>
      <Refine
        dataProvider={dataProvider}
        routerProvider={routerProvider}
        notificationProvider={notificationProvider}
        resources={resources}
        options={{
          syncWithLocation: true,
          warnWhenUnsavedChanges: true,
          mutationMode: 'pessimistic',
          disableTelemetry: true,
        }}
      >
        <AdminShell>{children}</AdminShell>
      </Refine>
    </Suspense>
  );
}
