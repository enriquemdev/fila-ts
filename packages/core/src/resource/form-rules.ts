/**
 * The form-rule engine (WP2.0, docs/protocol.md §14): evaluates the reactive props of a form
 * (`visible`, `disabled`, `required`, `options`, layout `visible`) for some values, **the same way
 * in the browser and on the server**. The client uses `evaluateFormState` to render; the server
 * uses `applyFormRules` on every create, update and action before validating the body. Once WP2.4
 * wires it in (until then the props are visual only, Gate F1 I5), no rule is "visual only":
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

const MAX_FIXED_POINT_PASSES = 16;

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

/** Static/dynamic `.default()` / `.prefault()` values of an input schema (for missing keys). */
function extractSchemaDefaults(schema: ObjectSchema | undefined): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!schema || typeof schema !== 'object' || !('shape' in schema)) return defaults;
  for (const [key, fieldSchema] of Object.entries(schema.shape)) {
    try {
      const parsed = (fieldSchema as z.ZodType).safeParse(undefined);
      if (parsed.success && parsed.data !== undefined) {
        setOwn(defaults, key, parsed.data);
      }
    } catch {
      // Ignore schemas whose default throws; schema validation will report the error.
    }
  }
  return defaults;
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
 * Applies the form rules to a request body (docs/protocol.md §14.2):
 * - Evaluates to a bounded fixed point: any non-writable field present in `body` is dropped from
 *   `data` and reverted in `effectiveValues` (`record[name]` on `edit`; schema default or absent on
 *   `create`/`action`) before re-evaluating dependent rules. If the rules fail to converge, unstable
 *   fields fail closed (marked non-writable and dropped).
 * - Incorporates schema `.default()` / `.prefault()` values on `create`/`action` when `input.schema`
 *   is provided so omitting a defaulted field cannot bypass `visible`/`required`/`options`.
 * - Validates `required` and dynamic `options` against the resulting `effectiveValues` (so a PATCH
 *   cannot bypass dynamic `options` by omitting the select field).
 */
export function applyFormRules(
  nodes: FormRuleNodes,
  body: AnyValues,
  input: FormRuleInput,
): FormRulesResult {
  const data = copyOwnRecord(body);
  const record = isPlainRecord(input.record) ? input.record : undefined;
  const schemaDefaults = input.operation === 'edit' ? {} : extractSchemaDefaults(input.schema);
  const effectiveValues = copyOwnRecord(input.values);
  const appliedDefaults = new Set<string>();
  if (input.operation !== 'edit') {
    for (const key of Object.keys(schemaDefaults)) {
      if (!Object.hasOwn(effectiveValues, key) || effectiveValues[key] === undefined) {
        setOwn(effectiveValues, key, schemaDefaults[key]);
        appliedDefaults.add(key);
      }
    }
  }

  const leaves = walkSchema(nodes);
  const dynamicOptionsFields = new Set<string>();
  for (const { leaf } of leaves) {
    if (leaf.type === 'select' && typeof leaf.options === 'function') {
      dynamicOptionsFields.add(leaf.name);
    }
  }

  const maxPasses = Math.max(1, Math.min(leaves.length + 1, MAX_FIXED_POINT_PASSES));
  const droppedSet = new Set<string>();
  const dropped: string[] = [];
  let fields: FieldState[] = [];
  let prevWritable: Map<string, boolean> | undefined;
  let converged = false;

  const dropKey = (name: string): boolean => {
    if (!Object.hasOwn(data, name)) return false;
    delete data[name];
    if (!droppedSet.has(name)) {
      droppedSet.add(name);
      dropped.push(name);
    }
    return true;
  };

  for (let pass = 0; pass < maxPasses; pass++) {
    prevWritable =
      fields.length > 0 ? new Map(fields.map((field) => [field.name, field.writable])) : undefined;
    fields = evaluateFormState(nodes, {
      ...input,
      values: effectiveValues,
      schema: undefined,
    });
    let changed = false;
    for (const field of fields) {
      if (field.writable) continue;
      if (dropKey(field.name)) changed = true;
      if (input.operation === 'edit') {
        if (record && Object.hasOwn(record, field.name)) {
          const stored = record[field.name];
          if (
            !Object.hasOwn(effectiveValues, field.name) ||
            !Object.is(effectiveValues[field.name], stored)
          ) {
            setOwn(effectiveValues, field.name, stored);
            changed = true;
          }
        } else if (Object.hasOwn(effectiveValues, field.name)) {
          delete effectiveValues[field.name];
          changed = true;
        }
      } else if (Object.hasOwn(schemaDefaults, field.name)) {
        const fallback = schemaDefaults[field.name];
        if (
          !Object.hasOwn(effectiveValues, field.name) ||
          !Object.is(effectiveValues[field.name], fallback)
        ) {
          setOwn(effectiveValues, field.name, fallback);
          appliedDefaults.add(field.name);
          changed = true;
        }
      } else if (Object.hasOwn(effectiveValues, field.name)) {
        delete effectiveValues[field.name];
        changed = true;
      }
    }
    if (!changed) {
      converged = true;
      break;
    }
  }

  if (!converged) {
    // Rules failed to converge within the pass bound: fail closed on any remaining unstable field.
    fields = fields.map((field) => {
      const unstable =
        !field.writable ||
        (prevWritable !== undefined && prevWritable.get(field.name) !== field.writable);
      if (!unstable) return field;
      dropKey(field.name);
      return Object.freeze({ ...field, writable: false });
    });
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
