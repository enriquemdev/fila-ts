/**
 * Pure form helpers for `ResourceForm`: default values from the resource's zod schema, record →
 * form normalization, partial PATCH extraction, field metadata and select options. Platform-neutral
 * (no React, no DOM).
 */
import {
  type Ability,
  type AnyResource,
  describeZodField,
  type FieldState,
  type FormField,
  fieldLabel,
  formContext,
  passwordConfirmations,
  type RelationOption,
  type SelectField,
  type SelectOption,
  type ZodFieldInfo,
} from '@fila-ts/core';
import type { z } from 'zod';
import { isDateOnly } from '../ui/date-only.ts';

export type FormValues = Record<string, unknown>;

export interface ResolvedFieldMeta {
  readonly info: ZodFieldInfo;
  readonly label: string;
  readonly hasDefault: boolean;
  readonly defaultValue: unknown;
  /** Whether the field is writable in `PATCH` (`resource.update`). */
  readonly updatable: boolean;
}

interface ZodDefLike {
  readonly type: string;
  readonly innerType?: z.core.$ZodType;
  readonly defaultValue?: unknown;
}

function extractZodDefault(
  schema: z.core.$ZodType | undefined,
): { hasDefault: true; value: unknown } | { hasDefault: false; value: undefined } {
  let current = schema;
  for (let guard = 0; guard < 16 && current; guard++) {
    const def = current._zod.def as unknown as ZodDefLike;
    if (def.type === 'default' || def.type === 'prefault') {
      return { hasDefault: true, value: def.defaultValue };
    }
    if (def.type === 'optional' || def.type === 'nullable' || def.type === 'readonly') {
      current = def.innerType;
      continue;
    }
    break;
  }
  return { hasDefault: false, value: undefined };
}

/** Introspects one form field against `resource.input` and `resource.update`. */
export function resolveFieldMeta(resource: AnyResource, field: FormField): ResolvedFieldMeta {
  const inputShape = resource.input.shape as Record<string, z.core.$ZodType | undefined>;
  const updateShape = resource.update.shape as Record<string, z.core.$ZodType | undefined>;
  const fieldSchema = inputShape[field.name];
  const info: ZodFieldInfo = fieldSchema
    ? describeZodField(fieldSchema)
    : { type: undefined, nullable: false };
  const extracted = extractZodDefault(fieldSchema);
  const defaultLabel =
    field.type === 'belongsTo' ? fieldLabel(field.relation) : fieldLabel(field.name);
  return {
    info,
    label: field.label ?? defaultLabel,
    hasDefault: extracted.hasDefault,
    defaultValue: extracted.value,
    updatable: Object.hasOwn(updateShape, field.name),
  };
}

/**
 * Options of a `select` field: the options the form rules resolved (`state.options`, from
 * `resolveFormState`: static or computed from other fields), explicit static `field.options`, or
 * the input field's enum values. Computed options need `state` (without it, none).
 */
export function resolveSelectOptions(
  resource: AnyResource,
  field: SelectField,
  state?: Pick<FieldState, 'options'>,
): readonly SelectOption[] {
  if (state?.options !== undefined) return state.options;
  if (typeof field.options === 'function') return [];
  if (field.options) return field.options;
  const { info } = resolveFieldMeta(resource, field);
  if (info.values) {
    return info.values.map((value) => ({ value, label: fieldLabel(value) }));
  }
  return [];
}

export interface CreateDefaultValuesOptions {
  /** `can` of the `default` closures (the user's abilities). Default: every check fails. */
  readonly can?: (ability: Ability) => boolean;
  /** Validated foreign-key prefill values from the URL (`?<foreignKey>=<id>`, WP2.5). */
  readonly prefill?: FormValues;
}

/**
 * Reads foreign-key prefill values from URL query parameters (`?<foreignKey>=<id>`,
 * docs/protocol.md §16) for a `create` form. Only `belongsTo` form fields are read, and each value
 * is parsed with the target resource's id codec (malformed or unknown parameters are ignored).
 */
export function readCreatePrefill(
  resource: AnyResource,
  params: URLSearchParams | Readonly<Record<string, unknown>> | undefined,
): FormValues {
  const prefill: FormValues = {};
  if (!params) return prefill;
  const read = (key: string): unknown =>
    params instanceof URLSearchParams
      ? (params.get(key) ?? undefined)
      : Object.hasOwn(params, key)
        ? params[key]
        : undefined;
  for (const field of resource.form.fields) {
    if (field.type !== 'belongsTo') continue;
    const raw = read(field.name);
    if (typeof raw !== 'string' || raw === '') continue;
    const relation = Object.hasOwn(resource.relations, field.relation)
      ? resource.relations[field.relation]
      : undefined;
    if (!relation) continue;
    let target: AnyResource | undefined;
    try {
      target = relation.resource();
    } catch {
      continue;
    }
    const parsed = target.id.parse(raw);
    if (parsed.ok) prefill[field.name] = parsed.value;
  }
  return prefill;
}

/**
 * Initial form values for `create`: validated URL foreign-key prefills (`options.prefill`), else
 * each field's `default` (static, or a closure over the values computed so far, in document order),
 * else the zod `.default()` of `resource.input`, else an empty value for the control. A `default`
 * is UI only (docs/protocol.md §14.3): the server never sees it unless the form sends it. A
 * closure that throws or returns `undefined` keeps the fallback.
 */
export function createDefaultValues(
  resource: AnyResource,
  options: CreateDefaultValuesOptions = {},
): FormValues {
  const values = baseDefaultValues(resource);
  const prefill = options.prefill;
  if (prefill) {
    for (const field of resource.form.fields) {
      if (Object.hasOwn(prefill, field.name) && prefill[field.name] !== undefined) {
        values[field.name] = prefill[field.name];
      }
    }
  }
  const context = formContext({ operation: 'create', values, can: options.can });
  for (const field of resource.form.fields) {
    if (prefill && Object.hasOwn(prefill, field.name) && prefill[field.name] !== undefined) {
      continue;
    }
    // A password is never prefilled, not even by its own `default` (§19.2, review WP2.9 N3).
    if (field.type === 'password') continue;
    const initial: unknown = field.default;
    if (initial === undefined) continue;
    let value: unknown = initial;
    if (typeof initial === 'function') {
      try {
        value = (initial as (ctx: typeof context) => unknown)(context);
      } catch {
        continue;
      }
    }
    if (value !== undefined) values[field.name] = value;
  }
  return values;
}

function baseDefaultValues(resource: AnyResource): FormValues {
  const values: FormValues = {};
  for (const field of resource.form.fields) {
    const meta = resolveFieldMeta(resource, field);
    if (meta.hasDefault && field.type !== 'password') {
      values[field.name] = meta.defaultValue;
      continue;
    }
    switch (field.type) {
      case 'text':
      case 'email':
      case 'textarea':
        values[field.name] = meta.info.nullable ? null : '';
        break;
      case 'number':
        values[field.name] =
          meta.info.numberKind === 'decimal' ? (meta.info.nullable ? null : '') : null;
        break;
      case 'select':
        values[field.name] = meta.info.nullable ? null : '';
        break;
      case 'toggle':
        values[field.name] = false;
        break;
      case 'date':
      case 'datetime':
      case 'belongsTo':
        values[field.name] = null;
        break;
      case 'file':
        values[field.name] = field.multiple ? [] : meta.info.nullable ? null : '';
        break;
      case 'password':
        values[field.name] = '';
        break;
    }
  }
  return withEmptyConfirmations(resource, values);
}

/** Confirmation inputs of `password` fields start empty (docs/protocol.md §19.2). */
function withEmptyConfirmations(resource: AnyResource, values: FormValues): FormValues {
  if (!resource.form.fields.some((field) => field.type === 'password')) return values;
  for (const { key } of passwordConfirmations(resource.form.schema, resource.input)) {
    values[key] = '';
  }
  return values;
}

/** Normalizes a loaded API record into form values matching every field's control type. */
export function recordToFormValues(
  resource: AnyResource,
  record: Record<string, unknown>,
): FormValues {
  const values: FormValues = {};
  for (const field of resource.form.fields) {
    const meta = resolveFieldMeta(resource, field);
    const raw = Object.hasOwn(record, field.name) ? record[field.name] : undefined;
    switch (field.type) {
      case 'text':
      case 'email':
      case 'textarea':
        if (typeof raw === 'string') values[field.name] = raw;
        else values[field.name] = meta.info.nullable ? null : '';
        break;
      case 'number':
        if (meta.info.numberKind === 'decimal') {
          if (typeof raw === 'string') values[field.name] = raw;
          else if (typeof raw === 'number' && Number.isFinite(raw))
            values[field.name] = String(raw);
          else values[field.name] = meta.info.nullable ? null : '';
        } else if (typeof raw === 'number' && Number.isFinite(raw)) {
          values[field.name] = raw;
        } else {
          values[field.name] = null;
        }
        break;
      case 'select':
        if (raw !== undefined && raw !== null) values[field.name] = raw;
        else values[field.name] = meta.info.nullable ? null : '';
        break;
      case 'toggle':
        values[field.name] = Boolean(raw);
        break;
      case 'date':
        // Never pass through `new Date(v)` (WP1.4c I6): keep whole-UTC-day `YYYY-MM-DD` strings.
        values[field.name] = isDateOnly(raw) ? raw : null;
        break;
      case 'datetime':
        values[field.name] = typeof raw === 'string' && raw.length > 0 ? raw : null;
        break;
      case 'belongsTo':
        values[field.name] = typeof raw === 'string' || typeof raw === 'number' ? raw : null;
        break;
      case 'file':
        if (field.multiple) {
          values[field.name] = Array.isArray(raw)
            ? raw.filter((item): item is string => typeof item === 'string' && item.length > 0)
            : [];
        } else {
          values[field.name] =
            typeof raw === 'string' && raw.length > 0 ? raw : meta.info.nullable ? null : '';
        }
        break;
      case 'password':
        // Never prefilled, whatever the record has (§19.2).
        values[field.name] = '';
        break;
    }
  }
  return withEmptyConfirmations(resource, values);
}

/**
 * Extracts only the dirty, updatable fields for a partial `PATCH` (docs/protocol.md §2). Absent
 * keys are left unchanged by the server; an empty `{}` patch is valid (`resource.update.parse({})`).
 */
export function pickDirtyPatch(
  values: FormValues,
  dirtyFields: Readonly<Record<string, unknown>>,
  resource: AnyResource,
): FormValues {
  const updateShape = resource.update.shape as Record<string, unknown>;
  const patch: FormValues = {};
  for (const field of resource.form.fields) {
    if (!Object.hasOwn(updateShape, field.name)) continue;
    if (!dirtyFields[field.name]) continue;
    if (Object.hasOwn(values, field.name)) {
      patch[field.name] = values[field.name];
    }
  }
  // A server-checked password confirmation goes with its password (§19.2).
  if (resource.form.fields.some((field) => field.type === 'password')) {
    for (const { field, key, server } of passwordConfirmations(
      resource.form.schema,
      resource.update,
    )) {
      if (server && Object.hasOwn(patch, field) && Object.hasOwn(values, key)) {
        patch[key] = values[key];
      }
    }
  }
  return patch;
}

/**
 * Reads an embedded `belongsTo` object from the loaded record (e.g. `record.customer`) to show
 * the option label immediately while `?ids=` confirms it from the server.
 */
export function extractEmbeddedRelationOption(
  resource: AnyResource,
  relationName: string,
  foreignKeyValue: unknown,
  record: Record<string, unknown> | undefined,
): RelationOption | null {
  if (typeof foreignKeyValue !== 'string' && typeof foreignKeyValue !== 'number') return null;
  if (!record || !Object.hasOwn(record, relationName)) return null;
  const embedded = record[relationName];
  if (typeof embedded !== 'object' || embedded === null) return null;
  const relation = resource.relations[relationName];
  if (!relation) return null;
  const target = relation.resource();
  const titleAttr = relation.titleAttribute ?? target.recordTitle;
  const embeddedObj = embedded as Record<string, unknown>;
  const rawLabel =
    titleAttr && Object.hasOwn(embeddedObj, titleAttr) ? embeddedObj[titleAttr] : undefined;
  const label =
    rawLabel !== undefined && rawLabel !== null && String(rawLabel).trim() !== ''
      ? String(rawLabel)
      : `#${String(foreignKeyValue)}`;
  return { value: foreignKeyValue, label };
}

/** Converts an ISO 8601 UTC string to a `datetime-local` input string (`YYYY-MM-DDTHH:mm:ss`). */
export function toDateTimeLocalInput(iso: unknown): string {
  if (typeof iso !== 'string' || iso.trim() === '') return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Converts a `datetime-local` input string (`YYYY-MM-DDTHH:mm[:ss]`) to an ISO 8601 UTC string. */
export function fromDateTimeLocalInput(local: string): string | null {
  if (!local.trim()) return null;
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
