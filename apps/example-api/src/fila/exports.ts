/**
 * CSV export of orders (WP2.10, docs/protocol.md §20.3): a relation column that the table does not
 * show (`customer.email`), the status as its label, the total with the currency's decimals (the
 * table's `money` column), and the creation date. Customers export the table's columns (`true`).
 */

import type { orders } from '@fila-ts/example-resources';
import type { ResourceExportOptions } from '@fila-ts/nest';
import type { DemoUser } from './demo-user.js';

export const orderExport: ResourceExportOptions<typeof orders, DemoUser> = {
  columns: [
    { field: 'reference' },
    { field: 'customer.name', label: 'Customer' },
    { field: 'customer.email', label: 'Customer email' },
    { field: 'status', values: 'label' },
    { field: 'total' },
    { field: 'createdAt', label: 'Created' },
  ],
  filename: 'orders',
};
