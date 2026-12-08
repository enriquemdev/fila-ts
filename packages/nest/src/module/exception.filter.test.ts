import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { fixtureMetadata, tickets } from '../query/test/fixtures.ts';
import { adminPrefixPattern, logEntryOf, toFilaErrorBody } from './exception.filter.ts';

const registry = { metadata: fixtureMetadata };

describe('toFilaErrorBody: HttpException 5xx keeps its status (WP1.2 review I3)', () => {
  it.each([
    [new ServiceUnavailableException('Auth provider down'), 503],
    [new BadGatewayException('upstream said: db password wrong'), 502],
    [new HttpException('Gateway timeout: db at 10.0.0.5', 504), 504],
    [new InternalServerErrorException('secret detail'), 500],
  ])('%s', (exception, status) => {
    const body = toFilaErrorBody(exception, registry);
    expect(body).toEqual({
      statusCode: status,
      message: 'Internal server error',
      code: 'internal',
    });
  });

  it('still normalizes 4xx to their code and message', () => {
    expect(toFilaErrorBody(new NotFoundException('nope'), registry)).toEqual({
      statusCode: 404,
      message: 'nope',
      code: 'not_found',
    });
  });

  it('answers 500 for anything that is not an HttpException', () => {
    expect(toFilaErrorBody(new Error('boom'), registry)).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      code: 'internal',
    });
  });
});

describe('toFilaErrorBody: malformed JSON (Gate F1 N5)', () => {
  it('answers a fixed message, not the text of JSON.parse', () => {
    // What Nest's Express adapter builds from the body parser's SyntaxError (status 400).
    const cause = new SyntaxError(`Unexpected token 'n', "null" is not valid JSON`);
    const body = toFilaErrorBody(new BadRequestException(cause.message, { cause }), registry);
    expect(body).toEqual({ statusCode: 400, message: 'Malformed JSON body', code: 'bad_request' });
  });

  it('keeps the message of any other 400', () => {
    expect(toFilaErrorBody(new BadRequestException('Bad thing'), registry)).toEqual({
      statusCode: 400,
      message: 'Bad thing',
      code: 'bad_request',
    });
  });
});

describe('toFilaErrorBody: unique violations are scoped to the called resource (Gemini I2)', () => {
  const p2002 = (modelName: string, index: string) =>
    Object.assign(new Error('Invalid `prisma.x.create()` invocation'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      meta: {
        modelName,
        driverAdapterError: { cause: { constraint: { index } } },
      },
    });
  const withTickets = {
    ...registry,
    runtimes: new Map([['tickets', { resource: tickets }]]) as never,
  };

  it('a P2002 of another model under the resource goes to _form', () => {
    const body = toFilaErrorBody(p2002('Person', 'Person_pkey'), withTickets, 'tickets');
    expect(body.errors).toEqual({ _form: ['Has already been taken'] });
  });

  it('its own writable fields are still named', () => {
    const body = toFilaErrorBody(
      p2002('Ticket', 'Ticket_title_assigneeId_key'),
      withTickets,
      'tickets',
    );
    expect(Object.keys(body.errors ?? {}).sort()).toEqual(['assigneeId', 'title']);
  });

  it('an unknown resource name falls back to the unscoped mapping', () => {
    const body = toFilaErrorBody(p2002('Person', 'Person_pkey'), withTickets, 'nope');
    expect(body.errors).toEqual({ id: ['Has already been taken'] });
  });
});

describe('toFilaErrorBody: a protocol body is kept as is', () => {
  it('keeps the status of a default BadGatewayException', () => {
    expect(toFilaErrorBody(new BadGatewayException(), registry)).toMatchObject({ statusCode: 502 });
  });
});

describe('adminPrefixPattern (WP1.2 review I4)', () => {
  const admin = adminPrefixPattern('api', 'admin', ['orders']);

  it('anchors at the global prefix', () => {
    for (const path of ['/api/admin', '/api/admin/orders', '/api/ADMIN/nope']) {
      expect(admin.test(path)).toBe(true);
    }
    for (const path of [
      '/api/users/admin/profile',
      '/admin/orders',
      '/api/administrators',
      '/api/administrators/admin',
      '/other/api/admin',
    ]) {
      expect(admin.test(path)).toBe(false);
    }
  });

  it('works without a global prefix and with a nested path', () => {
    expect(adminPrefixPattern('', 'admin', []).test('/admin/x')).toBe(true);
    expect(adminPrefixPattern('', 'admin', []).test('/x/admin/x')).toBe(false);
    const nested = adminPrefixPattern('/v1/', 'back/office', []);
    expect(nested.test('/v1/back/office/orders')).toBe(true);
    expect(nested.test('/v1/back/orders')).toBe(false);
  });

  it('escapes regex characters in the prefix', () => {
    expect(adminPrefixPattern('a.b', 'admin', []).test('/aXb/admin')).toBe(false);
    expect(adminPrefixPattern('a.b', 'admin', []).test('/a.b/admin')).toBe(true);
  });

  it('with path "" it only covers the generated resources, never the whole app', () => {
    const root = adminPrefixPattern('api', '', ['orders', 'products']);
    for (const path of ['/api/orders', '/api/products/1', '/api/orders/options/customer']) {
      expect(root.test(path)).toBe(true);
    }
    for (const path of ['/api/health', '/api', '/api/ordersx', '/orders']) {
      expect(root.test(path)).toBe(false);
    }
    expect(adminPrefixPattern('api', '', []).test('/api/health')).toBe(false);
  });
});

describe('logEntryOf: what a 5xx logs (review WP2.9 N4)', () => {
  const SECRET = 'scrypt$131072$8$1$deadbeef';

  it('a Prisma error logs its name, code and frames, never its message', () => {
    const error = new Error(
      `Invalid \`prisma.user.create()\` invocation:\n{ data: { passwordHash: "${SECRET}", secret: "x" } }\nUnknown argument \`secret\``,
    );
    error.name = 'PrismaClientValidationError';
    const entry = logEntryOf(error);
    expect(entry.message).toBe(
      'Prisma error: PrismaClientValidationError (message withheld: it can quote the query arguments)',
    );
    expect(JSON.stringify(entry)).not.toContain(SECRET);
    expect(entry.stack).toMatch(/^\s+at /);

    const known = Object.assign(new Error(`… ${SECRET} …`), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2000',
    });
    expect(logEntryOf(known).message).toBe(
      'Prisma error: PrismaClientKnownRequestError P2000 (message withheld: it can quote the query arguments)',
    );
    expect(JSON.stringify(logEntryOf(known))).not.toContain(SECRET);
  });

  it('other errors keep their message and stack', () => {
    const error = new Error('Vault hook failed');
    expect(logEntryOf(error)).toEqual({
      message: 'Unexpected error: Vault hook failed',
      stack: error.stack,
    });
    expect(logEntryOf('boom')).toEqual({ message: 'Unexpected error: boom' });
  });
});
