/**
 * The react-hook-form resolver of a form with reactive rules (docs/protocol.md §14.2), shared by
 * `ResourceForm` and the action modal so both validate like the server (WP2.4 review F3):
 *
 * 1. the field states at the fixed point (`resolveClientFormState`) on the values the server will
 *    see (`{ ...record, ...values }` on edit);
 * 2. zod on the writable keys only: a field that is not writable (hidden, disabled, denied) is left
 *    out of the submitted values and its errors are dropped, so a stale value in a hidden field never
 *    blocks the form without a visible error (WP2.3 review I3);
 * 3. `Required` and `Invalid option` on the writable fields, as the server checks them (computed
 *    options always; static options on create and actions, and on edit only once the value differs
 *    from the stored one).
 *
 * Wizard steps (`trigger`) and re-validation on change go through it too. Platform-neutral apart
 * from the react-hook-form types.
 */
import {
  type Ability,
  type AnyValues,
  type FormOperation,
  type FormRuleNodes,
  flattenSchema,
  INVALID_OPTION_MESSAGE,
  isEmptyFormValue,
  type ObjectSchema,
  REQUIRED_MESSAGE,
  writeSchemaKeys,
} from '@fila-ts/core';
import { zodResolver } from '@hookform/resolvers/zod';
import type { FieldError, FieldErrors, Resolver } from 'react-hook-form';
import { type ResolvedClientFormState, resolveClientFormState } from '../schema/form-state.ts';
import type { FormValues } from './form-values.ts';
import { NO_PASSWORDS, type PasswordPlan, preparePasswordValues } from './password-values.ts';

/** What the rules read at validation time (refs: a resolver keeps its identity). */
export interface FormRulesSnapshot {
  /** The stored record (edit, row actions). On edit the rules see `{ ...record, ...values }`. */
  readonly record: AnyValues | undefined;
  readonly can: (ability: Ability) => boolean;
  readonly canWriteField?: ((name: string) => boolean) | undefined;
  /** The loaded record as form values (edit): static `options` are only re-checked on a change. */
  readonly serverValues?: FormValues | undefined;
}

export interface FormRulesResolverOptions {
  readonly nodes: FormRuleNodes;
  readonly operation: FormOperation;
  /** The schema the writable values are validated with (`input`, `update`, `action.form`). */
  readonly schema: ObjectSchema;
  /** Its `.default()` values count for the rules (`input` on create, `action.form`). */
  readonly defaultsSchema?: ObjectSchema | undefined;
  readonly read: () => FormRulesSnapshot;
  /**
   * Password fields and confirmations (docs/protocol.md §19.2): empty passwords are not sent,
   * confirmations are checked and sent only to a server that checks them.
   */
  readonly passwords?: PasswordPlan | undefined;
}

/** Top-level field of an error path (`items.0.price` → `items`). */
export function rootField(path: string): string {
  return path.split('.')[0] ?? path;
}

/**
 * `canWriteField` of a form's rules: the field policy and, on edit, only the fields of the update
 * schema (a form field outside `update` is disabled in the UI and not writable on the server,
 * WP2.4 review F2).
 */
export function formCanWriteField(
  operation: FormOperation,
  updateSchema: unknown,
  canWriteField: ((name: string) => boolean) | undefined,
): (name: string) => boolean {
  const updatable = operation === 'edit' ? writeSchemaKeys(updateSchema) : undefined;
  return (name) =>
    (canWriteField === undefined || canWriteField(name)) &&
    (updatable === undefined || updatable.has(name));
}

/** The field states a resolver validates against (exported for tests and the renderers). */
export function resolveRulesState(
  options: Pick<FormRulesResolverOptions, 'nodes' | 'operation' | 'defaultsSchema'>,
  snapshot: FormRulesSnapshot,
  values: FormValues,
): ResolvedClientFormState {
  const ruleValues =
    options.operation === 'edit' && snapshot.record ? { ...snapshot.record, ...values } : values;
  return resolveClientFormState(options.nodes, {
    operation: options.operation,
    values: ruleValues,
    record: snapshot.record,
    schema: options.operation === 'edit' ? undefined : options.defaultsSchema,
    can: snapshot.can,
    canWriteField: snapshot.canWriteField,
  });
}

export function createFormRulesResolver(options: FormRulesResolverOptions): Resolver<FormValues> {
  // Zod 4 `ObjectSchema` satisfies `@hookform/resolvers/zod` at runtime; cast bridges generic variance.
  // `raw: true` validates without double-applying non-idempotent zod transforms on client + server.
  const validate = zodResolver(options.schema as never, undefined, {
    raw: true,
  }) as unknown as Resolver<FormValues>;
  const leaves = new Map(flattenSchema(options.nodes).map((leaf) => [leaf.name, leaf]));
  return async (values, context, resolverOptions) => {
    const snapshot = options.read();
    const state = resolveRulesState(options, snapshot, values);
    const blocked = new Set(
      state.fields.filter((field) => !field.writable).map((field) => field.name),
    );
    const writable: FormValues = {};
    for (const key of Object.keys(values)) {
      if (!blocked.has(key)) writable[key] = values[key];
    }
    const prepared = preparePasswordValues(writable, options.passwords ?? NO_PASSWORDS, blocked);
    const submitted = prepared.values;
    const result = await validate(submitted, context, resolverOptions);
    const errors: Record<string, unknown> = {};
    for (const [path, error] of Object.entries(result.errors)) {
      if (!blocked.has(rootField(path))) errors[path] = error;
    }
    for (const [key, message] of Object.entries(prepared.errors)) {
      errors[key] ??= { type: 'validate', message } satisfies FieldError;
    }
    for (const field of state.fields) {
      if (!field.writable || errors[field.name] !== undefined) continue;
      const value = values[field.name];
      if (field.required && isEmptyFormValue(value)) {
        errors[field.name] = { type: 'required', message: REQUIRED_MESSAGE } satisfies FieldError;
        continue;
      }
      // Like the server: computed options always; static ones on create/action, or once changed.
      const leaf = leaves.get(field.name);
      const checkOptions =
        options.operation !== 'edit' ||
        (leaf?.type === 'select' && typeof leaf.options === 'function') ||
        !Object.is(value, snapshot.serverValues?.[field.name]);
      if (
        field.options !== undefined &&
        checkOptions &&
        !isEmptyFormValue(value) &&
        !field.options.some((option) => option.value === value)
      ) {
        errors[field.name] = {
          type: 'validate',
          message: INVALID_OPTION_MESSAGE,
        } satisfies FieldError;
      }
    }
    if (Object.keys(errors).length > 0) {
      return { values: {}, errors: errors as FieldErrors<FormValues> };
    }
    return { values: submitted, errors: {} };
  };
}
