/**
 * Handlers of the custom actions of `orders` (WP2.2, docs/protocol.md §13.4). Server-only: the
 * shared resource declares the buttons, their forms and `visible`; the policy (`policies.ts`) says
 * who may run them. Every handler runs inside the action's transaction (`tx`), after the scope, the
 * policy, `visible` and the form were checked; the server reads the record again afterwards.
 */
import type { orders } from '@fila-ts/example-resources';
import type { ActionHandlers } from '@fila-ts/nest';
import type { DemoUser } from './demo-user.js';

/** `notes` plus one line (the column holds 1000 characters: older text is cut from the start). */
export function appendNote(notes: string | null, line: string): string {
  const text = notes ? `${notes}\n${line}` : line;
  return text.length > 1000 ? text.slice(text.length - 1000) : text;
}

export const orderActions: ActionHandlers<typeof orders, DemoUser> = {
  markDelivered: async ({ tx, record, data }) => {
    await tx.order.update({
      where: { id: record.id },
      data: {
        status: 'delivered',
        ...(data.notes ? { notes: appendNote(record.notes, `Delivered: ${data.notes}`) } : {}),
      },
    });
    // No notification: the client shows the action's `successNotification`.
  },

  exportSummary: async ({ tx }) => {
    const groups = await tx.order.groupBy({ by: ['status'], _count: { _all: true } });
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
