/**
 * Policies and abilities (WP2.0, docs/protocol.md §12). Inspired by Laravel/Filament model policies.
 *
 * - A **policy** is server-only code (`defineResourceServer(resource, { policy })` in
 *   `@fila-ts/nest`): it may read the user and the record, and it decides. The type lives here so
 *   the evaluation semantics (`checkAbility`) have one tested implementation.
 * - An **ability** is the result for one user (and one record): plain booleans that travel to the
 *   browser in `GET /_me` (resource abilities) and in `$abilities` of each record (record
 *   abilities). The browser only uses them to hide or disable UI; **the server re-evaluates the
 *   policy on every request** and answers 403 `forbidden`, whatever the client shows.
 * - Abilities never filter data: which rows exist for a user is the `scope` (404 outside it).
 */
import { z } from 'zod';
import type { AnyResource, InferInput, InferRecord, KeysOf } from '../resource/types.ts';

/** Abilities about the resource as a whole (no record): navigation, create, bulk operations. */
export const RESOURCE_ABILITIES = [
  'viewAny',
  'create',
  'deleteAny',
  'restoreAny',
  'forceDeleteAny',
  'export',
] as const;
export type ResourceAbility = (typeof RESOURCE_ABILITIES)[number];

/** Abilities about one record. */
export const RECORD_ABILITIES = ['view', 'update', 'delete', 'restore', 'forceDelete'] as const;
export type RecordAbility = (typeof RECORD_ABILITIES)[number];

/** A built-in ability. */
export type Ability = ResourceAbility | RecordAbility;

/** Abilities that only exist on resources with soft deletes. */
export const SOFT_DELETE_ABILITIES: ReadonlySet<Ability> = new Set<Ability>([
  'restoreAny',
  'forceDeleteAny',
  'restore',
  'forceDelete',
]);

const RECORD_ABILITY_SET: ReadonlySet<string> = new Set(RECORD_ABILITIES);
const ABILITY_SET: ReadonlySet<string> = new Set<string>([
  ...RESOURCE_ABILITIES,
  ...RECORD_ABILITIES,
]);

export function isRecordAbility(ability: string): ability is RecordAbility {
  return RECORD_ABILITY_SET.has(ability);
}

/**
 * What `policy.before` is asked about: a built-in ability, a custom action (`action.markPaid`) or
 * writing a field (`field.role`).
 */
export type PolicyCheck = Ability | `action.${string}` | `field.${string}`;

export type Awaitable<T> = T | PromiseLike<T>;

/** Bivariant rule that only receives the user (header actions, bulk action gates). */
export type UserPolicyRule<TUser> = {
  bivarianceHack(user: TUser): Awaitable<boolean>;
}['bivarianceHack'];

/** Bivariant rule that always receives the user and a record (row actions, per-record bulk checks). */
export type RecordPolicyRule<TUser, Rec> = {
  bivarianceHack(user: TUser, record: Rec): Awaitable<boolean>;
}['bivarianceHack'];

/**
 * Split bulk-action policy: `any` gates the action as a whole (`GET /_me` and the endpoint entry
 * gate, like `deleteAny`), and `record` decides each selected record (denied records are skipped,
 * like `delete`). Both are required when using the object form so neither gate nor per-record
 * fails closed by omission.
 */
export interface BulkActionPolicy<TUser, Rec> {
  readonly any: UserPolicyRule<TUser>;
  readonly record: RecordPolicyRule<TUser, Rec>;
}

/** Policy rule for a bulk action: either a user-only function or `{ any, record }`. */
export type BulkActionPolicyRule<TUser, Rec> = UserPolicyRule<TUser> | BulkActionPolicy<TUser, Rec>;

/**
 * Policy rule for one custom action, discriminated by its `kind`:
 * - `header`: `(user) => boolean`
 * - `row`: `(user, record) => boolean` (record is never `undefined`)
 * - `bulk`: `(user) => boolean` or `{ any(user), record(user, record) }`
 */
export type ActionPolicyRule<D, TUser, Rec> = [D] extends [never]
  ? never
  : 'header' | 'row' | 'bulk' extends (D extends { readonly kind: infer K } ? K : never)
    ? UserPolicyRule<TUser> | RecordPolicyRule<TUser, Rec> | BulkActionPolicy<TUser, Rec>
    : D extends { readonly kind: 'header' }
      ? UserPolicyRule<TUser>
      : D extends { readonly kind: 'row' }
        ? RecordPolicyRule<TUser, Rec>
        : D extends { readonly kind: 'bulk' }
          ? BulkActionPolicyRule<TUser, Rec>
          : never;

/**
 * A policy rule that may get a record (used by `policy.fields`: no record on create, stored record
 * on update). Bivariant in its parameters (a policy for a concrete resource stays assignable to the
 * generic one), never `any`.
 */
export type PolicyRule<TUser, Rec> = {
  bivarianceHack(user: TUser, record: Rec | undefined): Awaitable<boolean>;
}['bivarianceHack'];

/**
 * Server-only authorization of a resource (Filament/Laravel model policies).
 *
 * Fail-closed when a policy is attached (WP2.0 review Decision 1 / I1):
 * - **Without `policy`** on the resource: operations are allowed unless `strictPolicies: true`
 *   (`checkAbility(..., { strict: true })`), which denies.
 * - **With `policy`** on the resource: any missing operation or action rule **denies** (even when
 *   `strict` is `false`), unless `before` explicitly returns `true`.
 * - **`policy.fields`** is opt-in: a field without a rule is always writable, including in strict
 *   mode and when `policy` is `undefined`. Note that `policy.before` only intercepts `field.<name>`
 *   checks for fields declared in `policy.fields` (and `before: () => true` also overrides those).
 *
 * Methods are called with the user from `getUser` and, for record abilities, the record **as the
 * API returns it** (inside the scope). Only `true` allows: any other result denies. A rule that
 * throws aborts the request (its `HttpException` status, or 500), it never allows.
 *
 * ```ts
 * policy: {
 *   before: (user) => (user.role === 'admin' ? true : undefined), // admin bypass
 *   viewAny: () => true,
 *   view: () => true,
 *   delete: (user, order) => order.status !== 'delivered',
 *   actions: {
 *     markDelivered: (user, order) => user.role === 'editor' && order.status === 'shipped',
 *     exportCsv: (user) => user.role === 'editor',
 *     cancel: { any: (user) => user.role === 'editor', record: (_, o) => o.status === 'pending' },
 *   },
 *   fields: { role: (user) => user.role === 'admin' }, // only admins write `role`
 * }
 * ```
 */
export interface ResourcePolicy<R extends AnyResource = AnyResource, TUser = unknown> {
  /**
   * Runs before every check (Laravel's `Gate::before`): `true` allows and `false` denies without
   * asking the specific rule; `undefined`/`null` falls through to it. For `field.*`, only runs for
   * fields listed in `policy.fields`; returning `true` overrides those field restrictions too.
   */
  before?(
    user: TUser,
    check: PolicyCheck,
    record: InferRecord<R> | undefined,
  ): Awaitable<boolean | null | undefined>;
  /** List, options (with target's `viewAny`), global search and navigation visibility. */
  viewAny?(user: TUser): Awaitable<boolean>;
  create?(user: TUser): Awaitable<boolean>;
  /** Bulk delete as a whole; each record also goes through `delete`. */
  deleteAny?(user: TUser): Awaitable<boolean>;
  restoreAny?(user: TUser): Awaitable<boolean>;
  forceDeleteAny?(user: TUser): Awaitable<boolean>;
  /**
   * CSV export of the list (docs/protocol.md §20.2), on resources that declare `export` on the
   * server; requires `viewAny` too. Fail closed like the others: a policy without it denies.
   */
  export?(user: TUser): Awaitable<boolean>;
  /** Opening one record (`GET /:id`, view page). Not a row filter: rows are the `scope`. */
  view?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  update?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  delete?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  restore?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  forceDelete?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  /**
   * Custom actions, by name and discriminated by `kind`:
   * - `header`: `(user) => boolean`
   * - `row`: `(user, record) => boolean`
   * - `bulk`: `(user) => boolean` or `{ any(user), record(user, record) }`
   */
  readonly actions?: {
    readonly [K in KeysOf<R['actions']>]?: ActionPolicyRule<R['actions'][K], TUser, InferRecord<R>>;
  };
  /**
   * Who may **write** a field of `input`/`update` (field-level authorization, e.g. `role`). Without a
   * record on create, with the stored record on update. A denied field is disabled in the form and
   * dropped from the body by the server before validation (docs/protocol.md §14.2), so it keeps its
   * value (update) or gets its default (create). Opt-in: missing = writable, also in strict mode.
   */
  readonly fields?: {
    readonly [K in KeysOf<InferInput<R>>]?: PolicyRule<TUser, InferRecord<R>>;
  };
}

/** Options of the evaluation helpers. */
export interface AbilityEvaluationOptions {
  /** Require a policy on every resource (denies operations when `policy` is `undefined`). Default `false`. */
  readonly strict?: boolean;
}

type LooseRule = (user: unknown, record: unknown) => Awaitable<unknown>;
type LooseActionEntry = LooseRule | { readonly any?: LooseRule; readonly record?: LooseRule };
type LoosePolicy = Partial<Record<Ability, LooseRule>> & {
  readonly before?: (user: unknown, check: PolicyCheck, record: unknown) => Awaitable<unknown>;
  readonly actions?: Readonly<Record<string, LooseActionEntry>>;
  readonly fields?: Readonly<Record<string, LooseRule>>;
};

function ownRule(
  map: Readonly<Record<string, unknown>> | undefined,
  name: string,
): LooseRule | undefined {
  if (!map || !Object.hasOwn(map, name)) return undefined;
  const rule = map[name];
  return typeof rule === 'function' ? (rule as LooseRule) : undefined;
}

function ownActionRule(
  map: Readonly<Record<string, LooseActionEntry>> | undefined,
  name: string,
  record: unknown,
): LooseRule | undefined {
  if (!map || !Object.hasOwn(map, name)) return undefined;
  const entry = map[name];
  if (typeof entry === 'function') return entry;
  if (typeof entry !== 'object' || entry === null) return undefined;
  return record === undefined
    ? ownRule(entry as Record<string, unknown>, 'any')
    : ownRule(entry as Record<string, unknown>, 'record');
}

/**
 * The single decision point (docs/protocol.md §12.2):
 * 1. Without a policy: `field.*` is always writable (`true`); known abilities and `action.*` allow
 *    unless `strict: true`.
 * 2. With a policy: `before` decides if it returns `true`/`false` (any other non-nullish value
 *    denies); then the specific own rule runs; a missing operation/action rule **denies** (fail
 *    closed), while a missing `field.*` rule allows (opt-in).
 * Only a result `=== true` allows.
 */
export async function checkAbility<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  check: PolicyCheck,
  record?: InferRecord<R>,
  options: AbilityEvaluationOptions = {},
): Promise<boolean> {
  const strict = options.strict ?? false;
  const isField = check.startsWith('field.');
  const isAction = check.startsWith('action.');
  const loose = policy as LoosePolicy | undefined;
  if (!loose) {
    if (isField) return true;
    if (isAction || ABILITY_SET.has(check)) return !strict;
    return false;
  }
  if (typeof loose.before === 'function') {
    const early = await loose.before.call(policy, user, check, record);
    if (early === true || early === false) return early;
    if (early !== undefined && early !== null) return false;
  }
  let rule: LooseRule | undefined;
  let missing = false;
  if (isAction) {
    rule = ownActionRule(loose.actions, check.slice('action.'.length), record);
  } else if (isField) {
    rule = ownRule(loose.fields, check.slice('field.'.length));
    missing = true;
  } else if (ABILITY_SET.has(check)) {
    const candidate = Object.hasOwn(loose, check) ? loose[check as Ability] : undefined;
    rule = typeof candidate === 'function' ? candidate : undefined;
  } else {
    return false;
  }
  if (!rule) return missing;
  const result = await rule.call(policy, user, record);
  return result === true;
}

/**
 * Abilities of a user on a resource as a whole (`GET /_me`, docs/protocol.md §12.3). Custom
 * `actions` are the header (policy **and** `visible`) and bulk (policy gate only) ones (row actions
 * need a record); `fields` are evaluated without a record (create form) for every field the policy
 * has a rule for.
 */
export interface ResourceAbilities {
  readonly viewAny: boolean;
  readonly create: boolean;
  readonly deleteAny: boolean;
  /** Only on resources with soft deletes. */
  readonly restoreAny?: boolean;
  readonly forceDeleteAny?: boolean;
  /** Only on resources with a CSV export (docs/protocol.md §20.2): `viewAny && export`. */
  readonly export?: boolean;
  readonly actions: Readonly<Record<string, boolean>>;
  readonly fields: Readonly<Record<string, boolean>>;
}

/**
 * Abilities of a user on one record (`$abilities`, docs/protocol.md §12.4). `actions` are the row
 * actions (policy rule **and** the action's `visible`). `fields` travel in every single-record
 * response (`get`, `create`, `update`, row `action`), for the edit form.
 */
export interface RecordAbilities {
  readonly view: boolean;
  readonly update: boolean;
  readonly delete: boolean;
  readonly restore?: boolean;
  readonly forceDelete?: boolean;
  readonly actions: Readonly<Record<string, boolean>>;
  readonly fields?: Readonly<Record<string, boolean>>;
}

/** Key of the record abilities inside each record of a response. `$` never starts a field name. */
export const ABILITIES_KEY = '$abilities';

/** Callback checking an action's `visible` with the already-evaluated `can` helper. */
export type ActionVisibilityCheck = (name: string, can: (ability: Ability) => boolean) => boolean;

export interface ResourceAbilityOptions extends AbilityEvaluationOptions {
  readonly softDeletes?: boolean;
  /** The resource has a CSV export: evaluate `export` (`viewAny && export`, §20.2). */
  readonly exportable?: boolean;
  /**
   * Names of header custom actions (`isActionVisible`, when provided, is evaluated for them using
   * the resource's built-in abilities).
   */
  readonly headerActions?: readonly string[];
  /**
   * Names of bulk custom actions (`isActionVisible` is **not** called for them, because bulk
   * `visible` depends on each selected record).
   */
  readonly bulkActions?: readonly string[];
  /**
   * `visible` of each header action (`isActionVisible(def, { record: undefined, can })`); an action
   * that is not visible is reported as `false` in `GET /_me`. Fails closed if it throws.
   */
  readonly isActionVisible?: ActionVisibilityCheck;
}

export interface RecordAbilityOptions extends AbilityEvaluationOptions {
  readonly softDeletes?: boolean;
  /**
   * With `softDeletes`: whether this record is in the trash (docs/protocol.md §12.4, §18.5). The
   * abilities then say what the server answers, not only what the policy allows: a trashed record
   * reports `update`, `delete` and every row action `false` (they are 404 on it) and `restore` /
   * `forceDelete` from the policy; an active one reports `restore` / `forceDelete` `false`. The
   * rules that cannot apply are not called. Ignored without `softDeletes`; `undefined` (state
   * unknown) evaluates every rule from the policy alone.
   */
  readonly trashed?: boolean;
  /** Names of the row custom actions. */
  readonly actions?: readonly string[];
  /**
   * Already-evaluated resource abilities, so `can('create')` etc. inside a row action's `visible`
   * work alongside record abilities (`can('update')`, `can('delete')`).
   */
  readonly resourceAbilities?: ResourceAbilities;
  /**
   * `visible` of each row action for this record (`isActionVisible(def, { record, can })`), called
   * **after** the built-in record abilities are evaluated (no deadlock). Fails closed if it throws.
   */
  readonly isActionVisible?: ActionVisibilityCheck;
  /** Evaluate field write abilities too (single-record responses). Default `false`. */
  readonly fields?: boolean;
}

function fieldNames(policy: ResourcePolicy<AnyResource, unknown> | undefined): string[] {
  const fields = (policy as LoosePolicy | undefined)?.fields;
  return fields ? Object.keys(fields).filter((name) => ownRule(fields, name)) : [];
}

function safeActionVisible(
  fn: ActionVisibilityCheck | undefined,
  name: string,
  can: (ability: Ability) => boolean,
): boolean {
  if (!fn) return true;
  try {
    return fn(name, can) === true;
  } catch {
    return false;
  }
}

/**
 * Evaluates `ResourceAbilities` (built-ins first so `isActionVisible` on header actions receives an
 * accurate `can`, then custom actions and fields).
 */
export async function evaluateResourceAbilities<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  options: ResourceAbilityOptions = {},
): Promise<ResourceAbilities> {
  const check = (name: PolicyCheck) => checkAbility(policy, user, name, undefined, options);
  const viewAny = await check('viewAny');
  const create = await check('create');
  const deleteAny = await check('deleteAny');
  const soft = options.softDeletes
    ? { restoreAny: await check('restoreAny'), forceDeleteAny: await check('forceDeleteAny') }
    : {};
  const exportable = options.exportable ? { export: viewAny && (await check('export')) } : {};
  const actions: Record<string, boolean> = {};
  const fields: Record<string, boolean> = {};
  const base: ResourceAbilities = {
    viewAny,
    create,
    deleteAny,
    ...soft,
    ...exportable,
    actions,
    fields,
  };
  const can = abilityChecker(base);

  for (const name of options.headerActions ?? []) {
    const visible = safeActionVisible(options.isActionVisible, name, can);
    setOwn(actions, name, visible && (await check(`action.${name}`)));
  }
  for (const name of options.bulkActions ?? []) {
    setOwn(actions, name, await check(`action.${name}`));
  }
  for (const name of fieldNames(policy as ResourcePolicy<AnyResource, unknown> | undefined)) {
    setOwn(fields, name, await check(`field.${name}`));
  }
  return base;
}

/**
 * Evaluates `RecordAbilities` for one record (built-ins first so `isActionVisible` receives a live
 * `can` without evaluating record abilities twice).
 */
export async function evaluateRecordAbilities<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  record: InferRecord<R>,
  options: RecordAbilityOptions = {},
): Promise<RecordAbilities> {
  const check = (name: PolicyCheck) => checkAbility(policy, user, name, record, options);
  // In the trash only view, restore and forceDelete apply; active, everything but those two.
  const trashed = options.softDeletes === true && options.trashed === true;
  const active = options.softDeletes === true && options.trashed === false;
  const view = await check('view');
  const update = !trashed && (await check('update'));
  const del = !trashed && (await check('delete'));
  const soft = options.softDeletes
    ? {
        restore: !active && (await check('restore')),
        forceDelete: !active && (await check('forceDelete')),
      }
    : {};
  const actions: Record<string, boolean> = {};
  const base: RecordAbilities = { view, update, delete: del, ...soft, actions };
  const can = abilityChecker(options.resourceAbilities, base);

  for (const name of options.actions ?? []) {
    // Custom row actions only run on active records (404 in the trash, §18.5).
    if (trashed) {
      setOwn(actions, name, false);
      continue;
    }
    const visible = safeActionVisible(options.isActionVisible, name, can);
    setOwn(actions, name, visible && (await check(`action.${name}`)));
  }
  let fields: Record<string, boolean> | undefined;
  if (options.fields) {
    fields = {};
    for (const name of fieldNames(policy as ResourcePolicy<AnyResource, unknown> | undefined)) {
      setOwn(fields, name, await check(`field.${name}`));
    }
  }
  return {
    view,
    update,
    delete: del,
    ...soft,
    actions,
    ...(fields ? { fields } : {}),
  };
}

function setOwn(target: Record<string, boolean>, key: string, value: boolean): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export interface AbilityCheckerOptions {
  /**
   * Optimistic UI fallback when a list row omits `$abilities` (`listRecordAbilities: false`,
   * docs/protocol.md §12.4): record abilities return `true` while `record` is `undefined` (resource
   * abilities still come from `resource`). Default `false` (missing information denies).
   */
  readonly fallbackRecordAbilities?: boolean;
}

/**
 * `can(ability)` for the closures of a schema (`FormContext.can`) from the abilities the client
 * received (or the server computed). Record abilities are `false` without a record unless
 * `fallbackRecordAbilities: true` is set for optimistic list UIs; resource abilities come from
 * `resource`. Missing information denies.
 */
export function abilityChecker(
  resource: ResourceAbilities | undefined,
  record?: RecordAbilities,
  options?: AbilityCheckerOptions,
): (ability: Ability) => boolean {
  const fallbackRecord = options?.fallbackRecordAbilities === true;
  return (ability) => {
    if (isRecordAbility(ability)) {
      return record === undefined ? fallbackRecord : record[ability] === true;
    }
    return resource?.[ability] === true;
  };
}

/**
 * Whether the user may write a field (`fields` of the record abilities on edit, of the resource
 * abilities on create). A field without a rule is writable.
 */
export function canWriteField(
  abilities: { readonly fields?: Readonly<Record<string, boolean>> } | undefined,
  field: string,
): boolean {
  const fields = abilities?.fields;
  if (!fields || !Object.hasOwn(fields, field)) return true;
  return fields[field] === true;
}

/** The record abilities a response attached to a record (`$abilities`), if any. */
export function getRecordAbilities(record: unknown): RecordAbilities | undefined {
  if (typeof record !== 'object' || record === null || !Object.hasOwn(record, ABILITIES_KEY)) {
    return undefined;
  }
  const parsed = recordAbilitiesSchema.safeParse(
    (record as Record<string, unknown>)[ABILITIES_KEY],
  );
  return parsed.success ? parsed.data : undefined;
}

const flags = z.record(z.string(), z.boolean());

/** Shape of `ResourceAbilities` (contract tests, dev validation of `_me`). */
export const resourceAbilitiesSchema: z.ZodType<ResourceAbilities> = z.strictObject({
  viewAny: z.boolean(),
  create: z.boolean(),
  deleteAny: z.boolean(),
  restoreAny: z.boolean().optional(),
  forceDeleteAny: z.boolean().optional(),
  export: z.boolean().optional(),
  actions: flags,
  fields: flags,
});

/** Shape of `RecordAbilities` (`$abilities`). */
export const recordAbilitiesSchema: z.ZodType<RecordAbilities> = z.strictObject({
  view: z.boolean(),
  update: z.boolean(),
  delete: z.boolean(),
  restore: z.boolean().optional(),
  forceDelete: z.boolean().optional(),
  actions: flags,
  fields: flags.optional(),
});
