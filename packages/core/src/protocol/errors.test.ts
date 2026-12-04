import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  addFieldError,
  FILA_ERROR_CODES,
  FILA_ERROR_STATUS,
  FORM_ERROR_KEY,
  filaError,
  invalidQueryError,
  isFilaErrorBody,
  issuesToFieldErrors,
  notFoundError,
  splitFormErrors,
  validationError,
} from './errors.ts';

describe('error bodies', () => {
  it('derive the status from the code and omit empty errors', () => {
    expect(filaError('conflict', 'In use')).toEqual({
      statusCode: 409,
      message: 'In use',
      code: 'conflict',
    });
    expect(filaError('validation', 'Bad', {})).toEqual({
      statusCode: 422,
      message: 'Bad',
      code: 'validation',
    });
    expect(validationError({ email: ['Taken'] })).toEqual({
      statusCode: 422,
      message: 'Validation failed',
      code: 'validation',
      errors: { email: ['Taken'] },
    });
    expect(invalidQueryError({ sort: ['Nope'] }).statusCode).toBe(400);
    expect(notFoundError()).toEqual({
      statusCode: 404,
      message: 'Record not found',
      code: 'not_found',
    });
  });

  it('maps every code to a 4xx/5xx status', () => {
    for (const code of FILA_ERROR_CODES) {
      expect(FILA_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('issuesToFieldErrors', () => {
  it('keys issues by path and puts root issues under _form', () => {
    const schema = z.object({
      name: z.string().min(2),
      items: z.array(z.object({ qty: z.number() })),
    });
    const result = schema.safeParse({ name: 'a', items: [{ qty: 'x' }] });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(issuesToFieldErrors(result.error.issues)).toEqual({
      name: [expect.any(String)],
      'items.0.qty': [expect.any(String)],
    });
    const root = schema.safeParse('nope');
    expect(root.success ? {} : issuesToFieldErrors(root.error.issues)).toEqual({
      [FORM_ERROR_KEY]: [expect.any(String)],
    });
  });

  it('accepts Standard Schema path segments and is safe for __proto__', () => {
    const errors = issuesToFieldErrors([
      { message: 'a', path: [{ key: 'tags' }, 0] },
      { message: 'b', path: ['__proto__'] },
      { message: 'c', path: ['tags', 0] },
    ]);
    expect(errors['tags.0']).toEqual(['a', 'c']);
    expect(Object.hasOwn(errors, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(errors)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(errors))).toEqual({
      'tags.0': ['a', 'c'],
      ['__proto__']: ['b'],
    });
  });

  it('addFieldError appends', () => {
    const errors = addFieldError(addFieldError({}, 'x', 'one'), 'x', 'two');
    expect(errors).toEqual({ x: ['one', 'two'] });
  });
});

describe('isFilaErrorBody', () => {
  it.each([
    [{ statusCode: 400, message: 'x' }, true],
    [{ statusCode: 422, message: 'x', code: 'validation', errors: { a: ['b'] } }, true],
    [{ statusCode: 400, message: 'x', code: 'teapot' }, false],
    [{ statusCode: 400, message: 'x', errors: { a: 'b' } }, false],
    [{ statusCode: '400', message: 'x' }, false],
    [{ message: 'x' }, false],
    [null, false],
    ['x', false],
  ])('%j → %s', (value, expected) => {
    expect(isFilaErrorBody(value)).toBe(expected);
  });
});

describe('splitFormErrors', () => {
  it('keeps errors of rendered fields and surfaces everything else (I7)', () => {
    expect(
      splitFormErrors(
        {
          email: ['Has already been taken'],
          'items.0.qty': ['Too small'],
          _form: ['The record changed meanwhile'],
          customerId: ['Customer not found'],
        },
        ['email', 'items', 'name'],
      ),
    ).toEqual({
      fieldErrors: { email: ['Has already been taken'], 'items.0.qty': ['Too small'] },
      formErrors: ['The record changed meanwhile', 'customerId: Customer not found'],
    });
    expect(splitFormErrors(undefined, ['a'])).toEqual({ fieldErrors: {}, formErrors: [] });
  });
});
