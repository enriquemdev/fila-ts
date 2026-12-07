/**
 * fila-ts wiring of the example API: the shared resources, their server halves (policies, WP2.1;
 * action handlers, WP2.2) and the generated Prisma metadata. Every resource gets its generated controller under
 * `/api/admin/<name>`, plus `GET /api/admin/_me`.
 */
import { customers, orders, products, users } from '@fila-ts/example-resources';
import { defineResourceServer, type FilaModuleForRootAsyncOptions } from '@fila-ts/nest';
import { Logger } from '@nestjs/common';
import { filaMetadata } from '../generated/fila/metadata.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type DemoUser, getDemoUser } from './demo-user.js';
import { orderExport } from './exports.js';
import { LocalFilaStorage } from './local-storage.js';
import { orderActions } from './order-actions.js';
import { adminOnly, exportableForAdmins, orderPolicy, readOnlyForViewers } from './policies.js';

export { DEMO_USER, type DemoUser } from './demo-user.js';

const exportLogger = new Logger('CsvExport');

// Registered once: `getUser`, every `scope`, policy and hook agree on the user, and hooks get a
// typed transaction client.
declare module '@fila-ts/nest' {
  interface FilaRegister {
    user: DemoUser;
    tx: Prisma.TransactionClient;
  }
}

/** In navigation order (as `exampleResources`). */
export const exampleServers = [
  // CSV export (WP2.10): the table's columns, with every default.
  defineResourceServer(customers, { policy: exportableForAdmins, export: true }),
  defineResourceServer(products, { policy: readOnlyForViewers }),
  defineResourceServer(orders, { policy: orderPolicy, actions: orderActions, export: orderExport }),
  defineResourceServer(users, { policy: adminOnly }),
] as const;

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: exampleServers,
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService, LocalFilaStorage],
  // No authentication in the demo: every request is the demo user, with a synthetic role picked
  // by a header or cookie (see demo-user.ts). A real app returns `null` without a session (401).
  useFactory: (prisma: PrismaService, storage: LocalFilaStorage) => ({
    prisma,
    storage,
    getUser: getDemoUser,
    // A real app writes these to its audit log (docs/protocol.md §20.8).
    export: {
      onExport: (event) => {
        exportLogger.log(
          `${event.outcome}: ${event.resource}, ${event.rows} rows, by ${event.user.id} (${event.user.role})`,
        );
      },
    },
    describeUser: (user) => ({
      id: user.id,
      name: user.role === 'viewer' ? 'Demo viewer' : 'Demo admin',
    }),
  }),
};
