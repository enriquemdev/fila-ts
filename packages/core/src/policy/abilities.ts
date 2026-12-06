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

export function isRecordAbility(ability: string): ability is RecordAbility {
  return RECORD_ABILITY_SET.has(ability);
}

/**
 * What `policy.before` is asked about: a built-in ability, a custom action (`action.markPaid`) or
 * writing a field (`field.role`).
 */
export type PolicyCheck = Ability | `action.${string}` | `field.${string}`;

export type Awaitable<T> = T | PromiseLike<T>;

/**
 * A policy rule that may get a record. Bivariant in its parameters (a policy for a concrete
 * resource stays assignable to the generic one), never `any`.
 */
export type PolicyRule<TUser, Rec> = {
  bivarianceHack(user: TUser, record: Rec | undefined): Awaitable<boolean>;
}['bivarianceHack'];

/**
 * Server-only authorization of a resource (Filament/Laravel model policies). Every method is
 * optional; a missing one **allows** the operation unless the module runs in strict mode
 * (`checkAbility(…, { strict: true })`), where it denies. Methods are called with the user from
 * `getUser` and, for record abilities, the record **as the API returns it** (inside the scope).
 *
 * Only `true` allows: any other result denies. A rule that throws aborts the request (its
 * `HttpException` status, or 500), it never allows.
 *
 * ```ts
 * policy: {
 *   before: (user) => (user.role === 'admin' ? true : undefined), // admin bypass
 *   delete: (user, order) => order.status !== 'paid',
 *   actions: { markPaid: (user, order) => user.role === 'editor' },
 *   fields: { role: (user) => user.role === 'admin' },          // only admins write `role`
 * }
 * ```
 */
export interface ResourcePolicy<R extends AnyResource = AnyResource, TUser = unknown> {
  /**
   * Runs before every check (Laravel's `Gate::before`): `true` allows and `false` denies without
   * asking the specific rule; `undefined`/`null` falls through to it.
   */
  before?(
    user: TUser,
    check: PolicyCheck,
    record: InferRecord<R> | undefined,
  ): Awaitable<boolean | null | undefined>;
  /** List, get, options and global search of the resource; hides it from the navigation. */
  viewAny?(user: TUser): Awaitable<boolean>;
  create?(user: TUser): Awaitable<boolean>;
  /** Bulk delete as a whole; each record also goes through `delete`. */
  deleteAny?(user: TUser): Awaitable<boolean>;
  restoreAny?(user: TUser): Awaitable<boolean>;
  forceDeleteAny?(user: TUser): Awaitable<boolean>;
  /** Opening one record (`GET /:id`, view page). Not a row filter: rows are the `scope`. */
  view?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  update?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  delete?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  restore?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  forceDelete?(user: TUser, record: InferRecord<R>): Awaitable<boolean>;
  /**
   * Custom actions, by name. Called without a record for header actions and to gate a bulk
   * request, and with each record for row actions and for every record of a bulk action.
   */
  readonly actions?: {
    readonly [K in KeysOf<R['actions']>]?: PolicyRule<TUser, InferRecord<R>>;
  };
  /**
   * Who may **write** a field of `input`/`update` (field-level authorization, e.g. `role`). Without a
   * record on create, with the stored record on update. A denied field is disabled in the form and
   * dropped from the body by the server before validation (docs/protocol.md §14.2), so it keeps its
   * value (update) or gets its default (create). Missing = writable, also in strict mode.
   */
  readonly fields?: {
    readonly [K in KeysOf<InferInput<R>>]?: PolicyRule<TUser, InferRecord<R>>;
  };
}

/** Options of the evaluation helpers. */
export interface AbilityEvaluationOptions {
  /** A missing rule (or a missing policy) denies instead of allowing. Default `false`. */
  readonly strict?: boolean;
}

type LooseRule = (user: unknown, record: unknown) => Awaitable<unknown>;
type LoosePolicy = Partial<Record<Ability, LooseRule>> & {
  readonly before?: (user: unknown, check: PolicyCheck, record: unknown) => Awaitable<unknown>;
  readonly actions?: Readonly<Record<string, LooseRule>>;
  readonly fields?: Readonly<Record<string, LooseRule>>;
};

function ownRule(
  map: Readonly<Record<string, LooseRule>> | undefined,
  name: string,
): LooseRule | undefined {
  if (!map || !Object.hasOwn(map, name)) return undefined;
  const rule = map[name];
  return typeof rule === 'function' ? rule : undefined;
}

/**
 * The single decision point (docs/protocol.md §12.2): `before`, then the specific rule, then the
 * default for a missing rule (allow; deny in strict mode; fields are always writable without a
 * rule). Only a result `=== true` allows.
 */
export async function checkAbility<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  check: PolicyCheck,
  record?: InferRecord<R>,
  options: AbilityEvaluationOptions = {},
): Promise<boolean> {
  const strict = options.strict ?? false;
  const loose = policy as LoosePolicy | undefined;
  if (!loose) return !strict;
  if (typeof loose.before === 'function') {
    const early = await loose.before.call(policy, user, check, record);
    if (early === true || early === false) return early;
    if (early !== undefined && early !== null) return false;
  }
  let rule: LooseRule | undefined;
  let missing = !strict;
  if (check.startsWith('action.')) {
    rule = ownRule(loose.actions, check.slice('action.'.length));
  } else if (check.startsWith('field.')) {
    rule = ownRule(loose.fields, check.slice('field.'.length));
    missing = true;
  } else {
    const candidate = Object.hasOwn(loose, check) ? loose[check as Ability] : undefined;
    rule = typeof candidate === 'function' ? candidate : undefined;
  }
  if (!rule) return missing;
  const result = await rule.call(policy, user, record);
  return result === true;
}

/**
 * Abilities of a user on a resource as a whole (`GET /_me`, docs/protocol.md §12.3). Custom
 * `actions` are the header and bulk ones (row actions need a record); `fields` are evaluated
 * without a record (create form) for every field the policy has a rule for.
 */
export interface ResourceAbilities {
  readonly viewAny: boolean;
  readonly create: boolean;
  readonly deleteAny: boolean;
  /** Only on resources with soft deletes. */
  readonly restoreAny?: boolean;
  readonly forceDeleteAny?: boolean;
  readonly actions: Readonly<Record<string, boolean>>;
  readonly fields: Readonly<Record<string, boolean>>;
}

/**
 * Abilities of a user on one record (`$abilities`, docs/protocol.md §12.4). `actions` are the row
 * actions (policy rule **and** the action's `visible`). `fields` only travel in single-record
 * responses (get, create, update), for the edit form.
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

export interface ResourceAbilityOptions extends AbilityEvaluationOptions {
  readonly softDeletes?: boolean;
  /** Names of the header and bulk custom actions. */
  readonly actions?: readonly string[];
}

export interface RecordAbilityOptions extends AbilityEvaluationOptions {
  readonly softDeletes?: boolean;
  /** Names of the row custom actions. */
  readonly actions?: readonly string[];
  /**
   * `visible` of each row action for this record (`isActionVisible`); an action that is not
   * visible is not allowed. Default: visible.
   */
  readonly isActionVisible?: (name: string) => boolean;
  /** Evaluate field write abilities too (single-record responses). Default `false`. */
  readonly fields?: boolean;
}

function fieldNames(policy: ResourcePolicy<AnyResource, unknown> | undefined): string[] {
  const fields = (policy as LoosePolicy | undefined)?.fields;
  return fields ? Object.keys(fields).filter((name) => ownRule(fields, name)) : [];
}

/** Evaluates `ResourceAbilities` (one policy call per ability, in order). */
export async function evaluateResourceAbilities<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  options: ResourceAbilityOptions = {},
): Promise<ResourceAbilities> {
  const check = (name: PolicyCheck) => checkAbility(policy, user, name, undefined, options);
  const actions: Record<string, boolean> = {};
  for (const name of options.actions ?? []) {
    setOwn(actions, name, await check(`action.${name}`));
  }
  const fields: Record<string, boolean> = {};
  for (const name of fieldNames(policy as ResourcePolicy<AnyResource, unknown> | undefined)) {
    setOwn(fields, name, await check(`field.${name}`));
  }
  return {
    viewAny: await check('viewAny'),
    create: await check('create'),
    deleteAny: await check('deleteAny'),
    ...(options.softDeletes
      ? { restoreAny: await check('restoreAny'), forceDeleteAny: await check('forceDeleteAny') }
      : {}),
    actions,
    fields,
  };
}

/** Evaluates `RecordAbilities` for one record. */
export async function evaluateRecordAbilities<R extends AnyResource, TUser>(
  policy: ResourcePolicy<R, TUser> | undefined,
  user: TUser,
  record: InferRecord<R>,
  options: RecordAbilityOptions = {},
): Promise<RecordAbilities> {
  const check = (name: PolicyCheck) => checkAbility(policy, user, name, record, options);
  const actions: Record<string, boolean> = {};
  for (const name of options.actions ?? []) {
    const visible = options.isActionVisible ? options.isActionVisible(name) : true;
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
    view: await check('view'),
    update: await check('update'),
    delete: await check('delete'),
    ...(options.softDeletes
      ? { restore: await check('restore'), forceDelete: await check('forceDelete') }
      : {}),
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

/**
 * `can(ability)` for the closures of a schema (`FormContext.can`) from the abilities the client
 * received (or the server computed). Record abilities are `false` without a record; resource
 * abilities come from `resource`. Missing information denies.
 */
export function abilityChecker(
  resource: ResourceAbilities | undefined,
  record?: RecordAbilities,
): (ability: Ability) => boolean {
  return (ability) => {
    if (isRecordAbility(ability)) return record?.[ability] === true;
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
