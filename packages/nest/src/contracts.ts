/**
 * Server contracts of fila-ts (WP1.0, completed in WP1.2; Fase 2 additions in WP2.0): the options
 * of `FilaModule`, the server half of a resource (`scope`, hooks, policy, action handlers) and the
 * types the host registers once (`FilaRegister`). Normative behaviour: docs/protocol.md §11–§18.
 */
import type {
  ActionData,
  ActionHandlerResult,
  AnyResource,
  Bivariant,
  InferCreateColumns,
  InferRecord,
  InferUpdateColumns,
  KeysOf,
  MeUser,
  ModelMetadata,
  ResourcePolicy,
} from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';
import type { FilaExportOptions, ResourceExportOptions } from './export/export.types.ts';
import type { FilaStorage } from './storage/storage.types.ts';

export type Awaitable<T> = T | PromiseLike<T>;

/**
 * Registered once by the host (module augmentation, like TanStack Router's `Register`), so that
 * `getUser`, every `scope` and every hook agree on the user type, and hooks get a typed `tx`
 * (WP1.0 review §7.3):
 *
 * ```ts
 * declare module '@fila-ts/nest' {
 *   interface FilaRegister {
 *     user: AppUser;
 *     tx: Prisma.TransactionClient;
 *   }
 * }
 * ```
 * Without it the user and the transaction client are `unknown`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by the host application.
export interface FilaRegister {}

/** The user type registered in `FilaRegister` (`unknown` when none is). */
export type FilaUser = FilaRegister extends { user: infer U } ? U : unknown;
/** The transaction client type registered in `FilaRegister` (`unknown` when none is). */
export type FilaTransaction = FilaRegister extends { tx: infer T } ? T : unknown;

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
  updateMany(args?: unknown): PromiseLike<{ count: number }>;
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
 * a falsy value (`null`, `undefined`, `false`, `0`, `''`; so the Passport pattern
 * `req.isAuthenticated() && req.user` is safe) every admin endpoint answers 401 `unauthorized` before any other work (no
 * query parsing, no database access). Errors it throws propagate (an `HttpException` keeps its
 * status; anything else is a 500). There is deliberately no "public" switch: a demo that wants an
 * open panel writes `getUser: () => ({ id: 'demo' })` and owns that decision.
 */
export type GetUser<TUser> = (context: ExecutionContext) => Awaitable<TUser | null | undefined>;

/**
 * What the server is doing when it calls `scope` or a hook. WP2.0 adds `action` (custom actions),
 * `restore` and `forceDelete` (soft deletes, single or bulk), `search` (global search) and
 * `relation` (a relation manager list: the target's scope, docs/protocol.md §16).
 */
export type ResourceOperation =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'bulkDelete'
  | 'options'
  | 'action'
  | 'restore'
  | 'forceDelete'
  | 'search'
  | 'relation';

export interface ResourceContext<TUser> {
  readonly user: TUser;
  readonly resource: string;
  readonly operation: ResourceOperation;
  /** The Nest context of the request (headers, raw request, handler). */
  readonly execution: ExecutionContext;
}

/**
 * Restricts the records a user can reach, like an Eloquent global query scope. The result is ANDed
 * with everything the server does on the resource, with no exceptions (docs/protocol.md §11.2):
 * - `list` (including `count`, `getMany` and the CSV export), `get`, `update`, `delete`,
 *   `bulkDelete`: the record must match, or it does not exist (404 for one id; bulk ids outside
 *   the scope are not counted);
 * - `create` and `update`: the written record must still match, checked in the same transaction
 *   (otherwise rollback and 403 `forbidden`);
 * - `options` of a `belongsTo` and the foreign key values accepted on create/update use the
 *   *target* resource's scope (an id outside it → 422 on that field). A belongsTo target must
 *   therefore be registered in the module;
 * - `relation`: the *target* of a relation manager list (ANDed with the parent's foreign key);
 * - `search`: global search (`GET /_search`);
 * - `restore` / `forceDelete`: the soft-delete built-in actions;
 * - `action`: custom actions.
 * Keep the scope the same for every operation (tenancy, ownership) and use `operation` only to
 * narrow it: a scope that only restricts `list` and `get` leaks through `relation`, `search`,
 * `options`, `action`, `restore` and `forceDelete`.
 * `undefined` means "no restriction"; throwing aborts the request.
 */
export type ResourceScope<TUser, TWhere extends object> = (
  context: ResourceContext<TUser>,
) => Awaitable<TWhere | undefined>;

/**
 * Context of a hook: the request context plus `tx`, the Prisma client of the write's interactive
 * transaction (WP1.0 review I3). Everything a hook writes or reads through `tx` commits or rolls
 * back with the write; the global client would escape the transaction (and could wait on its row
 * locks).
 */
export interface ResourceHookContext<TUser> extends ResourceContext<TUser> {
  readonly tx: FilaTransaction;
}

/**
 * Context of the write hooks (`beforeCreate`, `beforeUpdate`, `afterSave`; WP2.9, docs/protocol.md
 * §19.1): the hook context plus `virtual`, the resource's virtual (non-column) keys present in the
 * validated body — frozen, never written, never returned (`{}` when there are none). An absent key
 * is absent (on update: unchanged), never `undefined`.
 *
 * `virtual` is typed loosely in `ResourceHooks` on purpose: a type that depends on the resource
 * would make a typed server stop being assignable to `AnyResourceServer`. Narrow it with
 * `InferVirtualCreateData<typeof users>` / `InferVirtualUpdateData<…>` from `@fila-ts/core`
 * (the values were validated by the input schema), or check them with `typeof`.
 */
export type ResourceWriteContext<
  TUser,
  V = Readonly<Record<string, unknown>>,
> = ResourceHookContext<TUser> & {
  readonly virtual: Readonly<V>;
};

/**
 * Lifecycle hooks (Filament's `mutateFormDataBefore*` and `after*` page hooks). All of them run
 * **inside the transaction of the write**, after validation: throwing aborts the write and rolls
 * everything back (an `HttpException` keeps its status, e.g. 409 `conflict` to veto a delete), so
 * `afterSave`/`afterDelete` are not the place for external effects (emails, queues) — defer those
 * until the response. Method syntax on purpose: a server for a concrete resource stays assignable
 * to `AnyResourceServer`.
 */
export interface ResourceHooks<R extends AnyResource, TUser> {
  /**
   * Validated create input → data for `prisma.<model>.create` (may add columns: `createdById`).
   * `data` holds columns only; the virtual keys are in `context.virtual` (hash a password there).
   * Virtual keys in the returned object are dropped before Prisma (docs/protocol.md §19.1).
   */
  beforeCreate?(
    data: InferCreateColumns<R>,
    context: ResourceWriteContext<TUser>,
  ): Awaitable<InferCreateColumns<R> & ExtraData>;
  /**
   * Validated (partial) update input → data for `prisma.<model>.update`. `record` is the current one;
   * `context.virtual` only has the virtual keys the body sent.
   */
  beforeUpdate?(
    data: InferUpdateColumns<R>,
    context: ResourceWriteContext<TUser> & {
      readonly record: InferRecord<R>;
    },
  ): Awaitable<InferUpdateColumns<R> & ExtraData>;
  /**
   * After create or update, with the record as the API returns it (`operation` tells which) and the
   * virtual keys of the body in `context.virtual`.
   */
  afterSave?(record: InferRecord<R>, context: ResourceWriteContext<TUser>): Awaitable<void>;
  /**
   * Before each delete, single or bulk; throw (e.g. 409 `conflict`) to veto it. `operation` is
   * `'delete'` (`DELETE /:id`), `'bulkDelete'` (`POST /bulk/delete`), or `'forceDelete'` (permanent
   * delete on a soft-delete resource).
   */
  beforeDelete?(record: InferRecord<R>, context: ResourceHookContext<TUser>): Awaitable<void>;
  afterDelete?(record: InferRecord<R>, context: ResourceHookContext<TUser>): Awaitable<void>;
  /** WP2.0 (soft deletes): before and after each restore, single or bulk. */
  beforeRestore?(record: InferRecord<R>, context: ResourceHookContext<TUser>): Awaitable<void>;
  afterRestore?(record: InferRecord<R>, context: ResourceHookContext<TUser>): Awaitable<void>;
}

/**
 * Context of an action handler (WP2.0, docs/protocol.md §13.4): the hook context (inside the
 * action's transaction) plus the validated form `data` and, by kind, the `record` (row) or the
 * `records` (bulk) — loaded inside the scope, already checked against the policy and `visible`.
 *
 * A handler writes with `tx` directly: none of the write guarantees of `POST`/`PATCH`/`DELETE`
 * apply to it (hooks, `policy.fields`, foreign keys checked against the target's scope, the
 * written record still in the scope). `docs/usage.md` §Custom actions lists them and how to keep
 * them.
 */
export type ActionHandlerContext<
  R extends AnyResource,
  D,
  TUser,
  TWhere extends object = WhereInput,
> = ResourceHookContext<TUser> & {
  readonly action: string;
  readonly data: ActionData<D>;
  /**
   * The resource's scope for this user (`operation: 'action'`), or `undefined` without one
   * (WP2.2 review S1). `record`/`records` were already read through it; any other read or write
   * of the resource **must** apply it (`tx.order.count({ where: scope ?? {} })`), or a header
   * action sees rows of other tenants. It does not exclude soft-deleted rows.
   */
  readonly scope: TWhere | undefined;
  /**
   * Queues `effect` to run after the transaction commits (WP2.2 review M5): emails, webhooks,
   * queues — anything that must not happen when the action rolls back (a thrown error, an invalid
   * result, a serialization conflict at commit). Effects run in order, awaited before the response;
   * one that throws is logged and does not change the response (the action already committed).
   * Nothing runs when the transaction rolls back.
   */
  readonly afterCommit: (effect: () => Awaitable<void>) => void;
} & (D extends { readonly kind: 'row' }
    ? { readonly record: InferRecord<R> }
    : D extends { readonly kind: 'bulk' }
      ? { readonly records: readonly InferRecord<R>[] }
      : Record<never, never>);

/**
 * The server code of one custom action. Runs inside one interactive transaction (as hooks): throw
 * an `HttpException` to abort with its status. Returns an optional notification or panel redirect
 * (row actions always re-read the record through the scope on the server).
 */
export type ActionHandler<
  R extends AnyResource,
  D,
  TUser,
  TWhere extends object = WhereInput,
> = Bivariant<
  ActionHandlerContext<R, D, TUser, TWhere>,
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler may return nothing (`async () => {}`).
  Awaitable<ActionHandlerResult | undefined | void>
>;

/**
 * A handler for every custom action of the resource (a missing one is a startup error, WP2.2).
 * `TWhere` types the `scope` the handlers receive (`Prisma.OrderWhereInput`).
 */
export type ActionHandlers<R extends AnyResource, TUser, TWhere extends object = WhereInput> = {
  readonly [N in KeysOf<R['actions']>]: ActionHandler<R, R['actions'][N], TUser, TWhere>;
};

/**
 * Context of a relation's options scope (WP2.9, docs/protocol.md §19.3): `'options'` on
 * `GET /:resource/options/:relation`, `'create'`/`'update'` when the foreign key of a write is
 * checked (`record`: the parent as stored, on update).
 */
export interface RelationScopeContext<TUser, Rec = Readonly<Record<string, unknown>>> {
  readonly user: TUser;
  /** The parent resource (the one that declares the relation). */
  readonly resource: string;
  readonly relation: string;
  readonly operation: 'options' | 'create' | 'update';
  readonly record?: Rec;
  readonly execution: ExecutionContext;
}

/**
 * Server options of one `belongsTo` of the resource (WP2.9, docs/protocol.md §19.3): which target
 * records may be picked through it (options list and foreign keys accepted on write).
 */
export interface RelationServerOptions<TUser, Rec = Readonly<Record<string, unknown>>> {
  /**
   * A Prisma `where` on the **target** model (or `undefined`: no restriction), checked like a
   * `scope` (fails closed). Server code only: the client can neither send nor change it.
   */
  // Method syntax on purpose (bivariant): a server for a concrete resource stays assignable to
  // `AnyResourceServer`.
  scope(context: RelationScopeContext<TUser, Rec>): Awaitable<WhereInput | undefined>;
  /**
   * `'and'` (default): the target resource's scope still applies too. `'replace'`: only this scope
   * decides what may be picked here (trashed records stay excluded).
   */
  targetScope?: 'and' | 'replace';
}

export interface ResourceServerOptions<R extends AnyResource, TUser, TWhere extends object> {
  scope?: ResourceScope<TUser, TWhere>;
  /** Per-`belongsTo` server options, e.g. an options scope (WP2.9, docs/protocol.md §19.3). */
  relations?: {
    readonly [K in KeysOf<R['relations']>]?: RelationServerOptions<TUser, InferRecord<R>>;
  };
  hooks?: ResourceHooks<R, TUser>;
  /**
   * Who may do what (docs/protocol.md §12; enforced since WP2.1). Evaluated on every request; the
   * client only sees the abilities. A plain object with own properties (checked at startup: an
   * unknown rule, action or field is a `ResourceDefinitionError`).
   */
  policy?: ResourcePolicy<R, TUser>;
  /**
   * The handler of each custom action (WP2.2, docs/protocol.md §13): one per action, checked at
   * startup (a missing or extra handler is a `ResourceDefinitionError`).
   */
  actions?: ActionHandlers<R, TUser, TWhere>;
  /**
   * Whether list responses (`GET /:resource` and relation manager
   * lists) attach `$abilities` to each row (docs/protocol.md §12.4). Default `true`. Set `false`
   * to opt out on high-cost policies; single-record responses (`get`, `create`, `update`, row
   * `action`) always include `$abilities` + `fields`, and the UI falls back to optimistic row
   * buttons while the server remains the authority (403).
   */
  listRecordAbilities?: boolean;
  /**
   * CSV export of the list (WP2.10, docs/protocol.md §20): `GET /:resource/export/csv` with the
   * list's query, scope and policy (`viewAny` + `export`). `true` exports the table's columns with
   * every default. Absent: no export (404).
   */
  export?: boolean | ResourceExportOptions<R, TUser>;
  /**
   * `false`: register the resource without generating its controller. It still serves as a
   * `belongsTo` target (its `scope` filters `options/:relation` and the foreign keys written by
   * other resources), e.g. while it keeps a hand-written controller. Default `true`.
   */
  controller?: boolean;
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
 * `defineResourceServer(resource, { scope, hooks, controller })`. Returns a frozen `ResourceServer`;
 * a resource registered without one behaves as `defineResourceServer(resource)`. `TUser` defaults
 * to the user registered in `FilaRegister`.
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
  TUser = FilaUser,
  TWhere extends object = WhereInput,
>(
  resource: R,
  options?: ResourceServerOptions<R, NoInfer<TUser>, NoInfer<TWhere>>,
) => ResourceServer<R, TUser, TWhere>;

/** Options of the interactive transactions of writes (Prisma's `maxWait`/`timeout`, in ms). */
export interface FilaTransactionOptions {
  readonly maxWait?: number;
  readonly timeout?: number;
}

/** Runtime options of `FilaModule.forRoot/forRootAsync` (may come from a factory). */
export interface FilaModuleOptions<TUser = FilaUser> {
  /** `PrismaClient` instance (or `$extends`-ed client) the generated endpoints use. */
  prisma: PrismaClientLike;
  /** Mandatory; fails closed (401). See `GetUser`. */
  getUser: GetUser<TUser>;
  /** Defaults: Prisma's (`maxWait` 2 s, `timeout` 5 s). */
  transaction?: FilaTransactionOptions;
  /**
   * Require every resource to declare a `policy` (WP2.1) — resources without a policy deny operations instead of allowing
   * (docs/protocol.md §12.2). Resources *with* a policy always fail closed on missing operation or
   * action rules regardless of this flag (`policy.fields` stays opt-in). Default `false`.
   */
  strictPolicies?: boolean;
  /**
   * The `user` of `GET /_me` (WP2.1). Only its known keys (`id`, `name`, `email`, `avatarUrl`) are
   * sent, never the user object itself; an invalid value (`meUserSchema`) is a 500. Default: `{}`.
   */
  describeUser?: (user: TUser) => Awaitable<MeUser>;
  /**
   * Storage adapter for `file` form fields (WP2.7). Required whenever any registered resource
   * declares a `file` field.
   */
  storage?: FilaStorage;
  /**
   * Stable user identifier for file-upload ownership binding (WP2.7). Defaults to reading
   * `user.id` or `user.sub` (or `user` itself when string/number).
   */
  getUserId?: (user: TUser) => string | number;
  /** How long an uncommitted upload key stays valid before expiring (ms). Default 1 hour. */
  uploadTtlMs?: number;
  /** CSV export defaults and audit hook (WP2.10, docs/protocol.md §20). */
  export?: FilaExportOptions<TUser>;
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
  /**
   * Route prefix under the app's global prefix (`/api` + `admin` → `/api/admin/orders`). Default
   * `'admin'`; `''` mounts the resources at the root of the global prefix.
   */
  path?: string;
  /**
   * Page cap of every resource that does not set `table.maxPerPage` (docs/protocol.md §20.10):
   * 1…`HARD_MAX_PER_PAGE`, default `MAX_PER_PAGE`. Pass the same value to `FilaPanel maxPerPage`.
   * Bulk requests accept as many ids.
   */
  maxPerPage?: number;
  isGlobal?: boolean;
}
