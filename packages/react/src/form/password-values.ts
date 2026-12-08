/**
 * Submit-time handling of `password` fields (WP2.9, docs/protocol.md §19.2), shared by the
 * resource form and the action dialog. Platform-neutral (no React, no DOM).
 *
 * - An empty password is not sent (on edit: unchanged; on create: absent, so the schema decides).
 * - With `confirm`, a mismatch is a client error under the confirmation key.
 * - The confirmation is sent only when the server checks it (its key is in the schema); a
 *   client-only confirmation never leaves the browser.
 */
import {
  type AnyResource,
  type FormField,
  PASSWORD_MISMATCH_MESSAGE,
  type PasswordConfirmation,
  passwordConfirmations,
} from '@fila-ts/core';
import type { FormValues } from './form-values.ts';

type FormNodes = AnyResource['form']['schema'];
type ObjectSchema = AnyResource['input'];

/** The password fields and the confirmations of a form (`nodes` checked against `schema`). */
export interface PasswordPlan {
  readonly passwords: readonly string[];
  readonly confirmations: readonly PasswordConfirmation[];
}

export const NO_PASSWORDS: PasswordPlan = Object.freeze({ passwords: [], confirmations: [] });

export function passwordPlan(
  fields: readonly FormField[],
  nodes: FormNodes,
  schema: ObjectSchema,
): PasswordPlan {
  const passwords = fields.filter((field) => field.type === 'password').map((field) => field.name);
  if (passwords.length === 0) return NO_PASSWORDS;
  return { passwords, confirmations: passwordConfirmations(nodes, schema) };
}

/** Confirmation key of each password field that has one. */
export function confirmationKeys(plan: PasswordPlan): ReadonlyMap<string, string> {
  return new Map(plan.confirmations.map((confirmation) => [confirmation.field, confirmation.key]));
}

/** Form field names plus each confirmation key right after its password (server error mapping). */
export function withConfirmationKeys(names: readonly string[], plan: PasswordPlan): string[] {
  if (plan.confirmations.length === 0) return [...names];
  const keys = confirmationKeys(plan);
  return names.flatMap((name) => {
    const key = keys.get(name);
    return key === undefined ? [name] : [name, key];
  });
}

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/**
 * The values to validate and send, and the mismatch errors. `blocked` are fields that are not
 * writable (their password and confirmation are never sent).
 */
export function preparePasswordValues(
  values: FormValues,
  plan: PasswordPlan,
  blocked: ReadonlySet<string> = new Set(),
): { values: FormValues; errors: Record<string, string> } {
  if (plan.passwords.length === 0) return { values, errors: {} };
  const next: FormValues = { ...values };
  const errors: Record<string, string> = {};
  for (const name of plan.passwords) {
    if (isBlank(next[name])) delete next[name];
  }
  for (const { field, key, server } of plan.confirmations) {
    const password = next[field];
    if (blocked.has(field) || !Object.hasOwn(next, field)) {
      delete next[key];
      continue;
    }
    if (next[key] !== password) errors[key] = PASSWORD_MISMATCH_MESSAGE;
    if (!server) delete next[key];
  }
  return { values: next, errors };
}

/** Empty password and confirmation values (never prefilled from a record or `fillForm`). */
export function emptyPasswordValues(plan: PasswordPlan): FormValues {
  const values: FormValues = {};
  for (const name of plan.passwords) values[name] = '';
  for (const { key } of plan.confirmations) values[key] = '';
  return values;
}

/**
 * Removes password and confirmation values from a mutation's variables (Refine passes
 * `{ values, … }`), in place: React Query keeps the variables object in its mutation cache.
 */
export function scrubPasswordValues(variables: unknown, plan: PasswordPlan): void {
  if (plan.passwords.length === 0 || typeof variables !== 'object' || variables === null) return;
  const values = (variables as { values?: unknown }).values;
  if (typeof values !== 'object' || values === null) return;
  const record = values as Record<string, unknown>;
  for (const name of plan.passwords) delete record[name];
  for (const { key } of plan.confirmations) delete record[key];
}
