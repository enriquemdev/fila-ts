import type { SortOrder } from '@fila-ts/core';
import type { WhereInput } from '../contracts.ts';

export type { WhereInput };

/** One `orderBy` entry: `{ name: 'asc' }` or, through a relation, `{ customer: { name: 'asc' } }`. */
export type OrderByInput = Readonly<
  Record<string, SortOrder | Readonly<Record<string, SortOrder>>>
>;

/** A Prisma `select`: scalar fields, and each `belongsTo` relation with its own `select`. */
export type SelectInput = Readonly<Record<string, true | { readonly select: SelectInput }>>;

/** Arguments for `prisma.<model>.findMany`. */
export interface FindManyArgs {
  readonly where: WhereInput;
  readonly orderBy: readonly OrderByInput[];
  readonly skip: number;
  readonly take: number;
  readonly select: SelectInput;
}

/** A list request compiled to Prisma: run both in one `$transaction([...])`. */
export interface CompiledListQuery {
  readonly findMany: FindManyArgs;
  /**
   * Same `where` as `findMany`. Run both in one transaction; with the default READ COMMITTED each
   * statement has its own snapshot, so `total` can drift from `data` under concurrent writes
   * (`FilaModule` uses REPEATABLE READ for lists; WP1.1 review N1).
   */
  readonly count: { readonly where: WhereInput };
}

/** `options/:relation` compiled to Prisma `findMany` arguments on the target model. */
export interface CompiledOptionsQuery {
  readonly where: WhereInput;
  readonly orderBy: readonly OrderByInput[];
  readonly take: number;
  readonly select: Readonly<Record<string, true>>;
}

/** `GET /_search` compiled to Prisma `findMany` arguments for one resource (docs/protocol.md §17). */
export interface CompiledGlobalSearchQuery {
  readonly where: WhereInput;
  readonly orderBy: readonly OrderByInput[];
  readonly take: number;
  readonly select: SelectInput;
}
