'use client';

import { buttonVariants } from '@fila-ts/react';
import { useList } from '@refinedev/core';
import { UsersIcon } from 'lucide-react';
import Link from 'next/link';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** Admin dashboard placeholder (widgets arrive in Fase 3). */
export function AdminHome() {
  const { result, query } = useList({ resource: 'customers', pagination: { pageSize: 1 } });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-semibold text-2xl tracking-tight">Dashboard</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Link href="/admin/customers" className="rounded-xl focus-visible:outline-2">
          <Card className="transition-colors hover:bg-muted/50">
            <CardHeader>
              <CardDescription className="flex items-center gap-2">
                <UsersIcon className="size-4" /> Customers
              </CardDescription>
              <CardTitle className="text-3xl tabular-nums" data-testid="customers-total">
                {query.isLoading ? '…' : (result.total ?? 0)}
              </CardTitle>
            </CardHeader>
          </Card>
        </Link>
      </div>
      <div>
        {/* Smoke check that @fila-ts/react styles (buttonVariants) follow the host tokens. */}
        <Link
          href="/admin/customers"
          className={buttonVariants({ variant: 'outline' })}
          data-testid="fila-button"
        >
          Manage customers
        </Link>
      </div>
    </div>
  );
}
