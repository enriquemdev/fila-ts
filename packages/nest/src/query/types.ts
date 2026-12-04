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
  /** Same `where` as `findMany`, so `total` always matches `data`. */
  readonly count: { readonly where: WhereInput };
}
