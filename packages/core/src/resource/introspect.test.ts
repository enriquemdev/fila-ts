import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decimalString, protocolString } from '../protocol/values.ts';
import { describeZodField } from './introspect.ts';

describe('describeZodField', () => {
  it.each([
    ['string', z.string(), { type: 'string', nullable: false }],
    ['protocolString', protocolString({ max: 10 }).trim(), { type: 'string', nullable: false }],
    ['email', z.email(), { type: 'string', nullable: false }],
    ['uuid', z.uuid(), { type: 'string', nullable: false }],
    ['iso datetime', z.iso.datetime(), { type: 'datetime', nullable: false }],
    ['iso date', z.iso.date(), { type: 'date', nullable: false }],
    ['Date object', z.date(), { type: 'datetime', nullable: false }],
    ['number', z.number(), { type: 'number', numberKind: 'float', nullable: false }],
    [
      'number().int()',
      z.number().int().min(0),
      { type: 'number', numberKind: 'int', nullable: false },
    ],
    ['z.int()', z.int(), { type: 'number', numberKind: 'int', nullable: false }],
    ['z.int32()', z.int32(), { type: 'number', numberKind: 'int', nullable: false }],
    ['decimalString', decimalString(), { type: 'number', numberKind: 'decimal', nullable: false }],
    ['boolean', z.boolean().default(true), { type: 'boolean', nullable: false }],
    ['enum', z.enum(['a', 'b']), { type: 'enum', values: ['a', 'b'], nullable: false }],
    ['string literal', z.literal('only'), { type: 'enum', values: ['only'], nullable: false }],
    ['nullable', z.string().nullable(), { type: 'string', nullable: true }],
    ['optional', z.number().optional(), { type: 'number', numberKind: 'float', nullable: true }],
    [
      'nullish + transform',
      z
        .string()
        .nullish()
        .transform((v) => v || null),
      { type: 'string', nullable: true },
    ],
    ['pipe', z.string().trim().pipe(z.email()), { type: 'string', nullable: false }],
    ['preprocess', z.preprocess((v) => v, z.boolean()), { type: 'boolean', nullable: false }],
    ['readonly + catch', z.string().catch('x').readonly(), { type: 'string', nullable: false }],
    ['number literal', z.literal(1), { type: undefined, nullable: false }],
    ['object', z.object({ a: z.string() }), { type: undefined, nullable: false }],
    ['array', z.array(z.string()), { type: undefined, nullable: false }],
    ['union', z.union([z.string(), z.number()]), { type: undefined, nullable: false }],
    ['unknown', z.unknown(), { type: undefined, nullable: false }],
  ])('%s', (_label, schema, expected) => {
    expect(describeZodField(schema)).toEqual(expected);
  });
});
