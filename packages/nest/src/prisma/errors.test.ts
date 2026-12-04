import { describe, expect, it } from 'vitest';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { isPrismaError, prismaErrorToFilaError, UNIQUE_MESSAGE } from './errors.ts';

/** Shape of Prisma 7 errors with the pg driver adapter (spike S1 §5, re-verified in the e2e suite). */
function known(code: string, meta: unknown = {}): Error {
  const error = new Error('Invalid `prisma.ticket.create()` invocation: SELECT secret FROM …');
  return Object.assign(error, {
    name: 'PrismaClientKnownRequestError',
    code,
    meta,
    clientVersion: '7.10.1',
  });
}
const adapterMeta = (index: string, modelName = 'Ticket') => ({
  modelName,
  driverAdapterError: {
    name: 'DriverAdapterError',
    cause: { originalCode: '23505', kind: 'UniqueConstraintViolation', constraint: { index } },
  },
});

describe('prismaErrorToFilaError', () => {
  it('P2002 → 422 unique under every field of the constraint', () => {
    expect(
      prismaErrorToFilaError(
        known('P2002', adapterMeta('Ticket_title_assigneeId_key')),
        fixtureMetadata,
      ),
    ).toEqual({
      statusCode: 422,
      code: 'unique',
      message: 'Validation failed',
      errors: { title: [UNIQUE_MESSAGE], assigneeId: [UNIQUE_MESSAGE] },
    });
  });

  it('P2002 on a primary key → the id field', () => {
    expect(
      prismaErrorToFilaError(known('P2002', adapterMeta('Person_pkey', 'Person')), fixtureMetadata)
        ?.errors,
    ).toEqual({
      id: [UNIQUE_MESSAGE],
    });
  });

  it.each([
    ['an unknown constraint', adapterMeta('Nope_key')],
    ['a foreign key name', adapterMeta('Ticket_assigneeId_fkey')],
    ['a prototype key', adapterMeta('__proto__')],
    ['no meta', undefined],
    ['garbage meta', { driverAdapterError: 'x' }],
  ])('P2002 with %s → _form', (_label, meta) => {
    expect(prismaErrorToFilaError(known('P2002', meta), fixtureMetadata)?.errors).toEqual({
      _form: [UNIQUE_MESSAGE],
    });
  });

  it('P2002 with columns (driver reports fields) or meta.target', () => {
    const columns = {
      modelName: 'Ticket',
      driverAdapterError: { cause: { constraint: { fields: ['"title"', 'assigneeId'] } } },
    };
    expect(prismaErrorToFilaError(known('P2002', columns), fixtureMetadata)?.errors).toEqual({
      title: [UNIQUE_MESSAGE],
      assigneeId: [UNIQUE_MESSAGE],
    });
    expect(
      prismaErrorToFilaError(
        known('P2002', { modelName: 'Ticket', target: ['title'] }),
        fixtureMetadata,
      )?.errors,
    ).toEqual({ title: [UNIQUE_MESSAGE] });
    expect(
      prismaErrorToFilaError(
        known('P2002', { target: 'Ticket_title_assigneeId_key' }),
        fixtureMetadata,
      )?.errors,
    ).toEqual({ title: [UNIQUE_MESSAGE], assigneeId: [UNIQUE_MESSAGE] });
  });

  it('P2025 → 404, P2003 → 409, without Prisma details', () => {
    expect(
      prismaErrorToFilaError(
        known('P2025', { modelName: 'Ticket', operation: 'an update' }),
        fixtureMetadata,
      ),
    ).toEqual({
      statusCode: 404,
      code: 'not_found',
      message: 'Record not found',
    });
    const conflict = prismaErrorToFilaError(
      known('P2003', adapterMeta('Ticket_assigneeId_fkey')),
      fixtureMetadata,
    );
    expect(conflict).toMatchObject({ statusCode: 409, code: 'conflict' });
    expect(conflict).not.toHaveProperty('errors');
  });

  it.each([
    ['another known code', known('P2000')],
    [
      'a validation error',
      Object.assign(new Error('Unknown argument `secret`'), {
        name: 'PrismaClientValidationError',
      }),
    ],
    [
      'an unknown request error',
      Object.assign(new Error('x'), { name: 'PrismaClientUnknownRequestError' }),
    ],
    [
      'an initialization error',
      Object.assign(new Error('x'), { name: 'PrismaClientInitializationError' }),
    ],
  ])('%s → 500 internal with a generic message', (_label, error) => {
    expect(prismaErrorToFilaError(error, fixtureMetadata)).toEqual({
      statusCode: 500,
      code: 'internal',
      message: 'Internal server error',
    });
  });

  it('never forwards Prisma messages', () => {
    for (const code of ['P2002', 'P2025', 'P2003', 'P2000']) {
      expect(JSON.stringify(prismaErrorToFilaError(known(code), fixtureMetadata))).not.toMatch(
        /prisma|SELECT|secret/i,
      );
    }
  });

  it('ignores errors that are not Prisma errors', () => {
    expect(prismaErrorToFilaError(new Error('boom'), fixtureMetadata)).toBeUndefined();
    expect(prismaErrorToFilaError({ code: 'P2002' }, fixtureMetadata)).toBeUndefined();
    expect(prismaErrorToFilaError(null, fixtureMetadata)).toBeUndefined();
    expect(isPrismaError({ name: 'PrismaClientKnownRequestError' })).toBe(true);
    expect(isPrismaError('PrismaClientKnownRequestError')).toBe(false);
  });
});
