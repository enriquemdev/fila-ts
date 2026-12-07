/** WP2.0: Fase 2 server contracts (types) and the guard until they are implemented. */
import { defineResource } from '@fila-ts/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type {
  ActionHandlerContext,
  ActionHandlers,
  AnyResourceServer,
  PrismaDelegateLike,
  ResourceServer,
  ResourceServerOptions,
} from './contracts.ts';
import { defineResourceServer } from './module/define-resource-server.ts';

const invoices = defineResource('invoices', {
  model: 'Invoice',
  schema: z.object({ id: z.number().int(), status: z.enum(['draft', 'paid']) }),
  input: z.object({ status: z.enum(['draft', 'paid']) }),
  table: { columns: [] },
  actions: ({ action }) => ({
    markPaid: action({
      kind: 'row',
      form: z.object({ paidAt: z.iso.date() }),
      fields: [{ type: 'date', name: 'paidAt' }],
    }),
    exportAll: action({ kind: 'header' }),
    archive: action({ kind: 'bulk' }),
  }),
});

interface User {
  readonly id: number;
  readonly admin: boolean;
}

describe('Fase 2 server contracts', () => {
  it('types each action handler by kind', () => {
    type Handlers = ActionHandlers<typeof invoices, User>;
    expectTypeOf<keyof Handlers>().toEqualTypeOf<'markPaid' | 'exportAll' | 'archive'>();
    type Row = ActionHandlerContext<typeof invoices, typeof invoices.actions.markPaid, User>;
    expectTypeOf<Row['record']['status']>().toEqualTypeOf<'draft' | 'paid'>();
    expectTypeOf<Row['data']>().toEqualTypeOf<{ paidAt: string }>();
    type Bulk = ActionHandlerContext<typeof invoices, typeof invoices.actions.archive, User>;
    expectTypeOf<Bulk['records']>().toEqualTypeOf<
      readonly { id: number; status: 'draft' | 'paid' }[]
    >();
    expectTypeOf<Bulk['data']>().toEqualTypeOf<undefined>();
    type Header = ActionHandlerContext<typeof invoices, typeof invoices.actions.exportAll, User>;
    expectTypeOf<Header>().not.toHaveProperty('record');
    // Every kind gets the scope (typed by `TWhere`) and `afterCommit` (WP2.2 review S1, M5).
    type Scoped = ActionHandlerContext<
      typeof invoices,
      typeof invoices.actions.exportAll,
      User,
      { readonly status?: string }
    >;
    expectTypeOf<Scoped['scope']>().toEqualTypeOf<{ readonly status?: string } | undefined>();
    expectTypeOf<Row['afterCommit']>().parameter(0).toBeFunction();

    const options: ResourceServerOptions<typeof invoices, User, object> = {
      policy: {
        update: (user, invoice) => user.admin || invoice.status === 'draft',
        actions: {
          markPaid: (user, invoice) => user.admin && invoice.status === 'draft',
          exportAll: (user) => user.admin,
          archive: {
            any: (user) => user.admin,
            record: (_user, invoice) => invoice.status === 'paid',
          },
        },
      },
      actions: {
        markPaid: ({ record, data }) => ({
          notification: { status: 'success', title: `Paid ${record.id} on ${data.paidAt}` },
        }),
        exportAll: () => undefined,
        archive: ({ records }) => ({
          notification: { status: 'info', title: `${records.length} archived` },
        }),
      },
      listRecordAbilities: false,
    };
    expect(options.actions).toBeDefined();
    expectTypeOf<PrismaDelegateLike['updateMany']>().toBeFunction();
  });

  it('keeps a typed server assignable to AnyResourceServer', () => {
    expectTypeOf<ResourceServer<typeof invoices, User, object>>().toExtend<AnyResourceServer>();
  });

  it('keeps the policy (WP2.1), the action handlers (WP2.2) and listRecordAbilities', () => {
    const policy = { viewAny: () => true };
    expect(defineResourceServer<typeof invoices, User>(invoices, { policy }).policy).toBe(policy);
    const markPaid = () => undefined;
    const withActions = defineResourceServer<typeof invoices, User>(invoices, {
      actions: { markPaid, exportAll: () => undefined, archive: () => undefined },
    });
    expect(withActions.actions?.markPaid).toBe(markPaid);
    expect(Object.isFrozen(withActions.actions)).toBe(true);
    const server = defineResourceServer(invoices, {
      controller: false,
      listRecordAbilities: false,
    });
    expect(server.controller).toBe(false);
    expect(server.listRecordAbilities).toBe(false);
  });
});
