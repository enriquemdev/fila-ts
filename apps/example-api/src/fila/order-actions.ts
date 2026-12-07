/**
 * Handlers of the custom actions of `orders` (WP2.2, docs/protocol.md §13.4). Server-only: the
 * shared resource declares the buttons, their forms and `visible`; the policy (`policies.ts`) says
 * who may run them. Every handler runs inside the action's transaction (`tx`), after the scope, the
 * policy, `visible` and the form were checked; the server reads the record again afterwards.
 *
 * `scope` is the resource's scope for the user (`undefined` without one): `record`/`records` were
 * read through it, and anything else a handler reads or writes on the resource must apply it.
 */
import type { orders } from '@fila-ts/example-resources';
import type { ActionHandlers } from '@fila-ts/nest';
import type { Prisma } from '../generated/prisma/client.js';
import type { DemoUser } from './demo-user.js';

/** `notes` plus one line (the column holds 1000 characters: older text is cut from the start). */
export function appendNote(notes: string | null, line: string): string {
  const text = notes ? `${notes}\n${line}` : line;
  return text.length > 1000 ? text.slice(text.length - 1000) : text;
}

export const orderActions: ActionHandlers<typeof orders, DemoUser, Prisma.OrderWhereInput> = {
  markDelivered: async ({ tx, record, data }) => {
    // `where: { id }` without the scope is safe here only because `record` was read through the
    // scope in this same RepeatableRead transaction (a concurrent change is a 409). A header action
    // has no such record: it must filter by `scope` itself (see `exportSummary`).
    await tx.order.update({
      where: { id: record.id },
      data: {
        status: 'delivered',
        ...(data.notes ? { notes: appendNote(record.notes, `Delivered: ${data.notes}`) } : {}),
      },
    });
    // No notification: the client shows the action's `successNotification`.
  },

  exportSummary: async ({ tx, scope }) => {
    // Only the orders the user can reach: a header action reads no record through the scope.
    const groups = await tx.order.groupBy({
      by: ['status'],
      where: scope ?? {},
      _count: { _all: true },
    });
    const total = groups.reduce((sum, group) => sum + group._count._all, 0);
    const parts = groups
      .sort((a, b) => a.status.localeCompare(b.status))
      .map((group) => `${group._count._all} ${group.status}`);
    return {
      notification: {
        status: 'info',
        title: `${total} ${total === 1 ? 'order' : 'orders'}`,
        ...(parts.length > 0 ? { body: parts.join(', ') } : {}),
      },
    };
  },

  cancel: async ({ tx, records, data }) => {
    for (const record of records) {
      await tx.order.update({
        where: { id: record.id },
        data: {
          status: 'cancelled',
          notes: appendNote(record.notes, `Cancelled: ${data.reason}`),
        },
      });
    }
    return {
      notification: {
        status: 'success',
        title: `Cancelled ${records.length} ${records.length === 1 ? 'order' : 'orders'}`,
      },
    };
  },
};
