/**
 * Action endpoint (docs/protocol.md §13): `POST /:resource/actions/:action`.
 *
 *   header: { data? }            → the resource, no record
 *   row:    { id, data? }        → one record (inside the scope)
 *   bulk:   { ids, data? }       → the selected records (inside the scope)
 *
 * `data` is the action form (validated with the action's `form` schema after the form rules, errors
 * under `data.<field>`). Built-in `restore` / `forceDelete` use the same endpoint without `data`
 * (`{ id }` or `{ ids }`); create, update and delete keep their CRUD endpoints.
 */
import { z } from 'zod';
import type { ActionKind, ActionRedirect } from '../resource/actions.ts';
import { type FieldErrors, FORM_ERROR_KEY } from './errors.ts';
import type { IdCodec, IdKind, RecordId } from './ids.ts';
import { MAX_ACTION_IDS, MAX_ID_LENGTH } from './limits.ts';

/** The body of an action request. */
export type ActionRequest<Id extends RecordId = RecordId> =
  | { readonly data?: Readonly<Record<string, unknown>> }
  | { readonly id: Id; readonly data?: Readonly<Record<string, unknown>> }
  | { readonly ids: readonly Id[]; readonly data?: Readonly<Record<string, unknown>> };

/** A parsed envelope: `data` is still raw (form rules, then the action's form schema, come next). */
export type ParsedActionEnvelope<Id extends RecordId = RecordId> =
  | { readonly kind: 'header'; readonly data: Readonly<Record<string, unknown>> }
  | { readonly kind: 'row'; readonly id: Id; readonly data: Readonly<Record<string, unknown>> }
  | {
      readonly kind: 'bulk';
      readonly ids: readonly Id[];
      readonly data: Readonly<Record<string, unknown>>;
    };

/** `data` must be a JSON object (or absent, read as `{}`). */
const dataSchema = z
  .record(z.string(), z.unknown(), { error: 'Must be an object' })
  .optional()
  .transform((data) => data ?? {});

/** For actions without a `form`: `data` must be omitted or `{}` (docs/protocol.md §13.2). */
const emptyDataSchema = z
  .strictObject({}, { error: 'Must be an empty object' })
  .optional()
  .transform((): Readonly<Record<string, unknown>> => ({}));

export interface ActionEnvelopeOptions {
  /**
   * Whether the action declares a `form` schema (default `false`, fail closed: pass
   * `ActionDefinition.hasForm`). When `false`, any non-empty `data` object is rejected with 422 under
   * `data` (docs/protocol.md §13.2).
   */
  readonly hasForm?: boolean;
  /** Most ids of a bulk envelope: the resource's page cap (§20.10). Default `MAX_ACTION_IDS`. */
  readonly maxIds?: number;
}

/**
 * The envelope schema of one action kind (strict: unknown keys → 422). Ids follow the codec without
 * coercion, as `bulkRequestSchema`; repeated ids are removed; at most `MAX_ACTION_IDS`.
 */
export function actionEnvelopeSchema<T extends RecordId>(
  kind: ActionKind,
  codec: IdCodec<IdKind, T>,
  options: ActionEnvelopeOptions = {},
): z.ZodType<ParsedActionEnvelope<T>> {
  const data = options.hasForm === true ? dataSchema : emptyDataSchema;
  const maxIds = options.maxIds ?? MAX_ACTION_IDS;
  switch (kind) {
    case 'header':
      return z
        .strictObject({ data })
        .transform(({ data: d }) => ({ kind: 'header' as const, data: d })) as unknown as z.ZodType<
        ParsedActionEnvelope<T>
      >;
    case 'row':
      return z.strictObject({ id: codec.itemSchema, data }).transform(({ id, data: d }) => ({
        kind: 'row' as const,
        id,
        data: d,
      })) as unknown as z.ZodType<ParsedActionEnvelope<T>>;
    case 'bulk':
      return z
        .strictObject({
          ids: z
            .array(codec.itemSchema)
            .min(1, { error: 'Select at least one record' })
            .max(maxIds, { error: `At most ${maxIds} records per action` })
            .transform((ids) => [...new Set(ids)]),
          data,
        })
        .transform(({ ids, data: d }) => ({
          kind: 'bulk' as const,
          ids,
          data: d,
        })) as unknown as z.ZodType<ParsedActionEnvelope<T>>;
  }
}

/**
 * The kind of a request to a built-in that exists as row and bulk (`restore`, `forceDelete`):
 * `id` → row, `ids` → bulk, anything else → `undefined` (422).
 */
export function builtinActionKind(body: unknown): 'row' | 'bulk' | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const hasId = Object.hasOwn(body, 'id');
  const hasIds = Object.hasOwn(body, 'ids');
  if (hasId === hasIds) return undefined;
  return hasId ? 'row' : 'bulk';
}

export const NOTIFICATION_STATUSES = ['success', 'info', 'warning', 'danger'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/** A toast for the user (plain text: the client never renders it as HTML). */
export interface ActionNotification {
  readonly status: NotificationStatus;
  readonly title: string;
  readonly body?: string;
}

/**
 * What a server handler may return (WP2.2): all optional. Without a notification the client shows
 * the action's `successNotification` (or a default one). Row actions always re-read the record
 * through the scope on the server (or return `record: undefined` if deleted / out of scope), never
 * from the handler return value (docs/protocol.md §13.4).
 */
export interface ActionHandlerResult {
  readonly notification?: ActionNotification;
  readonly redirect?: ActionRedirect;
}

/** `200` body of an action. */
export interface ActionResponse {
  /** Records the handler ran on (1 for a row action, 0 for a header action). */
  readonly count: number;
  /**
   * Bulk: selected records skipped because the action is not visible for them or the policy denies
   * it (ids outside the scope are not counted, as in bulk delete).
   */
  readonly skipped: number;
  readonly notification?: ActionNotification;
  readonly redirect?: ActionRedirect;
  /** Row actions: the record after the action, serialized like every record (§2), with `$abilities` + `fields`. */
  readonly record?: Readonly<Record<string, unknown>>;
}

const MAX_NOTIFICATION_LENGTH = 1000;

export const actionNotificationSchema: z.ZodType<ActionNotification> = z.strictObject({
  status: z.enum(NOTIFICATION_STATUSES),
  title: z.string().min(1).max(MAX_NOTIFICATION_LENGTH),
  body: z.string().max(MAX_NOTIFICATION_LENGTH).optional(),
});

function hasControlOrReservedSegmentChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      value[i] === '/' ||
      value[i] === '?' ||
      value[i] === '#' ||
      value[i] === '\\'
    ) {
      return true;
    }
  }
  return false;
}

const redirectIdSchema: z.ZodType<RecordId> = z.union([
  z
    .string()
    .min(1)
    .max(MAX_ID_LENGTH)
    .refine((value) => !hasControlOrReservedSegmentChar(value), {
      error: 'id must not contain path, query, fragment or control characters',
    })
    .refine((value) => value !== '.' && value !== '..', {
      error: 'id must not be a dot segment',
    }),
  z.number().finite(),
]);

/** Panel page redirect (never a URL: no open redirects). */
export const actionRedirectSchema: z.ZodType<ActionRedirect> = z
  .strictObject({
    resource: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
    view: z.enum(['list', 'create', 'view', 'edit']),
    id: redirectIdSchema.optional(),
  })
  .refine(
    (redirect) =>
      (redirect.view === 'view' || redirect.view === 'edit') === (redirect.id !== undefined),
    {
      error: 'id is required for view and edit, and only for them',
    },
  );

/** Validates an action response on the client (a malformed one is an error, never rendered). */
export const actionResponseSchema: z.ZodType<ActionResponse> = z.strictObject({
  count: z.number().int().min(0),
  skipped: z.number().int().min(0),
  notification: actionNotificationSchema.optional(),
  redirect: actionRedirectSchema.optional(),
  record: z.record(z.string(), z.unknown()).optional(),
});

/** Prefix of action form errors in a 422 body. */
export const ACTION_DATA_KEY = 'data';

/** `{ paidAt: [...] }` → `{ 'data.paidAt': [...] }` (the server, after validating the form). */
export function prefixErrors(errors: FieldErrors, prefix: string): FieldErrors {
  const out: FieldErrors = {};
  for (const [key, messages] of Object.entries(errors)) {
    const path = key === FORM_ERROR_KEY ? prefix : `${prefix}.${key}`;
    Object.defineProperty(out, path, {
      value: [...messages],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Splits the errors of a 422 action response (the client): `data.<field>` go to the form without
 * the prefix (`data` alone → `_form`); everything else (`id`, `ids`, `_form`) is about the request,
 * shown at form level.
 */
export function splitActionErrors(errors: FieldErrors | undefined): {
  readonly data: FieldErrors;
  readonly request: FieldErrors;
} {
  const data: FieldErrors = {};
  const request: FieldErrors = {};
  for (const [key, messages] of Object.entries(errors ?? {})) {
    const target =
      key === ACTION_DATA_KEY || key.startsWith(`${ACTION_DATA_KEY}.`) ? data : request;
    const path =
      key === ACTION_DATA_KEY
        ? FORM_ERROR_KEY
        : key.startsWith(`${ACTION_DATA_KEY}.`)
          ? key.slice(ACTION_DATA_KEY.length + 1)
          : key;
    const existing = Object.hasOwn(target, path) ? target[path] : undefined;
    Object.defineProperty(target, path, {
      value: existing ? [...existing, ...messages] : [...messages],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { data, request };
}

/** Path of the action endpoint, relative to the panel API (`orders/actions/markPaid`). */
export function actionPath(resource: string, action: string): string {
  return `${encodeURIComponent(resource)}/actions/${encodeURIComponent(action)}`;
}
