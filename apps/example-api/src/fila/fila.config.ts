/**
 * fila-ts wiring of the example API: the shared resources and the generated Prisma metadata. Every
 * resource gets its generated controller under `/api/admin/<name>`; none needs a server half
 * (`defineResourceServer`) yet.
 */
import { exampleResources } from '@fila-ts/example-resources';
import type { FilaModuleForRootAsyncOptions } from '@fila-ts/nest';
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

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: exampleResources,
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService],
  // The panel is open on purpose in the demo: there is no authentication yet.
  useFactory: (prisma: PrismaService) => ({ prisma, getUser: (): DemoUser => DEMO_USER }),
};
