'use client';

import { useDelete, useNavigation, useShow } from '@refinedev/core';
import { PencilIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/admin/confirm-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { CUSTOMERS, type Customer, formatDateTime } from './types';

export function CustomerShow({ id }: { id: string | number }) {
  const { query, result: customer } = useShow<Customer>({ resource: CUSTOMERS, id });
  const { list } = useNavigation();
  const { mutate: deleteOne } = useDelete();
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (query.isError) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col items-start gap-3">
        <h1 className="font-semibold text-2xl tracking-tight">Customer not found</h1>
        <p className="text-muted-foreground">{query.error?.message}</p>
        <Link href="/admin/customers" className={buttonVariants({ variant: 'outline' })}>
          Back to customers
        </Link>
      </div>
    );
  }

  const fields: [string, React.ReactNode][] = customer
    ? [
        ['Name', customer.name],
        ['Email', customer.email],
        ['Phone', customer.phone ?? '—'],
        ['Created', formatDateTime(customer.createdAt)],
        ['Updated', formatDateTime(customer.updatedAt)],
      ]
    : [];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-2xl tracking-tight">Customer</h1>
        <div className="flex gap-2">
          <Link
            href={`/admin/customers/${id}/edit`}
            className={buttonVariants({ variant: 'outline' })}
          >
            <PencilIcon />
            Edit
          </Link>
          <Button variant="destructive" disabled={!customer} onClick={() => setConfirmOpen(true)}>
            <Trash2Icon />
            Delete
          </Button>
        </div>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{customer ? customer.name : <Skeleton className="h-5 w-40" />}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-[8rem_1fr]">
            {query.isLoading
              ? Array.from({ length: 5 }, (_, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
                  <Skeleton key={index} className="h-5 sm:col-span-2" />
                ))
              : fields.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground text-sm">{label}</dt>
                    <dd className="text-sm">{value}</dd>
                  </div>
                ))}
          </dl>
        </CardContent>
      </Card>
      {customer && (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={`Delete ${customer.name}?`}
          description="This cannot be undone."
          onConfirm={() =>
            deleteOne(
              {
                resource: CUSTOMERS,
                id: customer.id,
                successNotification: () => ({
                  type: 'success',
                  message: `Deleted ${customer.name}`,
                }),
                errorNotification: (error) => ({
                  type: 'error',
                  message: `Could not delete ${customer.name}`,
                  description: error?.message,
                }),
              },
              { onSuccess: () => list(CUSTOMERS) },
            )
          }
        />
      )}
    </div>
  );
}
