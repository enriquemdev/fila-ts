/**
 * fila-ts Prisma generator (spike S1): writes `metadata.ts` with the `ModelMetadata` of the host's
 * schema. Run by `prisma generate` through the package's `fila-prisma-generator` bin:
 *
 * ```prisma
 * generator fila {
 *   provider = "fila-prisma-generator"
 *   output   = "../src/generated/fila"   // default
 * }
 * ```
 *
 * Optional config: `exportName` (default `filaMetadata`), `fileName` (default `metadata.ts`).
 * This module starts the generator process when imported; it is not part of the package index.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import helper from '@prisma/generator-helper';
import { buildModelMetadata, type DmmfDatamodelLike } from './dmmf-metadata.ts';
import { renderMetadataModule } from './render-metadata.ts';

// `@prisma/generator-helper` only ships CommonJS: named imports fail in ESM (S1 §1).
const { generatorHandler } = helper;

export const GENERATOR_NAME = 'fila-prisma-generator';
const DEFAULT_OUTPUT = '../src/generated/fila';

generatorHandler({
  onManifest: () => ({
    prettyName: 'fila-ts metadata',
    defaultOutput: DEFAULT_OUTPUT,
  }),
  async onGenerate(options) {
    const output = options.generator.output?.value;
    if (!output) throw new Error(`${GENERATOR_NAME}: no output directory`);
    const config = options.generator.config;
    const fileName = stringConfig(config.fileName) ?? 'metadata.ts';
    if (!/^[\w.-]+\.ts$/.test(fileName)) {
      throw new Error(`${GENERATOR_NAME}: fileName must be a plain .ts file name`);
    }
    const metadata = buildModelMetadata(options.dmmf.datamodel as DmmfDatamodelLike);
    const schemaPath = options.schemaPath
      ? path.relative(output, options.schemaPath).split(path.sep).join('/')
      : undefined;
    const exportName = stringConfig(config.exportName);
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, fileName),
      renderMetadataModule(metadata, {
        ...(schemaPath ? { source: schemaPath } : {}),
        ...(exportName ? { exportName } : {}),
      }),
    );
  },
});

function stringConfig(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}
