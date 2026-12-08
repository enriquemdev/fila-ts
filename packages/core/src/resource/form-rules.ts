/**
 * The form-rule engine (WP2.0, docs/protocol.md §14): evaluates the reactive props of a form
 * (`visible`, `disabled`, `required`, `options`, layout `visible`) for some values, **the same way
 * in the browser and on the server**. The client renders `resolveFormState`; the server runs
 * `applyFormRules` on every create, update and action before validating the body (since WP2.4), so
 * no rule is "visual only":
 *
 * - a field that is hidden (itself or a container), disabled, or denied by the field policy is
 *   **not writable**: its key is dropped from the body (update keeps the stored value, create gets
 *   the input schema's default);
 * - a writable `required` field with an empty value (`undefined`, `null`, `''`, `[]`) → `Required`;
 * - a writable select with explicit `options` rejects any other value → `Invalid option`.
 *
 * Keys of the input schema without a form field are not touched (the input schema is their only
 * rule, as in Fase 1). Closures are pure and synchronous; one that throws **fails closed**
 * (hidden, disabled, required, no options).
 */
import type { z } from 'zod';
import type { Ability } from '../policy/abilities.ts';
import { addFieldError, type FieldErrors } from '../protocol/errors.ts';
import {
  type Dynamic,
  type FormContext,
  type FormOperation,
  type FormRootNode,
  walkSchema,
} from './schema.ts';
import type { AnyValues, FormField, ObjectSchema, SelectOption } from './types.ts';

/** What the rules are evaluated against. */
export interface FormRuleInput {
  readonly operation: FormOperation;
  /**
   * Current values, before validation. Client: the live form state. Server: the raw body, merged
   * over the stored record on `edit` (a PATCH that omits a key keeps the stored value, so the rules
   * must see it).
   */
  readonly values: AnyValues;
  /** The stored record (`edit`, row actions). */
  readonly record?: AnyValues | undefined;
  /**
   * Input schema (`resource.input` on `create`, `action.form` on `action`). When provided for
   * `create` or `action`, its `.default()` / `.prefault()` values fill missing or `undefined` keys
   * in `values` so reactive `visible`, `required` and `options` cannot be bypassed by omitting a
   * field with a schema default.
   */
  readonly schema?: ObjectSchema | undefined;
  /** Abilities of the user (on the record, or on the resource). Default: every check fails. */
  readonly can?: (ability: Ability) => boolean;
  /** Field policy (`ResourcePolicy.fields`, evaluated beforehand). Default: every field writable. */
  readonly canWriteField?: (name: string) => boolean;
}

/** The evaluated state of one field. */
export interface FieldState {
  readonly name: string;
  /** The field and every container around it are visible. */
  readonly visible: boolean;
  /** `disabled` is true, or the field policy denies writing it. */
  readonly disabled: boolean;
  readonly required: boolean;
  /** Evaluated explicit options of a select (`undefined`: none declared). */
  readonly options: readonly SelectOption[] | undefined;
  /** Visible, enabled and allowed by the field policy: the only fields a write may set. */
  readonly writable: boolean;
}

/** Anything with form fields as leaves (a resource form, an action modal). */
export type FormRuleNodes = readonly FormRootNode<FormField, FormContext<AnyValues, AnyValues>>[];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function copyOwnRecord(value: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  if (!isPlainRecord(value)) return copy;
  for (const key of Object.keys(value)) {
    setOwn(copy, key, value[key]);
  }
  return copy;
}

interface ZodDefLike {
  readonly type: string;
  readonly innerType?: z.core.$ZodType;
  readonly in?: z.core.$ZodType;
  readonly defaultValue?: unknown;
}

/**
 * The `.default()` / `.prefault()` value of a field schema, read from its definition (through
 * `optional`, `nullable`, `readonly` and the input side of a pipe): the **input** value the rules
 * compare against, never the output of a transform, and never a `.catch()` fallback. A default
 * given as a function is called (so it may differ between client and server: keep rule-relevant
 * defaults static).
 */
function schemaDefault(schema: z.core.$ZodType | undefined): { found: boolean; value?: unknown } {
  let current = schema;
  for (let guard = 0; guard < 16 && current; guard++) {
    const def = current._zod?.def as unknown as ZodDefLike | undefined;
    if (!def) break;
    if (def.type === 'default' || def.type === 'prefault') {
      return { found: true, value: def.defaultValue };
    }
    if (def.type === 'optional' || def.type === 'nullable' || def.type === 'readonly') {
      current = def.innerType;
      continue;
    }
    if (def.type === 'pipe') {
      current = def.in;
      continue;
    }
    break;
  }
  return { found: false };
}

/** `.default()` / `.prefault()` values of an input schema's keys (for missing keys). */
function extractSchemaDefaults(schema: ObjectSchema | undefined): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!schema || typeof schema !== 'object' || !('shape' in schema)) return defaults;
  for (const [key, fieldSchema] of Object.entries(schema.shape)) {
    try {
      const { found, value } = schemaDefault(fieldSchema as z.core.$ZodType);
      if (found && value !== undefined) setOwn(defaults, key, value);
    } catch {
      // A default function that throws: no default; schema validation reports the error.
    }
  }
  return defaults;
}

/**
 * The keys a write schema accepts (`resource.input` on create, `resource.update` on edit), or
 * `undefined` when it is not a plain object schema or accepts unknown keys (`z.looseObject`, a
 * `catchall`). The server evaluates the form rules only on these keys (docs/protocol.md §14.2,
 * WP2.4 review F2): a key the schema would strip afterwards is a field that is never writable, so a
 * closure must never read a forged value for it.
 */
export function writeSchemaKeys(schema: unknown): ReadonlySet<string> | undefined {
  if (typeof schema !== 'object' || schema === null || !('shape' in schema)) return undefined;
  const shape = (schema as { shape: unknown }).shape;
  if (!isPlainRecord(shape)) return undefined;
  const catchall = (
    schema as { _zod?: { def?: { catchall?: { _zod?: { def?: { type?: string } } } } } }
  )._zod?.def?.catchall;
  if (catchall !== undefined && catchall._zod?.def?.type !== 'never') return undefined;
  return new Set(Object.keys(shape));
}

function sanitizeOptions(evaluated: unknown): readonly SelectOption[] {
  if (!Array.isArray(evaluated)) return [];
  return evaluated.filter(
    (option): option is SelectOption =>
      typeof option === 'object' && option !== null && Object.hasOwn(option, 'value'),
  );
}

function evaluate<T>(
  value: Dynamic<T, FormContext<AnyValues, AnyValues>> | undefined,
  context: FormContext<AnyValues, AnyValues>,
  fallback: T,
  failed: T,
): T {
  if (value === undefined) return fallback;
  if (typeof value !== 'function') return value;
  try {
    return (value as (context: FormContext<AnyValues, AnyValues>) => T)(context);
  } catch {
    return failed;
  }
}

/** The context the closures receive. */
export function formContext(input: FormRuleInput): FormContext<AnyValues, AnyValues> {
  const values = isPlainRecord(input.values) ? input.values : {};
  return Object.freeze({
    operation: input.operation,
    get: (name: string) => (Object.hasOwn(values, name) ? values[name] : undefined),
    record: input.record,
    can: (ability: Ability) => {
      try {
        return input.can?.(ability) === true;
      } catch {
        return false;
      }
    },
  });
}

/** Evaluates every field of a form, in document order. */
export function evaluateFormState(nodes: FormRuleNodes, input: FormRuleInput): FieldState[] {
  let effectiveValues = input.values;
  if (input.operation !== 'edit' && input.schema !== undefined) {
    const defaults = extractSchemaDefaults(input.schema);
    if (Object.keys(defaults).length > 0) {
      const merged = copyOwnRecord(input.values);
      for (const key of Object.keys(defaults)) {
        if (!Object.hasOwn(merged, key) || merged[key] === undefined) {
          setOwn(merged, key, defaults[key]);
        }
      }
      effectiveValues = merged;
    }
  }
  const context = formContext({ ...input, values: effectiveValues });
  return walkSchema(nodes).map(({ leaf: field, containers }) => {
    const containersVisible = containers.every(
      (container) => evaluate(container.visible, context, true, false) === true,
    );
    const visible = containersVisible && evaluate(field.visible, context, true, false) === true;
    let policyAllows = true;
    try {
      policyAllows = input.canWriteField?.(field.name) ?? true;
    } catch {
      policyAllows = false;
    }
    const disabled =
      evaluate(field.disabled, context, false, true) === true || policyAllows !== true;
    const required = evaluate(field.required, context, false, true) === true;
    let options: readonly SelectOption[] | undefined;
    if (field.type === 'select' && field.options !== undefined) {
      options = sanitizeOptions(evaluate(field.options, context, [], []));
    }
    return Object.freeze({
      name: field.name,
      visible,
      disabled,
      required,
      options,
      writable: visible && !disabled,
    });
  });
}

/** Empty for `required` (same rule as the form: nothing chosen or typed). */
export function isEmptyFormValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

export const REQUIRED_MESSAGE = 'Required';
export const INVALID_OPTION_MESSAGE = 'Invalid option';

export interface FormRulesResult {
  /** The body without the keys of non-writable fields (what the input schema validates next). */
  readonly data: Record<string, unknown>;
  /** `Required` / `Invalid option` errors by field (empty when none). */
  readonly errors: FieldErrors;
  /** Keys dropped from the body (non-writable fields that were sent). */
  readonly dropped: readonly string[];
  readonly fields: readonly FieldState[];
}

/**
 * Applies the form rules to a request body (docs/protocol.md §14.2).
 *
 * The rules are evaluated to a fixed point over the **blocked set** (the fields that are not
 * writable), never over values that were already thrown away:
 *
 * 1. `blocked₀ = ∅`; each pass builds the effective values from the request values (with the
 *    schema defaults on `create`/`action`) and reverts every field of `blocked_k` (`record[name]` on
 *    `edit`; schema default or absent on `create`/`action`), then evaluates every field:
 *    `blocked_{k+1}` = the fields that are not writable. A field that becomes writable again gets
 *    its request value back.
 * 2. It stops when `blocked_{k+1} = blocked_k` (a fixed point of the values sent).
 * 3. When the sets cycle (A hides B and B hides A) or the pass cap (`2·fields + 2`) is reached, it
 *    **fails closed**: the union of the sets of the cycle (or of every pass) is blocked, then grown
 *    until no field outside it is non-writable, and every field of it is reported non-writable.
 *
 * Invariants: every field reported `writable` whose key the body sent keeps it in `data`; every key
 * dropped from `data` belongs to a field reported non-writable.
 *
 * `required` and the options (computed ones always; static ones when the key was sent or a schema
 * default was applied) are checked on the final effective values, so omitting a key bypasses
 * nothing (a PATCH keeps the stored value).
 */
export function applyFormRules(
  nodes: FormRuleNodes,
  body: AnyValues,
  input: FormRuleInput,
): FormRulesResult {
  const record = isPlainRecord(input.record) ? input.record : undefined;
  const schemaDefaults = input.operation === 'edit' ? {} : extractSchemaDefaults(input.schema);
  const baseValues = copyOwnRecord(input.values);
  const appliedDefaults = new Set<string>();
  if (input.operation !== 'edit') {
    for (const key of Object.keys(schemaDefaults)) {
      if (!Object.hasOwn(baseValues, key) || baseValues[key] === undefined) {
        setOwn(baseValues, key, schemaDefaults[key]);
        appliedDefaults.add(key);
      }
    }
  }

  const leaves = walkSchema(nodes);
  const names = leaves.map(({ leaf }) => leaf.name);
  const dynamicOptionsFields = new Set<string>();
  for (const { leaf } of leaves) {
    if (leaf.type === 'select' && typeof leaf.options === 'function') {
      dynamicOptionsFields.add(leaf.name);
    }
  }

  /** The request values with the fields of `blocked` reverted to their fixed fallback. */
  const effectiveFor = (blocked: ReadonlySet<string>): Record<string, unknown> => {
    const values = copyOwnRecord(baseValues);
    for (const name of blocked) {
      if (input.operation === 'edit') {
        if (record && Object.hasOwn(record, name)) setOwn(values, name, record[name]);
        else delete values[name];
      } else if (Object.hasOwn(schemaDefaults, name)) {
        setOwn(values, name, schemaDefaults[name]);
      } else {
        delete values[name];
      }
    }
    return values;
  };
  const evaluateWith = (blocked: ReadonlySet<string>) => {
    const values = effectiveFor(blocked);
    const fields = evaluateFormState(nodes, { ...input, values, schema: undefined });
    return { values, fields };
  };
  const nonWritable = (fields: readonly FieldState[]): Set<string> =>
    new Set(fields.filter((field) => !field.writable).map((field) => field.name));
  // Canonical key of a set (document order), to detect a cycle.
  const keyOf = (blocked: ReadonlySet<string>): string =>
    names.filter((name) => blocked.has(name)).join('\u0000');

  let blocked: Set<string> = new Set();
  let state = evaluateWith(blocked);
  let next = nonWritable(state.fields);
  const history: Set<string>[] = [blocked];
  const seen = new Map<string, number>([[keyOf(blocked), 0]]);
  // Without a cycle each set is new, so the sets can repeat only after a cycle. The cap bounds the
  // work for pathological rules; reaching it fails closed like a cycle.
  const maxPasses = 2 * leaves.length + 2;
  let failClosed: Set<string> | undefined;
  for (let pass = 1; ; pass++) {
    const nextKey = keyOf(next);
    if (nextKey === keyOf(blocked)) break; // fixed point: `state` was evaluated with `next`
    const previous = seen.get(nextKey);
    if (previous !== undefined || pass >= maxPasses) {
      // A cycle (or no convergence): block the union of the sets that keep alternating.
      failClosed = new Set();
      for (const set of history.slice(previous ?? 0)) for (const name of set) failClosed.add(name);
      for (const name of next) failClosed.add(name);
      break;
    }
    blocked = next;
    history.push(blocked);
    seen.set(nextKey, pass);
    state = evaluateWith(blocked);
    next = nonWritable(state.fields);
  }

  let fields: readonly FieldState[] = state.fields;
  let effectiveValues = state.values;
  if (failClosed !== undefined) {
    // Grow the union until no field outside it is non-writable (monotone: at most `fields` passes),
    // then report every field of it as non-writable, so the returned state is coherent.
    blocked = failClosed;
    for (;;) {
      state = evaluateWith(blocked);
      let grew = false;
      for (const field of state.fields) {
        if (!field.writable && !blocked.has(field.name)) {
          blocked.add(field.name);
          grew = true;
        }
      }
      if (!grew) break;
    }
    effectiveValues = state.values;
    fields = state.fields.map((field) =>
      blocked.has(field.name) && field.writable
        ? Object.freeze({ ...field, disabled: true, writable: false })
        : field,
    );
  }

  const data = copyOwnRecord(body);
  const dropped: string[] = [];
  for (const name of names) {
    if (!blocked.has(name) || !Object.hasOwn(data, name)) continue;
    delete data[name];
    dropped.push(name);
  }
  const errors: FieldErrors = {};
  for (const field of fields) {
    if (!field.writable) continue;
    const value = Object.hasOwn(effectiveValues, field.name)
      ? effectiveValues[field.name]
      : undefined;
    if (field.required && isEmptyFormValue(value)) {
      addFieldError(errors, field.name, REQUIRED_MESSAGE);
      continue;
    }
    const shouldCheckOptions =
      Object.hasOwn(data, field.name) ||
      dynamicOptionsFields.has(field.name) ||
      appliedDefaults.has(field.name);
    if (
      field.options !== undefined &&
      shouldCheckOptions &&
      !isEmptyFormValue(value) &&
      !field.options.some((option) => option.value === value)
    ) {
      addFieldError(errors, field.name, INVALID_OPTION_MESSAGE);
    }
  }
  return Object.freeze({ data, errors, dropped: Object.freeze(dropped), fields });
}

/**
 * The field states a client renders: the same fixed point as `applyFormRules` (a value that is not
 * writable never counts for its dependents), so the form never shows a field the server would drop.
 * Prefer it over `evaluateFormState`, which evaluates one pass over the raw values.
 */
export function resolveFormState(
  nodes: FormRuleNodes,
  input: FormRuleInput,
): readonly FieldState[] {
  return applyFormRules(nodes, isPlainRecord(input.values) ? input.values : {}, input).fields;
}
