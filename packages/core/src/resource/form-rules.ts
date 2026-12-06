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
import type { Ability } from '../policy/abilities.ts';
import { addFieldError, type FieldErrors } from '../protocol/errors.ts';
import {
  type Dynamic,
  type FormContext,
  type FormOperation,
  type FormRootNode,
  walkSchema,
} from './schema.ts';
import type { AnyValues, FormField, SelectOption } from './types.ts';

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
  const values = input.values;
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
  const context = formContext(input);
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
      const evaluated = evaluate(field.options, context, [], []);
      options = Array.isArray(evaluated) ? evaluated : [];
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
 * Applies the form rules to a request body (docs/protocol.md §14.2). `input.values` must be the
 * body merged over the stored record on `edit` (`{ ...record, ...body }`), the body otherwise.
 * The caller validates `data` with the input/update schema afterwards and merges both error sets.
 */
export function applyFormRules(
  nodes: FormRuleNodes,
  body: AnyValues,
  input: FormRuleInput,
): FormRulesResult {
  const fields = evaluateFormState(nodes, input);
  const data: Record<string, unknown> = { ...body };
  const errors: FieldErrors = {};
  const dropped: string[] = [];
  for (const field of fields) {
    if (!field.writable) {
      if (Object.hasOwn(data, field.name)) {
        delete data[field.name];
        dropped.push(field.name);
      }
      continue;
    }
    const value = Object.hasOwn(input.values, field.name) ? input.values[field.name] : undefined;
    if (field.required && isEmptyFormValue(value)) {
      addFieldError(errors, field.name, REQUIRED_MESSAGE);
      continue;
    }
    if (
      field.options !== undefined &&
      Object.hasOwn(body, field.name) &&
      !isEmptyFormValue(body[field.name]) &&
      !field.options.some((option) => option.value === body[field.name])
    ) {
      addFieldError(errors, field.name, INVALID_OPTION_MESSAGE);
    }
  }
  return Object.freeze({ data, errors, dropped: Object.freeze(dropped), fields });
}
