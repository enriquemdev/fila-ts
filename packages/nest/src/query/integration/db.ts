/**
 * Connection to the integration fixture (see global-setup.ts). The generated client is loaded with
 * a computed path, so type checking never depends on `prisma generate` having run.
 */
import type { ModelMetadata } from '@fila-ts/core';
import { PrismaPg } from '@prisma/adapter-pg';
import { DB_SCHEMA } from './global-setup.ts';

type Row = Record<string, unknown>;

/** The delegate methods the tests use (structural; args are built by the code under test). */
export interface Delegate {
  findMany(args?: unknown): Promise<Row[]>;
  findUniqueOrThrow(args: unknown): Promise<Row>;
  count(args?: unknown): Promise<number>;
  create(args: unknown): Promise<Row>;
  update(args: unknown): Promise<Row>;
  delete(args: unknown): Promise<Row>;
  createMany(args: unknown): Promise<{ count: number }>;
}

export interface FixtureClient {
  readonly user: Delegate;
  readonly customer: Delegate;
  readonly product: Delegate;
  readonly order: Delegate;
  readonly orderItem: Delegate;
  readonly team: Delegate;
  readonly person: Delegate;
  readonly ticket: Delegate;
  readonly workshop: Delegate;
  readonly gadget: Delegate;
  readonly country: Delegate;
  $transaction(queries: readonly PromiseLike<unknown>[]): Promise<unknown[]>;
  $on(event: 'query', listener: (event: { query: string; params: string }) => void): void;
  $disconnect(): Promise<void>;
}

interface ClientModule {
  PrismaClient: new (options: unknown) => FixtureClient;
}

const generated = new URL('.generated/', import.meta.url);

export async function connect(): Promise<{ prisma: FixtureClient; queries: string[] }> {
  const url = process.env.FILA_IT_DATABASE_URL;
  if (!url) throw new Error('FILA_IT_DATABASE_URL is not set');
  const { PrismaClient } = (await import(
    new URL('client/client.ts', generated).href
  )) as ClientModule;
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }, { schema: DB_SCHEMA }),
    log: [{ emit: 'event', level: 'query' }],
  });
  const queries: string[] = [];
  prisma.$on('query', (event) => queries.push(`${event.query} -- ${event.params}`));
  return { prisma, queries };
}

/** The metadata fila-prisma-generator wrote for the fixture schema. */
export async function generatedMetadata(): Promise<ModelMetadata> {
  const module = (await import(new URL('fila/metadata.ts', generated).href)) as {
    filaMetadata: ModelMetadata;
  };
  return module.filaMetadata;
}
