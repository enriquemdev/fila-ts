/**
 * Client-side evaluation of schema visibility and fixed-point form state (`resolveFormState`).
 *
 * Forms MUST evaluate closures through `resolveClientFormState`, which delegates to `@fila-ts/core`'s
 * `resolveFormState` (same bounded fixed point as server `applyFormRules`, docs/protocol.md §14.2)
 * and builds the matching fixed-point `FormContext` so layout containers (`section`, `grid`,
 * `fieldset`, `tabs`, `tab`, `step`) see the exact same effective values as leaves.
 */
import {
  type AnyValues,
  type Dynamic,
  type FieldState,
  type FormContext,
  type FormRuleInput,
  type FormRuleNodes,
  formContext,
  resolveFormState,
} from '@fila-ts/core';
import type { z } from 'zod';

/** Evaluates a `Dynamic<boolean, C>` `visible` prop, failing closed on exceptions (protocol §14.3). */
export function evaluateVisible<C>(visible: Dynamic<boolean, C> | undefined, context: C): boolean {
  if (visible === undefined) return true;
  if (typeof visible !== 'function') return visible === true;
  try {
    return (visible as (ctx: C) => boolean)(context) === true;
  } catch {
    return false;
  }
}

export interface ResolvedClientFormState {
  readonly fields: readonly FieldState[];
  readonly byName: ReadonlyMap<string, FieldState>;
  /** Fixed-point `FormContext` with non-writable fields reverted to their fallback values. */
  readonly context: FormContext<AnyValues, AnyValues>;
}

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

function extractSchemaDefaults(schema: FormRuleInput['schema']): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!schema || typeof schema !== 'object' || !('shape' in schema)) return defaults;
  for (const [key, fieldSchema] of Object.entries(schema.shape)) {
    try {
      const parsed = (fieldSchema as z.ZodType).safeParse(undefined);
      if (parsed.success && parsed.data !== undefined) {
        setOwn(defaults, key, parsed.data);
      }
    } catch {
      // Ignore throwing defaults; validation reports them.
    }
  }
  return defaults;
}

/**
 * Evaluates form fields with `@fila-ts/core`'s `resolveFormState` (bounded fixed point, never
 * `evaluateFormState`) and derives the fixed-point `FormContext` for layout containers.
 */
export function resolveClientFormState(
  nodes: FormRuleNodes,
  input: FormRuleInput,
): ResolvedClientFormState {
  const fields = resolveFormState(nodes, input);
  const byName = new Map<string, FieldState>();
  for (const field of fields) {
    byName.set(field.name, field);
  }

  const effectiveValues: Record<string, unknown> = {};
  if (isPlainRecord(input.values)) {
    for (const key of Object.keys(input.values)) {
      setOwn(effectiveValues, key, input.values[key]);
    }
  }

  const record = isPlainRecord(input.record) ? input.record : undefined;
  const schemaDefaults = input.operation === 'edit' ? {} : extractSchemaDefaults(input.schema);

  if (input.operation !== 'edit') {
    for (const key of Object.keys(schemaDefaults)) {
      if (!Object.hasOwn(effectiveValues, key) || effectiveValues[key] === undefined) {
        setOwn(effectiveValues, key, schemaDefaults[key]);
      }
    }
  }

  for (const field of fields) {
    if (field.writable) continue;
    if (input.operation === 'edit') {
      if (record && Object.hasOwn(record, field.name)) {
        setOwn(effectiveValues, field.name, record[field.name]);
      } else {
        delete effectiveValues[field.name];
      }
    } else if (Object.hasOwn(schemaDefaults, field.name)) {
      setOwn(effectiveValues, field.name, schemaDefaults[field.name]);
    } else {
      delete effectiveValues[field.name];
    }
  }

  const context = formContext({ ...input, values: effectiveValues, schema: undefined });
  return { fields, byName, context };
}
