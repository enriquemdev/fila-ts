import {
  BadGatewayException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { fixtureMetadata } from '../query/test/fixtures.ts';
import { toFilaErrorBody } from './exception.filter.ts';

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

describe('toFilaErrorBody: a protocol body is kept as is', () => {
  it('keeps the status of a default BadGatewayException', () => {
    expect(toFilaErrorBody(new BadGatewayException(), registry)).toMatchObject({ statusCode: 502 });
  });
});
