import {
  type FieldErrors,
  FORM_ERROR_KEY,
  filaError,
  findNulPath,
  issuesToFieldErrors,
  type SchemaIssueLike,
  validationError,
} from '@fila-ts/core';
import { type ArgumentMetadata, Injectable, StandardSchemaValidationPipe } from '@nestjs/common';
import { filaHttpError } from './request.ts';

/** A Standard Schema (zod 4 implements it), as Nest 12 types it. */
export type StandardSchema = NonNullable<ArgumentMetadata['schema']>;

/** Carries the issues from `exceptionFactory` to `transform`, which knows the parameter type. */
class SchemaIssues extends Error {
  constructor(readonly issues: readonly SchemaIssueLike[]) {
    super('Schema validation failed');
  }
}

export const NUL_MESSAGE = 'Must not contain NUL characters (\\u0000)';

/**
 * Nest 12's built-in Standard Schema validation (`StandardSchemaValidationPipe`, no `nestjs-zod`)
 * with the protocol's error bodies, the same rules as the hand-made WP0.2 pipe:
 * - an invalid **body** → 422 `validation`, `errors` per field path (`_form` for the root);
 *   before the schema, any `\u0000` in a string or key → 422 at its path (docs/protocol.md §2);
 * - an invalid **query** or **route parameter** → 400 `bad_request` with the same shape: it is a
 *   malformed request, not a form error.
 *
 * The schema comes from the parameter (`@Body({ schema })`) or from the constructor
 * (`@Body(new FilaValidationPipe(schema))`, which is what generated controllers use, so a host's
 * global standard-schema pipe never validates the same body twice).
 */
@Injectable()
export class FilaValidationPipe extends StandardSchemaValidationPipe {
  constructor(private readonly schema?: StandardSchema) {
    super({ exceptionFactory: (issues) => new SchemaIssues(issues) });
  }

  override async transform<T>(value: T, metadata: ArgumentMetadata): Promise<T> {
    const schema = metadata.schema ?? this.schema;
    if (!schema) return value;
    if (metadata.type === 'body') {
      const nul = findNulPath(value);
      if (nul) {
        throw filaHttpError(validationError({ [nul.join('.') || FORM_ERROR_KEY]: [NUL_MESSAGE] }));
      }
    }
    try {
      return await super.transform(value, { ...metadata, schema });
    } catch (error) {
      if (!(error instanceof SchemaIssues)) throw error;
      const errors = issuesToFieldErrors(error.issues);
      if (metadata.type === 'body') throw filaHttpError(validationError(errors));
      throw filaHttpError(
        filaError('bad_request', `Invalid ${describe(metadata)}`, renameRoot(errors, metadata)),
      );
    }
  }
}

function describe(metadata: ArgumentMetadata): string {
  if (metadata.type === 'param') return 'route parameters';
  return `${metadata.type} parameters`;
}

/** `@Param('id', …)`: report a root issue under `id`, not `_form`. */
function renameRoot(errors: FieldErrors, metadata: ArgumentMetadata): FieldErrors {
  const root = errors[FORM_ERROR_KEY];
  if (!metadata.data || !root) return errors;
  const { [FORM_ERROR_KEY]: _root, ...rest } = errors;
  return { ...rest, [metadata.data]: root };
}
