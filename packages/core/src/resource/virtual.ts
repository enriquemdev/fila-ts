/**
 * Virtual (non-column) input keys and password confirmations (WP2.9, docs/protocol.md §19.1–§19.2).
 * Pure and isomorphic: `defineResource`/`deriveWhitelist` check the declarations, the server splits
 * validated data with `splitVirtual` and checks confirmations with `checkPasswordConfirmations`, and
 * the panel uses `passwordConfirmations` to render and submit the second input.
 */
import { addFieldError, type FieldErrors } from '../protocol/errors.ts';
import { walkSchema } from './schema.ts';
import type { ObjectSchema } from './types.ts';

/** Message of a confirmation that does not match its password (client and server). */
export const PASSWORD_MISMATCH_MESSAGE = 'Passwords do not match';

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;

/** What `checkVirtual` reads from a definition. */
export interface VirtualDefinitionParts {
  readonly virtual?: unknown;
  readonly schema: ObjectSchema;
  readonly input: ObjectSchema;
  readonly update?: ObjectSchema;
  readonly relations: Readonly<Record<string, unknown>>;
  /** Flat form fields (any layout already walked). */
  readonly formFields: readonly { readonly name: string; readonly type: string }[];
}

/**
 * Structural checks of `virtual` (no metadata needed): a list of distinct input/update keys that are
 * not `id`, not record keys and not relation names, and never `file`/`belongsTo` fields. The
 * collision with a database column or relation is checked by `deriveWhitelist` with the metadata.
 */
export function checkVirtual(parts: VirtualDefinitionParts): string[] {
  const issues: string[] = checkConfirmationKeys(parts);
  const { virtual } = parts;
  if (virtual === undefined) return issues;
  if (!Array.isArray(virtual)) return ['virtual must be an array of input keys'];
  const seen = new Set<string>();
  for (const [index, name] of (virtual as readonly unknown[]).entries()) {
    const where = `virtual[${index}]`;
    if (typeof name !== 'string' || !IDENTIFIER.test(name) || name === '_form') {
      issues.push(`${where}: ${JSON.stringify(name)} is not a valid field name`);
      continue;
    }
    if (seen.has(name)) issues.push(`virtual: "${name}" appears twice`);
    seen.add(name);
    const inInput = Object.hasOwn(parts.input.shape, name);
    const inUpdate = parts.update !== undefined && Object.hasOwn(parts.update.shape, name);
    if (!inInput && !inUpdate) issues.push(`${where}: "${name}" is not a key of input or update`);
    if (name === 'id') issues.push(`${where}: "id" is the primary key, not a virtual field`);
    else if (Object.hasOwn(parts.schema.shape, name)) {
      issues.push(
        `${where}: "${name}" is a key of schema (a column the API returns); a virtual field is never read back`,
      );
    }
    if (Object.hasOwn(parts.relations, name)) {
      issues.push(`${where}: "${name}" is the name of a relation`);
    }
    const field = parts.formFields.find((candidate) => candidate.name === name);
    if (field?.type === 'file') {
      issues.push(`${where}: "${name}" is a file field; uploaded keys are stored in a column`);
    } else if (field?.type === 'belongsTo') {
      issues.push(`${where}: "${name}" is a belongsTo field; a foreign key is a column`);
    }
  }
  return issues;
}

/**
 * A server-checked confirmation (`confirm: { name }` naming a key of `input`/`update`) is dropped
 * from every write after the check, so its key MUST be declared in `virtual`: a real column there
 * would silently never be written again (review WP2.9 M3). A key outside the schema is a
 * client-only confirmation and needs nothing.
 */
function checkConfirmationKeys(parts: VirtualDefinitionParts): string[] {
  const issues: string[] = [];
  const declared = new Set(Array.isArray(parts.virtual) ? (parts.virtual as unknown[]) : []);
  for (const field of parts.formFields) {
    if (field.type !== 'password') continue;
    const key = confirmationKey(field as unknown as LoosePasswordField);
    if (key === undefined) continue;
    const inSchema =
      Object.hasOwn(parts.input.shape, key) ||
      (parts.update !== undefined && Object.hasOwn(parts.update.shape, key));
    if (inSchema && !declared.has(key)) {
      issues.push(
        `form: the confirmation key "${key}" of password field "${field.name}" is a key of input; declare it in virtual (it is checked, then dropped from every write)`,
      );
    }
  }
  return issues;
}

/**
 * Splits validated write data into the columns (what Prisma gets) and the virtual keys present in it
 * (`Object.hasOwn`: an absent key stays absent, never `undefined`). Neither input object is changed;
 * `virtual` is frozen.
 */
export function splitVirtual(
  virtualKeys: readonly string[],
  data: Readonly<Record<string, unknown>>,
): {
  readonly columns: Record<string, unknown>;
  readonly virtual: Readonly<Record<string, unknown>>;
} {
  const columns: Record<string, unknown> = {};
  const virtual: Record<string, unknown> = {};
  const names = new Set(virtualKeys);
  for (const key of Object.keys(data)) {
    if (names.has(key)) virtual[key] = data[key];
    else columns[key] = data[key];
  }
  return { columns, virtual: Object.freeze(virtual) };
}

/** Copy of `data` without the given keys (`undefined`-safe, never mutates). */
export function omitKeys(
  data: Readonly<Record<string, unknown>>,
  keys: Iterable<string>,
): Record<string, unknown> {
  const drop = new Set(keys);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(data)) if (!drop.has(key)) out[key] = data[key];
  return out;
}

/** The confirmation input of one password field. */
export interface PasswordConfirmation {
  /** The password field's key. */
  readonly field: string;
  /** Key of the confirmation value (`confirm.name`, default `<field>Confirmation`). */
  readonly key: string;
  /** Label of the confirmation input. */
  readonly label: string | undefined;
  /** Whether the key is in the schema: sent and checked by the server too. */
  readonly server: boolean;
}

interface LoosePasswordField {
  readonly type: string;
  readonly name: string;
  readonly label?: string;
  readonly confirm?: unknown;
}

/** Key of the confirmation of a password field (or `undefined` without `confirm`). */
export function confirmationKey(field: LoosePasswordField): string | undefined {
  if (field.type !== 'password') return undefined;
  const confirm = field.confirm;
  if (confirm === undefined || confirm === false) return undefined;
  if (typeof confirm === 'object' && confirm !== null) {
    const name = (confirm as { readonly name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return `${field.name}Confirmation`;
}

/**
 * Every password field of a form (any layout) with `confirm`, and whether its confirmation key is a
 * key of `schema` (the resource's `input`/`update` or the action's `form`).
 */
export function passwordConfirmations(
  nodes: readonly unknown[],
  schema: ObjectSchema | undefined,
): PasswordConfirmation[] {
  const out: PasswordConfirmation[] = [];
  for (const { leaf } of walkSchema(nodes as Parameters<typeof walkSchema>[0])) {
    const field = leaf as unknown as LoosePasswordField;
    const key = confirmationKey(field);
    if (key === undefined) continue;
    const confirm = field.confirm;
    const label =
      typeof confirm === 'object' && confirm !== null
        ? ((confirm as { readonly label?: unknown }).label as string | undefined)
        : undefined;
    out.push({
      field: field.name,
      key,
      label: typeof label === 'string' ? label : undefined,
      server: schema !== undefined && Object.hasOwn(schema.shape, key),
    });
  }
  return out;
}

/** Startup checks of password fields (`confirm`, `revealable`, `autoComplete`). */
export function checkPasswordFields(
  fields: readonly LoosePasswordField[],
  where: (index: number) => string,
): string[] {
  const issues: string[] = [];
  const names = new Set(fields.map((field) => field.name));
  for (const [index, field] of fields.entries()) {
    if (field.type !== 'password') continue;
    const at = where(index);
    const loose = field as LoosePasswordField & {
      readonly autoComplete?: unknown;
      readonly revealable?: unknown;
    };
    if (
      loose.autoComplete !== undefined &&
      loose.autoComplete !== 'new-password' &&
      loose.autoComplete !== 'current-password'
    ) {
      issues.push(`${at}: autoComplete must be "new-password" or "current-password"`);
    }
    if (loose.revealable !== undefined && typeof loose.revealable !== 'boolean') {
      issues.push(`${at}: revealable must be a boolean`);
    }
    const confirm = field.confirm;
    if (confirm === undefined || typeof confirm === 'boolean') continue;
    if (typeof confirm !== 'object' || confirm === null || Array.isArray(confirm)) {
      issues.push(`${at}: confirm must be true or { name?, label? }`);
      continue;
    }
    const { name, label, ...rest } = confirm as Record<string, unknown>;
    for (const key of Object.keys(rest)) issues.push(`${at}: confirm.${key} is not an option`);
    if (label !== undefined && typeof label !== 'string') {
      issues.push(`${at}: confirm.label must be a string`);
    }
    if (name !== undefined && (typeof name !== 'string' || !IDENTIFIER.test(name))) {
      issues.push(`${at}: confirm.name ${JSON.stringify(name)} is not a valid field name`);
    }
  }
  for (const [index, field] of fields.entries()) {
    const key = confirmationKey(field);
    if (key === undefined) continue;
    if (key === field.name) {
      issues.push(`${where(index)}: the confirmation key cannot be the password field itself`);
    } else if (names.has(key)) {
      issues.push(`${where(index)}: the confirmation key "${key}" is another form field`);
    }
  }
  return issues;
}

/**
 * Server check of the confirmations whose key is in the schema (docs/protocol.md §19.2), on the body
 * the rules left (`data`, before the schema): when the password key is present the confirmation must
 * be equal (else `Passwords do not match` under the confirmation key). Returns the errors and the
 * confirmation keys to drop from the validated data (always, so they never reach hooks, handlers or
 * the database).
 */
export function checkPasswordConfirmations(
  confirmations: readonly PasswordConfirmation[],
  data: Readonly<Record<string, unknown>>,
): { readonly errors: FieldErrors; readonly drop: readonly string[] } {
  const errors: FieldErrors = {};
  const drop: string[] = [];
  for (const confirmation of confirmations) {
    if (!confirmation.server) continue;
    drop.push(confirmation.key);
    if (!Object.hasOwn(data, confirmation.field)) continue;
    const password = data[confirmation.field];
    if (password === undefined || password === null) continue;
    const confirmed = Object.hasOwn(data, confirmation.key) ? data[confirmation.key] : undefined;
    if (confirmed !== password) addFieldError(errors, confirmation.key, PASSWORD_MISMATCH_MESSAGE);
  }
  return { errors, drop };
}
