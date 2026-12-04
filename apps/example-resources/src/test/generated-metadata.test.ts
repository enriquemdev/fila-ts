/**
 * WP1.1: the metadata fila-prisma-generator writes for the example schema
 * (apps/example-api/src/generated/fila/metadata.ts, produced by `pnpm db:generate` / turbo
 * `generate`) derives every example whitelist without issues, and equals what the test-only
 * schema reader returns — so `resources.test.ts`, which still uses the reader, tests the real
 * metadata.
 */
import { readFileSync } from 'node:fs';
import { deriveWhitelist, type ModelMetadata } from '@fila-ts/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { exampleResources } from '../index.ts';
import { parsePrismaSchema } from './prisma-schema.ts';

const generatedUrl = new URL(
  '../../../example-api/src/generated/fila/metadata.ts',
  import.meta.url,
);
const schemaUrl = new URL('../../../example-api/prisma/schema.prisma', import.meta.url);

let generated: ModelMetadata;

beforeAll(async () => {
  try {
    ({ filaMetadata: generated } = (await import(generatedUrl.href)) as {
      filaMetadata: ModelMetadata;
    });
  } catch (error) {
    throw new Error(
      `Generated metadata not found (${generatedUrl.pathname}): run \`pnpm db:generate\` first`,
      { cause: error },
    );
  }
});

/** The reader omits empty relation lists (`relationFromFields: []` on back-relations). */
function normalize(metadata: ModelMetadata): unknown {
  return JSON.parse(
    JSON.stringify(metadata, (_key, value) =>
      Array.isArray(value) && value.length === 0 ? undefined : value,
    ),
  );
}

describe('generated metadata of the example schema', () => {
  it.each(exampleResources.map((resource) => [resource.name, resource] as const))(
    '%s derives its whitelist without issues',
    (_name, resource) => {
      expect(() => deriveWhitelist(resource, generated)).not.toThrow();
    },
  );

  it('is structurally equal to the schema reader output', () => {
    const read = parsePrismaSchema(readFileSync(schemaUrl, 'utf8'));
    expect(normalize(generated)).toEqual(normalize(read));
  });

  it('maps every unique constraint for P2002', () => {
    expect(generated.constraints).toMatchObject({
      User_email_key: { model: 'User', kind: 'unique', fields: ['email'] },
      Customer_email_key: { model: 'Customer', kind: 'unique', fields: ['email'] },
      Product_sku_key: { model: 'Product', kind: 'unique', fields: ['sku'] },
      Order_reference_key: { model: 'Order', kind: 'unique', fields: ['reference'] },
      OrderItem_pkey: { model: 'OrderItem', kind: 'primaryKey', fields: ['id'] },
    });
  });
});
