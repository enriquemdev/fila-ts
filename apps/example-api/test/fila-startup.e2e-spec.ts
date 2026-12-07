/**
 * Startup validation that protects the write path (docs/protocol.md §3, §11.2; Gate F1 I1 and I3):
 * a resource that would let a foreign key skip the target's scope, or whose nullability differs from
 * the database, does not start — it is not a 201/500 at runtime.
 */
import { defineResource, ResourceDefinitionError } from '@fila-ts/core';
import { customers, orders } from '@fila-ts/example-resources';
import { defineResourceServer, FilaModule } from '@fila-ts/nest';
import { describe, expect, it } from 'vitest';
import { orderActions } from '../src/fila/order-actions.js';
import { filaMetadata } from '../src/generated/fila/metadata.js';

const prisma = { $transaction: () => Promise.reject(new Error('unused')) };

type Resources = Parameters<typeof FilaModule.forRoot>[0]['resources'];

/** Module definition with `customers` (the `belongsTo` target) plus the resource under test. */
function startup(resource: Resources[number]) {
  return () =>
    FilaModule.forRoot({
      prisma,
      getUser: () => ({ id: 'alice', role: 'admin' as const }),
      resources: [customers, resource],
      metadata: filaMetadata,
    });
}

describe('FilaModule startup', () => {
  it('I1: a foreign key in `input` without a declared belongsTo does not start', () => {
    // `orders` without `relations`: `customerId` would be written with no scope check on customers.
    const rawOrders = defineResource('raw-orders', {
      model: 'Order',
      schema: orders.schema,
      input: orders.input,
      table: { columns: [{ type: 'text', field: 'reference' }] },
    });
    expect(startup(rawOrders)).toThrow(ResourceDefinitionError);
    expect(startup(rawOrders)).toThrow(
      /input: "customerId" is the foreign key of relation "customer" in the database; declare it with `belongsTo`/,
    );
  });

  it('I1: the same resource with its belongsTo starts', () => {
    expect(startup(defineResourceServer(orders, { actions: orderActions }))).not.toThrow();
  });

  it('WP2.2: a resource whose custom actions have no handler does not start', () => {
    expect(startup(orders)).toThrow(/actions\.markDelivered: missing handler/);
    const { cancel: _cancel, ...partial } = orderActions;
    expect(
      startup(
        defineResourceServer(orders, {
          actions: { ...partial, purge: () => {} } as never,
        }),
      ),
    ).toThrow(
      /actions\.cancel: missing handler[\s\S]*actions\.purge: the resource has no custom action/,
    );
  });

  it('I3: a schema whose nullability differs from the column does not start', () => {
    const optionalNotes = defineResource('orders', {
      ...orders,
      schema: orders.schema.extend({ notes: orders.schema.shape.notes.unwrap() }),
    } as never);
    expect(startup(optionalNotes)).toThrow(
      /schema: "notes" is optional in the database but not nullable in the schema/,
    );
  });
});
