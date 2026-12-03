'use client';

import { Button } from '@fila-ts/react';
import { useList, useResourceParams } from '@refinedev/core';
import { Button as HostButton } from '@/components/ui/button';

export function AdminHome() {
  const { resource, action } = useResourceParams();
  const { result } = useList({ resource: 'customers' });

  return (
    <main className="mx-auto flex max-w-xl flex-1 flex-col gap-6 p-8">
      <header className="flex flex-col gap-1">
        <h1 className="font-semibold text-2xl">fila-ts admin</h1>
        <p className="text-muted-foreground text-sm" data-testid="refine-state">
          resource: {resource?.name ?? '—'} · action: {action ?? '—'} · stub records:{' '}
          {result.total ?? 0}
        </p>
      </header>
      <section className="flex flex-wrap items-center gap-3">
        <Button data-testid="fila-button">@fila-ts/react Button</Button>
        <Button variant="outline">Outline</Button>
        <HostButton data-testid="host-button">Host shadcn Button</HostButton>
      </section>
    </main>
  );
}
