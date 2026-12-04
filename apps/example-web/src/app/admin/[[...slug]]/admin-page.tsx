'use client';

import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { CustomerForm } from '@/resources/customers/customer-form';
import { CustomerList } from '@/resources/customers/customer-list';
import { CustomerShow } from '@/resources/customers/customer-show';
import { AdminHome } from './admin-home';

type View =
  | { page: 'home' }
  | { page: 'list' | 'create'; resource: string }
  | { page: 'show' | 'edit'; resource: string; id: string }
  | { page: 'not-found' };

/** `/admin/<resource>[/create | /:id | /:id/edit]` (the same paths the Refine resources declare). */
export function resolveView(slug: string[]): View {
  const [resource, second, third, ...rest] = slug;
  if (resource === undefined) return { page: 'home' };
  if (rest.length > 0) return { page: 'not-found' };
  if (second === undefined) return { page: 'list', resource };
  if (second === 'create' && third === undefined) return { page: 'create', resource };
  if (third === undefined) return { page: 'show', resource, id: second };
  if (third === 'edit') return { page: 'edit', resource, id: second };
  return { page: 'not-found' };
}

/** Renders the view for this route instance. Hand-written for WP0.2; `FilaPage` (WP1.3) generalises it. */
export function AdminPage({ slug }: { slug: string[] }) {
  const view = resolveView(slug);

  if (view.page === 'home') return <AdminHome />;
  if (view.page !== 'not-found' && view.resource === 'customers') {
    switch (view.page) {
      case 'list':
        return <CustomerList />;
      case 'create':
        return <CustomerForm action="create" />;
      case 'edit':
        return <CustomerForm action="edit" id={view.id} />;
      case 'show':
        return <CustomerShow id={view.id} />;
    }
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
