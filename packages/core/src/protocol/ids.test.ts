import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  bulkRequestSchema,
  ID_REQUIRED_MESSAGE,
  type IdCodec,
  type IdKind,
  intId,
  type RecordId,
  stringId,
  uuidId,
} from './ids.ts';
import { MAX_BULK_IDS } from './limits.ts';

const parsed = <T extends string | number>(
  codec: IdCodec<'int' | 'uuid' | 'string', T>,
  segment: string,
) => {
  const result = codec.parse(segment);
  return result.ok ? result.value : undefined;
};

describe('intId', () => {
  const codec = intId();

  it('is typed as number', () => {
    expectTypeOf(codec).toEqualTypeOf<IdCodec<'int', number>>();
  });

  it.each([
    ['1', 1],
    ['42', 42],
    ['2147483647', 2_147_483_647],
    ['2147483648', undefined],
    ['0', undefined],
    ['007', undefined],
    ['-1', undefined],
    ['+1', undefined],
    ['0x2', undefined],
    [' 1 ', undefined],
    ['1 ', undefined],
    ['1.0', undefined],
    ['1e3', undefined],
    ['', undefined],
    ['１', undefined], // full-width digit
    ['99999999999', undefined],
  ])('route %j → %j', (segment, expected) => {
    expect(parsed(codec, segment)).toBe(expected);
  });

  it.each([
    [1, true],
    [2_147_483_647, true],
    [0, false],
    [-5, false],
    [1.5, false],
    ['1', false],
    [true, false],
    [[1], false],
    [null, false],
  ])('body %j → %s (never coerces)', (value, ok) => {
    expect(codec.schema.safeParse(value).success).toBe(ok);
  });

  it.each([
    [7, 7],
    ['7', 7],
    ['07', undefined],
    [' 7', undefined],
    ['0x7', undefined],
    [true, undefined],
  ])('filter value %j → %j (canonical strings accepted)', (value, expected) => {
    const result = codec.filterSchema.safeParse(value);
    expect(result.success ? result.data : undefined).toBe(expected);
  });

  it('formats ids as route segments', () => {
    expect(codec.format(12)).toBe('12');
  });
});

describe('uuidId', () => {
  const codec = uuidId();
  const id = '550e8400-e29b-41d4-a716-446655440000';

  it.each([
    [id, id],
    [id.toUpperCase(), id],
    [`{${id}}`, undefined],
    [id.replaceAll('-', ''), undefined],
    [` ${id}`, undefined],
    ['not-a-uuid', undefined],
  ])('route %j → %j', (segment, expected) => {
    expect(parsed(codec, segment)).toBe(expected);
  });

  it('normalizes body ids to lower case and rejects non-strings', () => {
    expect(codec.schema.parse(id.toUpperCase())).toBe(id);
    expect(codec.schema.safeParse(123).success).toBe(false);
  });
});

describe('stringId', () => {
  it.each([
    ['abc', 'abc'],
    ['ck1234567890', 'ck1234567890'],
    ['with space', 'with space'],
    [' lead', undefined],
    ['trail ', undefined],
    ['', undefined],
    ['tab\there', undefined],
    ['nul\u0000', undefined],
    ['x'.repeat(255), 'x'.repeat(255)],
    ['x'.repeat(256), undefined],
  ])('route %j → %j', (segment, expected) => {
    expect(parsed(stringId(), segment)).toBe(expected);
  });

  it('applies maxLength and pattern', () => {
    const codec = stringId({ maxLength: 5, pattern: /^[a-z]+$/ });
    expect(parsed(codec, 'abc')).toBe('abc');
    expect(parsed(codec, 'abcdef')).toBeUndefined();
    expect(parsed(codec, 'ABC')).toBeUndefined();
    expect(codec.schema.safeParse('ABC').success).toBe(false);
  });
});

describe('missing ids (WP1.6 review N10)', () => {
  it.each([
    ['int', intId()],
    ['uuid', uuidId()],
    ['string', stringId()],
  ] as const)(
    '%s: undefined and null say "Required", other types keep the codec message',
    (_k, codec) => {
      for (const input of [undefined, null]) {
        const result = codec.schema.safeParse(input);
        expect(result.success ? 'ok' : result.error.issues[0]?.message).toBe('Required');
      }
      const wrongType = codec.schema.safeParse(true);
      expect(wrongType.success ? 'ok' : wrongType.error.issues[0]?.message).toMatch(/^Expected/);
    },
  );

  // One rule (WP1.7 review I3): `Required` only for undefined/null in `schema` (a write body);
  // filters and list items answer with the codec's format message.
  it.each([
    ['int', intId()],
    ['uuid', uuidId()],
    ['string', stringId()],
  ] as const)('%s: only `schema` says "Required"', (_k, codec) => {
    const message = (schema: IdCodec['schema'], input: unknown) => {
      const result = schema.safeParse(input);
      return result.success ? 'ok' : result.error.issues[0]?.message;
    };
    for (const input of [undefined, null]) {
      expect(message(codec.schema, input)).toBe(ID_REQUIRED_MESSAGE);
      expect(message(codec.filterSchema, input)).toMatch(/^Expected/);
      expect(message(codec.itemSchema, input)).toMatch(/^Expected/);
    }
    // The bulk body reports a null element as a bad value, not as a missing field.
    const bulk = bulkRequestSchema(codec as IdCodec<IdKind, RecordId>).safeParse({ ids: [null] });
    expect(bulk.success ? 'ok' : bulk.error.issues[0]?.message).toMatch(/^Expected/);
  });

  it('keeps `ids` of a bulk body strict: no coercion of canonical strings', () => {
    expect(bulkRequestSchema(intId()).safeParse({ ids: ['7'] }).success).toBe(false);
  });
});

describe('bulkRequestSchema', () => {
  const schema = bulkRequestSchema(intId());

  it('accepts 1..MAX_BULK_IDS ids and removes repeats', () => {
    expect(schema.parse({ ids: [3, 1, 3] })).toEqual({ ids: [3, 1] });
    expect(
      schema.safeParse({ ids: Array.from({ length: MAX_BULK_IDS }, (_, i) => i + 1) }).success,
    ).toBe(true);
  });

  it.each([
    ['no ids', {}],
    ['empty', { ids: [] }],
    ['too many', { ids: Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => i + 1) }],
    ['coercion attempts (N2)', { ids: [true, [999999], ' 77 '] }],
    ['numeric strings', { ids: ['1'] }],
    ['unknown keys', { ids: [1], data: {} }],
    ['not an object', [1, 2]],
  ])('rejects %s', (_label, body) => {
    expect(schema.safeParse(body).success).toBe(false);
  });
});
