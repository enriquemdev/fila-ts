import {
  BadRequestException,
  type StandardSchemaValidationPipeOptions,
  UnprocessableEntityException,
} from '@nestjs/common';

/**
 * Error body of the admin protocol (PLAN §4). Refine's `HttpError` has the same shape, so the
 * data provider forwards it as is and `useForm` shows `errors[field]` under each field.
 */
export interface ErrorBody {
  statusCode: number;
  message: string;
  errors?: Record<string, string[]>;
}

type ExceptionFactory = NonNullable<StandardSchemaValidationPipeOptions['exceptionFactory']>;
export type SchemaIssue = Parameters<ExceptionFactory>[0][number];

/** Key used for issues that are not tied to a field (e.g. the body is not an object). */
export const FORM_ERROR_KEY = '_form';

/** Standard Schema issues → `{ 'path.to.field': [messages] }`. */
export function issuesToErrors(issues: readonly SchemaIssue[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of issues) {
    const key =
      issue.path
        ?.map((segment) => String(typeof segment === 'object' ? segment.key : segment))
        .join('.') || FORM_ERROR_KEY;
    errors[key] = [...(errors[key] ?? []), issue.message];
  }
  return errors;
}

export function unprocessable(
  errors: Record<string, string[]>,
  message = 'Validation failed',
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    statusCode: 422,
    message,
    errors,
  } satisfies ErrorBody);
}

export function badRequest(
  message: string,
  errors?: Record<string, string[]>,
): BadRequestException {
  return new BadRequestException({ statusCode: 400, message, errors } satisfies ErrorBody);
}
