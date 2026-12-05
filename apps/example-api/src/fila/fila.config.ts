/**
 * fila-ts wiring of the example API (WP1.2): the shared resources, their server half and the
 * generated Prisma metadata.
 *
 * `customers` keeps its hand-made WP0.2 controller at `/api/admin/customers` (its e2e suite and the
 * `/admin` Playwright suite pin that behaviour) until WP1.7 swaps it. It is still registered, with
 * `controller: false`, because it is the `belongsTo` target of orders: its scope filters
 * `GET /api/admin/orders/options/customer` and the `customerId` that orders accept.
 */
import { customers, orders, products } from '@fila-ts/example-resources';
import { defineResourceServer, type FilaModuleForRootAsyncOptions } from '@fila-ts/nest';
import { filaMetadata } from '../generated/fila/metadata.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Demo user. A real app resolves it from the session and returns `null` when there is none (401). */
export interface DemoUser {
  readonly id: string;
}

export const DEMO_USER: DemoUser = Object.freeze({ id: 'demo' });

// Registered once: `getUser`, every `scope` and every hook agree on the user, and hooks get a typed
// transaction client.
declare module '@fila-ts/nest' {
  interface FilaRegister {
    user: DemoUser;
    tx: Prisma.TransactionClient;
  }
}

export const filaResources = [
  defineResourceServer(customers, { controller: false }),
  products,
  orders,
] as const;

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: filaResources,
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService],
  // The panel is open on purpose in the demo: there is no authentication yet.
  useFactory: (prisma: PrismaService) => ({ prisma, getUser: (): DemoUser => DEMO_USER }),
};
