/**
 * The shared `customers` resource must behave like the hand-made WP0.2 schema it replaces in WP1.7,
 * so the swap does not change what the API accepts or stores.
 */
import { customerInput, customers, orders, products } from '@fila-ts/example-resources';
import { describe, expect, it } from 'vitest';
import { customerSchema, customerUpdateSchema } from './customers/customer.schema.js';

const outcome = (result: { success: boolean; data?: unknown }) =>
  result.success ? result.data : 'invalid';

describe('@fila-ts/example-resources', () => {
  it('names the Prisma models of this app', () => {
    expect([customers.model, products.model, orders.model]).toEqual([
      'Customer',
      'Product',
      'Order',
    ]);
  });

  it.each([
    { name: ' Ada ', email: ' ADA@Example.org ', phone: ' ', extra: 1 },
    { name: 'Ada', email: 'a@b.co', phone: '+34 600 000 000' },
    { name: 'Ada', email: 'a@b.co' },
    { name: 'Ada', email: 'a@b.co', phone: null },
    { name: 'A', email: 'a@b.co' },
    { name: 'x'.repeat(101), email: 'a@b.co' },
    { name: 'Ada', email: 'not-an-email' },
    { name: 'Ada', email: 'a@b.co', phone: 'call me' },
    { email: 'a@b.co' },
    'not an object',
  ])('customers input matches the WP0.2 schema: %j', (input) => {
    expect(outcome(customers.input.safeParse(input))).toEqual(
      outcome(customerSchema.safeParse(input)),
    );
    expect(customers.input).toBe(customerInput);
  });

  it.each([{}, { name: 'Bob' }, { phone: '' }, { email: ' X@Y.ORG ' }, { name: 'B' }])(
    'customers update matches the WP0.2 PATCH schema: %j',
    (input) => {
      expect(outcome(customers.update.safeParse(input))).toEqual(
        outcome(customerUpdateSchema.safeParse(input)),
      );
    },
  );
});
