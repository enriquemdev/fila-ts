'use client';

import { useResourceParams } from '@refinedev/core';
import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { CustomerForm } from '@/resources/customers/customer-form';
import { CustomerList } from '@/resources/customers/customer-list';
import { CustomerShow } from '@/resources/customers/customer-show';
import { AdminHome } from './admin-home';

/**
 * Picks the view for the current URL. Refine matches the pathname against the resources' full
 * paths (no Next params needed). Hand-written for WP0.2; `FilaPage` (WP1.3) generalises it.
 */
export function AdminPage() {
  const { resource, action, id } = useResourceParams();

  if (!resource) return <AdminHome />;
  if (resource.name === 'customers') {
    if (action === 'list') return <CustomerList />;
    if (action === 'create') return <CustomerForm key="create" action="create" />;
    if (action === 'edit' && id !== undefined)
      return <CustomerForm key={`edit-${id}`} action="edit" id={id} />;
    if (action === 'show' && id !== undefined) return <CustomerShow key={id} id={id} />;
  }
  return <NotFound />;
}

function NotFound() {
  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="font-semibold text-2xl tracking-tight">Page not found</h1>
      <Link href="/admin" className={buttonVariants({ variant: 'outline' })}>
        Back to the dashboard
      </Link>
    </div>
  );
}
