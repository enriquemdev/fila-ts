import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { adminPrefixPattern, toFilaErrorBody } from './exception.filter.ts';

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
