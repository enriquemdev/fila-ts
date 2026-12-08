/**
 * Policy enforcement and abilities on the server (WP2.1, docs/protocol.md §12). Every decision goes
 * through `checkAbility` of `@fila-ts/core` (one implementation for the server and the contract
 * tests); this file only binds it to a resource runtime: the policy, `strictPolicies`, the custom
 * actions of each kind and their `visible`.
 */
import {
  ABILITIES_KEY,
  type Ability,
  type AnyActionDefinition,
  type AnyResource,
  type AnyValues,
  checkAbility,
  evaluateRecordAbilities,
  evaluateResourceAbilities,
  filaError,
  isActionVisible,
  isTrashedRecord,
  type PolicyCheck,
  type RecordAbilities,
  type ResourceAbilities,
  type ResourcePolicy,
} from '@fila-ts/core';
import type { ResourceRuntime } from '../module/registry.ts';
import { filaHttpError } from '../module/request.ts';
import type { JsonRecord } from '../prisma/serialize.ts';

type Row = Record<string, unknown>;
type LoosePolicy = ResourcePolicy<AnyResource, unknown>;

/** What a policy decision needs besides the runtime: the user and the module's `strictPolicies`. */
export interface PolicySubject {
  readonly user: unknown;
  readonly strict: boolean;
}

function policyOf(runtime: ResourceRuntime): LoosePolicy | undefined {
  return runtime.server.policy as LoosePolicy | undefined;
}

/** Names of the resource's custom actions of one kind, in declaration order. */
export function customActionNames(
  resource: AnyResource,
  kind: AnyActionDefinition['kind'],
): string[] {
  const actions = resource.actions as Readonly<Record<string, AnyActionDefinition>>;
  return Object.keys(actions).filter((name) => actions[name]?.kind === kind);
}

function actionVisibility(resource: AnyResource, record: JsonRecord | undefined) {
  const actions = resource.actions as Readonly<Record<string, AnyActionDefinition>>;
  return (name: string, can: (ability: Ability) => boolean): boolean =>
    isActionVisible(Object.hasOwn(actions, name) ? actions[name] : undefined, {
      record: record as AnyValues | undefined,
      can,
    });
}

/** `checkAbility` for one runtime (fails closed: only `true` allows; a rule that throws aborts). */
export function can(
  runtime: ResourceRuntime,
  subject: PolicySubject,
  check: PolicyCheck,
  record?: JsonRecord,
): Promise<boolean> {
  return checkAbility(policyOf(runtime), subject.user, check, record as never, {
    strict: subject.strict,
  });
}

/** Throws 403 `forbidden` unless the policy allows `check` (docs/protocol.md §12.2). */
export async function authorize(
  runtime: ResourceRuntime,
  subject: PolicySubject,
  check: PolicyCheck,
  record?: JsonRecord,
): Promise<void> {
  if (!(await can(runtime, subject, check, record))) throw forbidden(runtime, check);
}

export function forbidden(runtime: ResourceRuntime, check: PolicyCheck) {
  return filaHttpError(
    filaError('forbidden', `You are not allowed to ${describe(check)} ${label(runtime, check)}`),
  );
}

function describe(check: PolicyCheck): string {
  switch (check) {
    case 'viewAny':
      return 'list';
    case 'deleteAny':
      return 'bulk delete';
    case 'restoreAny':
      return 'bulk restore';
    case 'forceDeleteAny':
      return 'bulk force delete';
    case 'forceDelete':
      return 'force delete';
    default:
      return check.startsWith('action.') ? `run "${check.slice(7)}" on` : check;
  }
}

function label(runtime: ResourceRuntime, check: PolicyCheck): string {
  const { resource } = runtime;
  return check.endsWith('Any') || check === 'create' || check === 'export'
    ? resource.pluralLabel.toLowerCase()
    : `this ${resource.label.toLowerCase()}`;
}

/** Abilities on the resource as a whole (`GET /_me`, and `can` of row actions' `visible`). */
export function resourceAbilities(
  runtime: ResourceRuntime,
  subject: PolicySubject,
): Promise<ResourceAbilities> {
  const { resource } = runtime;
  return evaluateResourceAbilities(policyOf(runtime), subject.user, {
    strict: subject.strict,
    softDeletes: resource.softDeletes !== undefined,
    exportable: runtime.export !== undefined && runtime.controller,
    headerActions: customActionNames(resource, 'header'),
    bulkActions: customActionNames(resource, 'bulk'),
    isActionVisible: actionVisibility(resource, undefined),
  });
}

/**
 * Abilities on one record (`$abilities`, docs/protocol.md §12.4): the policy combined with the
 * record's trash state (§18.5), so they say what the server would answer: in the trash `update`,
 * `delete` and row actions are `false`; active, `restore` and `forceDelete` are `false`.
 */
export function recordAbilities(
  runtime: ResourceRuntime,
  subject: PolicySubject,
  record: JsonRecord,
  options: { readonly resourceAbilities: ResourceAbilities; readonly fields: boolean },
): Promise<RecordAbilities> {
  const { resource } = runtime;
  return evaluateRecordAbilities(policyOf(runtime), subject.user, record as never, {
    strict: subject.strict,
    softDeletes: resource.softDeletes !== undefined,
    trashed: isTrashedRecord(resource, record),
    actions: customActionNames(resource, 'row'),
    resourceAbilities: options.resourceAbilities,
    isActionVisible: actionVisibility(resource, record),
    fields: options.fields,
  });
}

/** The record with its abilities, as a response carries it. Never mutates the record hooks saw. */
export function withAbilities(record: JsonRecord, abilities: RecordAbilities): JsonRecord {
  return { ...record, [ABILITIES_KEY]: abilities };
}

/**
 * Drops from a write body every key the field policy denies (`field.<name>`, opt-in: only the
 * fields listed in `policy.fields`), before validation: on create the field gets its schema
 * default, on update it keeps its stored value (docs/protocol.md §14.2, step 2). WP2.4 folds this
 * into `applyFormRules` (`canWriteField`).
 */
export async function dropDeniedFields(
  runtime: ResourceRuntime,
  subject: PolicySubject,
  body: unknown,
  record?: JsonRecord,
): Promise<unknown> {
  const fields = policyOf(runtime)?.fields as Readonly<Record<string, unknown>> | undefined;
  if (!fields || !isPlainObject(body)) return body;
  let result: Row | undefined;
  for (const name of Object.keys(fields)) {
    if (typeof fields[name] !== 'function' || !Object.hasOwn(body, name)) continue;
    if (await can(runtime, subject, `field.${name}`, record)) continue;
    result ??= { ...body };
    delete result[name];
  }
  return result ?? body;
}

function isPlainObject(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const POLICY_METHODS: ReadonlySet<string> = new Set([
  'before',
  'viewAny',
  'view',
  'create',
  'update',
  'delete',
  'deleteAny',
  'restore',
  'restoreAny',
  'forceDelete',
  'forceDeleteAny',
  'export',
]);

/**
 * Startup checks of a resource's policy (collected into the module's `ResourceDefinitionError`): a
 * typo (`deleteany`, an action or field that does not exist, a bulk `{ any }` without `record`)
 * would otherwise deny or allow in silence.
 */
export function checkPolicy(resource: AnyResource, policy: unknown): string[] {
  if (policy === undefined) return [];
  if (!isPlainObject(policy)) return ['policy must be an object'];
  const issues: string[] = [];
  const actions = resource.actions as Readonly<Record<string, AnyActionDefinition>>;
  for (const key of Object.keys(policy)) {
    const value = policy[key];
    if (key === 'actions') {
      if (value === undefined) continue;
      if (!isPlainObject(value)) {
        issues.push('policy.actions must be an object');
        continue;
      }
      for (const [name, rule] of Object.entries(value)) {
        const definition = Object.hasOwn(actions, name) ? actions[name] : undefined;
        if (!definition) {
          issues.push(`policy.actions.${name}: the resource has no custom action "${name}"`);
        } else if (typeof rule === 'function' || rule === undefined) {
          // A user-only (header, bulk) or record (row) rule.
        } else if (definition.kind !== 'bulk') {
          issues.push(`policy.actions.${name} must be a function (${definition.kind} action)`);
        } else if (
          !isPlainObject(rule) ||
          typeof rule.any !== 'function' ||
          typeof rule.record !== 'function'
        ) {
          issues.push(
            `policy.actions.${name} must be a function or { any(user), record(user, record) }`,
          );
        }
      }
    } else if (key === 'fields') {
      if (value === undefined) continue;
      if (!isPlainObject(value)) {
        issues.push('policy.fields must be an object');
        continue;
      }
      const writable = inputKeys(resource);
      for (const [name, rule] of Object.entries(value)) {
        if (writable && !writable.has(name)) {
          issues.push(`policy.fields.${name}: "${name}" is not a field of the resource's input`);
        } else if (rule !== undefined && typeof rule !== 'function') {
          issues.push(`policy.fields.${name} must be a function`);
        }
      }
    } else if (!POLICY_METHODS.has(key)) {
      issues.push(
        `policy.${key} is not a policy rule (expected ${[...POLICY_METHODS].join(', ')}, actions, fields)`,
      );
    } else if (value !== undefined && typeof value !== 'function') {
      issues.push(`policy.${key} must be a function`);
    }
  }
  return issues;
}

/** Keys of `input` and `update` (object schemas), or `undefined` when they cannot be listed. */
function inputKeys(resource: AnyResource): Set<string> | undefined {
  const keys = new Set<string>();
  for (const schema of [resource.input, resource.update] as unknown[]) {
    const shape = (schema as { shape?: unknown } | undefined)?.shape;
    if (!isPlainObject(shape)) return undefined;
    for (const key of Object.keys(shape)) keys.add(key);
  }
  return keys;
}
