import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { customerSchema, customerUpdateSchema } from './customer.schema.js';

describe('customerSchema', () => {
  it('is the same file the web form uses (no drift until it moves to @fila-ts/core)', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(read('../../../example-web/src/resources/customers/customer.schema.ts')).toBe(
      read('./customer.schema.ts'),
    );
  });

  it('normalises input', () => {
    expect(
      customerSchema.parse({ name: ' Ada ', email: ' ADA@Example.org ', phone: ' ', extra: 1 }),
    ).toEqual({ name: 'Ada', email: 'ada@example.org', phone: null });
    expect(
      customerSchema.parse({ name: 'Ada', email: 'a@b.co', phone: '+34 600 000 000' }),
    ).toEqual({ name: 'Ada', email: 'a@b.co', phone: '+34 600 000 000' });
  });

  it('PATCH schema keeps absent fields absent', () => {
    expect(customerUpdateSchema.parse({ name: 'Bob' })).toEqual({ name: 'Bob' });
    expect(customerUpdateSchema.parse({ phone: '' })).toEqual({ phone: null });
  });
});
