import {
  type ArgumentMetadata,
  Injectable,
  StandardSchemaValidationPipe,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  badRequest,
  type ErrorBody,
  FORM_ERROR_KEY,
  issuesToErrors,
  unprocessable,
} from './errors.js';

/**
 * Nest 12's native Standard Schema validation (zod 4 implements the spec), applied to every
 * parameter declared with `{ schema }`:
 * - invalid body → 422 `{ statusCode, message, errors: { field: string[] } }` (form errors);
 * - invalid query / route param → 400 with the same shape (it is a malformed request, not a form).
 */
@Injectable()
export class SchemaValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => unprocessable(issuesToErrors(issues)) });
  }

  override async transform<T>(value: T, metadata: ArgumentMetadata): Promise<T> {
    try {
      return await super.transform(value, metadata);
    } catch (error) {
      if (metadata.type !== 'body' && error instanceof UnprocessableEntityException) {
        const { errors = {} } = error.getResponse() as ErrorBody;
        // `@Param('id', { schema })`: report the issue under `id`, not under `_form`.
        if (metadata.data && errors[FORM_ERROR_KEY]) {
          errors[metadata.data] = errors[FORM_ERROR_KEY];
          delete errors[FORM_ERROR_KEY];
        }
        const what = metadata.type === 'param' ? 'route parameters' : `${metadata.type} parameters`;
        throw badRequest(`Invalid ${what}`, errors);
      }
      throw error;
    }
  }
}
