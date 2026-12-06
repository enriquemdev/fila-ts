import { describe, expect, it } from 'vitest';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import {
  DATA_ERROR_MESSAGES,
  isPrismaError,
  prismaErrorToFilaError,
  UNIQUE_MESSAGE,
  type UniqueScope,
} from './errors.ts';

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

describe('P2002 scoped to the resource being written (Gate F1, Gemini I2; WP1.2 N2)', () => {
  const ticketScope = (...fields: string[]): UniqueScope => ({
    model: 'Ticket',
    fields: new Set(fields),
  });
  const FORM = { _form: [UNIQUE_MESSAGE] };

  it('names the fields of the constraint when they belong to the resource', () => {
    const error = known('P2002', adapterMeta('Ticket_title_assigneeId_key'));
    expect(
      prismaErrorToFilaError(error, fixtureMetadata, ticketScope('title', 'assigneeId'))?.errors,
    ).toEqual({ title: [UNIQUE_MESSAGE], assigneeId: [UNIQUE_MESSAGE] });
  });

  it('answers under _form, naming no column, for another model (a hook writing elsewhere)', () => {
    const error = known('P2002', adapterMeta('Person_pkey', 'Person'));
    const body = prismaErrorToFilaError(error, fixtureMetadata, ticketScope('id', 'title'));
    expect(body).toMatchObject({ statusCode: 422, code: 'unique', errors: FORM });
    expect(JSON.stringify(body)).not.toContain('Person');
  });

  it('answers under _form when any column of the constraint is not writable in the resource', () => {
    const error = known('P2002', adapterMeta('Ticket_title_assigneeId_key'));
    // `assigneeId` is not in input/update: it must not be named.
    const body = prismaErrorToFilaError(error, fixtureMetadata, ticketScope('title'));
    expect(body?.errors).toEqual(FORM);
    expect(JSON.stringify(body)).not.toContain('assigneeId');
  });

  it('also scopes the columns the driver reports and meta.target', () => {
    const columns = {
      modelName: 'Ticket',
      driverAdapterError: { cause: { constraint: { fields: ['"title"', 'assigneeId'] } } },
    };
    expect(
      prismaErrorToFilaError(known('P2002', columns), fixtureMetadata, ticketScope('title'))
        ?.errors,
    ).toEqual(FORM);
    const target = { modelName: 'Person', target: ['id'] };
    expect(
      prismaErrorToFilaError(known('P2002', target), fixtureMetadata, ticketScope('id'))?.errors,
    ).toEqual(FORM);
  });

  it('without a scope it keeps naming the constraint fields (hosts mapping errors themselves)', () => {
    const error = known('P2002', adapterMeta('Person_pkey', 'Person'));
    expect(prismaErrorToFilaError(error, fixtureMetadata)?.errors).toEqual({
      id: [UNIQUE_MESSAGE],
    });
  });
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
    ['P2000', 'A value is too long for its database column'],
    ['P2007', 'A value has an invalid format for its database column'],
    ['P2011', 'A required value is missing'],
    ['P2020', 'A value is out of range for its database column'],
  ])(
    'data error %s → 422 validation under _form, generic message (WP1.1 review I5)',
    (code, message) => {
      expect(DATA_ERROR_MESSAGES[code]).toBe(message);
      expect(
        prismaErrorToFilaError(
          known(code, { modelName: 'Ticket', driverAdapterError: { cause: { column: 'secret' } } }),
          fixtureMetadata,
        ),
      ).toEqual({
        statusCode: 422,
        code: 'validation',
        message: 'Validation failed',
        errors: { _form: [message] },
      });
    },
  );

  it('P2034 (serialization failure, deadlock) → 409 conflict', () => {
    expect(prismaErrorToFilaError(known('P2034'), fixtureMetadata)).toEqual({
      statusCode: 409,
      code: 'conflict',
      message: 'The operation conflicted with a concurrent change; try again',
    });
  });

  it.each([
    ['another known code', known('P2021')],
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
    for (const code of ['P2002', 'P2025', 'P2003', 'P2000', 'P2007', 'P2011', 'P2020', 'P2034']) {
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
