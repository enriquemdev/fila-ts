/**
 * Server contracts of fila-ts (WP1.0). Types only: WP1.1/WP1.2 implement them, and WP1.2 replaces the
 * placeholder `FilaModuleOptions` of `fila.module-definition.ts` with the one below. Not exported from
 * the package index until then. Normative behaviour: docs/protocol.md §11.
 */
import type {
  AnyResource,
  InferCreateData,
  InferRecord,
  InferUpdateData,
  ModelMetadata,
} from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';

export type Awaitable<T> = T | PromiseLike<T>;

/**
 * The parts of a Prisma model delegate the library calls (`prisma.order`). Arguments are built by
 * the query compiler from the whitelist, so they are not typed against the host's client; the host
 * sees its own types only through the generics of `defineResourceServer`. Method syntax keeps any
 * concrete Prisma delegate assignable (verified with Prisma 7.10 in WP1.0).
 */
export interface PrismaDelegateLike {
  findMany(args?: unknown): PromiseLike<unknown[]>;
  findFirst(args?: unknown): PromiseLike<unknown>;
  count(args?: unknown): PromiseLike<number>;
  create(args: unknown): PromiseLike<unknown>;
  update(args: unknown): PromiseLike<unknown>;
  delete(args: unknown): PromiseLike<unknown>;
  deleteMany(args?: unknown): PromiseLike<{ count: number }>;
}

/**
 * The parts of a `PrismaClient` (plain or `$extends`-ed) the library needs. Delegates are looked up
 * by model name at runtime (`order`, `orderItem`) and checked against `ModelMetadata` at startup.
 */
export interface PrismaClientLike {
  $transaction<R>(fn: (tx: unknown) => PromiseLike<R>, options?: unknown): PromiseLike<R>;
}

/** A Prisma `where` fragment. Hosts narrow it with their own types (`Prisma.OrderWhereInput`). */
export type WhereInput = Readonly<Record<string, unknown>>;

/** Extra columns a hook may add to the data it receives (`createdById`, `tenantId`). */
export type ExtraData = Readonly<Record<string, unknown>>;

/**
 * Resolves the current user from the request. Mandatory, and it fails closed: when it returns
 * `null`/`undefined` every admin endpoint answers 401 `unauthorized` before any other work (no
 * query parsing, no database access). Errors it throws propagate (an `HttpException` keeps its
 * status; anything else is a 500). There is deliberately no "public" switch: a demo that wants an
 * open panel writes `getUser: () => ({ id: 'demo' })` and owns that decision.
 */
export type GetUser<TUser> = (context: ExecutionContext) => Awaitable<TUser | null | undefined>;

/** What the server is doing when it calls `scope` or a hook. */
export type ResourceOperation =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'bulkDelete'
  | 'options';

export interface ResourceContext<TUser> {
  readonly user: TUser;
  readonly resource: string;
  readonly operation: ResourceOperation;
  /** The Nest context of the request (headers, raw request, handler). */
  readonly execution: ExecutionContext;
}

/**
 * Restricts the records a user can reach, like an Eloquent global query scope. The result is ANDed
 * with everything the server does on the resource, with no exceptions:
 * - `list` (including `count` and `getMany`), `get`, `update`, `delete`, `bulkDelete`: the record
 *   must match, or it does not exist (404 for one id; bulk ids outside the scope are not counted);
 * - `create` and `update`: the written record must still match, checked in the same transaction
 *   (otherwise rollback and 403 `forbidden`);
 * - `options` of a `belongsTo` and the foreign key values accepted on create/update use the
 *   *target* resource's scope (an id outside it → 422 on that field). A belongsTo target must
 *   therefore be registered in the module.
 * `undefined` means "no restriction"; throwing aborts the request.
 */
export type ResourceScope<TUser, TWhere extends object> = (
  context: ResourceContext<TUser>,
) => Awaitable<TWhere | undefined>;

/**
 * Lifecycle hooks (Filament's `mutateFormDataBefore*` and `after*` page hooks). They run inside the
 * transaction of the write, after validation and before/after the Prisma call; throwing an
 * `HttpException` aborts the write with that status. Method syntax on purpose: a server for a
 * concrete resource stays assignable to `AnyResourceServer`.
 */
export interface ResourceHooks<R extends AnyResource, TUser> {
  /** Validated create input → data for `prisma.<model>.create`. */
  beforeCreate?(
    data: InferCreateData<R>,
    context: ResourceContext<TUser>,
  ): Awaitable<InferCreateData<R> & ExtraData>;
  /** Validated (partial) update input → data for `prisma.<model>.update`. `record` is the current one. */
  beforeUpdate?(
    data: InferUpdateData<R>,
    context: ResourceContext<TUser> & { readonly record: InferRecord<R> },
  ): Awaitable<InferUpdateData<R> & ExtraData>;
  /** After create or update, with the record as the API returns it. */
  afterSave?(record: InferRecord<R>, context: ResourceContext<TUser>): Awaitable<void>;
  /** Before each delete, single or bulk; throw (e.g. 409 `conflict`) to veto it. */
  beforeDelete?(record: InferRecord<R>, context: ResourceContext<TUser>): Awaitable<void>;
  afterDelete?(record: InferRecord<R>, context: ResourceContext<TUser>): Awaitable<void>;
}

export interface ResourceServerOptions<R extends AnyResource, TUser, TWhere extends object> {
  scope?: ResourceScope<TUser, TWhere>;
  hooks?: ResourceHooks<R, TUser>;
}

/** Server-only half of a resource. Lives in the API, never in the shared package. */
export interface ResourceServer<
  R extends AnyResource = AnyResource,
  TUser = never,
  TWhere extends object = WhereInput,
> extends ResourceServerOptions<R, TUser, TWhere> {
  readonly kind: 'resourceServer';
  readonly resource: R;
}

export type AnyResourceServer = ResourceServer<AnyResource, never, object>;

/**
 * `defineResourceServer(resource, { scope, hooks })` — implemented in WP1.2. Returns a frozen
 * `ResourceServer`; a resource registered without one behaves as `defineResourceServer(resource)`.
 *
 * ```ts
 * export const orderServer = defineResourceServer<typeof orders, AppUser, Prisma.OrderWhereInput>(
 *   orders,
 *   {
 *     scope: ({ user }) => (user.isAdmin ? undefined : { customer: { ownerId: user.id } }),
 *     hooks: { beforeCreate: (data, { user }) => ({ ...data, createdById: user.id }) },
 *   },
 * );
 * ```
 */
export type DefineResourceServer = <
  R extends AnyResource,
  TUser = never,
  TWhere extends object = WhereInput,
>(
  resource: R,
  options?: ResourceServerOptions<R, NoInfer<TUser>, NoInfer<TWhere>>,
) => ResourceServer<R, TUser, TWhere>;

/**
 * Runtime options of `FilaModule.forRoot/forRootAsync` (may come from a factory). Replaces the
 * placeholder in `fila.module-definition.ts` (WP1.2).
 */
export interface FilaModuleOptions<TUser = unknown> {
  /** `PrismaClient` instance (or `$extends`-ed client) the generated endpoints use. */
  prisma: PrismaClientLike;
  /** Mandatory; fails closed (401). See `GetUser`. */
  getUser: GetUser<TUser>;
}

/**
 * Static options (known when the module is defined, also with `forRootAsync`): the controllers are
 * generated from them, and every whitelist is derived — and every definition error thrown — at
 * startup.
 */
export interface FilaModuleExtras {
  /** Each resource once, bare or wrapped by `defineResourceServer`. */
  resources: readonly (AnyResource | AnyResourceServer)[];
  /** Output of the fila-ts Prisma generator (WP1.1). Cross-checked with every resource. */
  metadata: ModelMetadata;
  /** Route prefix under the app's global prefix. Default `'admin'`. */
  path?: string;
  isGlobal?: boolean;
}
