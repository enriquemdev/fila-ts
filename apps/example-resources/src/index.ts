/**
 * Resources of the example apps, defined once and imported by both sides: `example-api` builds its
 * endpoints from them and `example-web` its tables and forms. Isomorphic: no
 * server code here (`defineResourceServer` goes in the API).
 */
import { customers } from './customers.ts';
import { orders } from './orders.ts';
import { products } from './products.ts';
import { users } from './users.ts';

export { customerInput, customers } from './customers.ts';
export { ORDER_STATUSES, type OrderStatus, orders } from './orders.ts';
export { products } from './products.ts';
export { PASSWORD_MAX, PASSWORD_MIN, USER_ROLES, users } from './users.ts';

/** Every example resource, in navigation order. */
export const exampleResources = [customers, products, orders, users] as const;
