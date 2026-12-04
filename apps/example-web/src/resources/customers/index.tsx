import type { ResourceProps } from '@refinedev/core';
import { UsersIcon } from 'lucide-react';

/**
 * Refine resource with full paths, so the single catch-all `app/admin/[[...slug]]` serves every
 * page (spike S3 §1). The page component picks the view from the catch-all route params, not from
 * `useResourceParams()` or Refine's pathname (see docs/WORKPLAN.md §5, "Desviación WP0.2").
 */
export const customersResource: ResourceProps = {
  name: 'customers',
  list: '/admin/customers',
  create: '/admin/customers/create',
  edit: '/admin/customers/:id/edit',
  show: '/admin/customers/:id',
  meta: { label: 'Customers', icon: <UsersIcon /> },
};
