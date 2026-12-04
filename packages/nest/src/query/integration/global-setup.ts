/**
 * Integration fixture: one Prisma schema made of the example app's schema (verbatim, without its
 * generators) plus `extra.prisma`, generated into `.generated/` (Prisma client + fila metadata via
 * the generator source) and created from scratch in its own Postgres schema (`fila_nest_it`) of
 * `TEST_DATABASE_URL`, so it never touches the tables of the example app's e2e suite.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const DB_SCHEMA = 'fila_nest_it';

const here = new URL('./', import.meta.url);
const generated = new URL('.generated/', here);
const packageRoot = new URL('../../../', import.meta.url);
const exampleSchema = new URL(
  '../../../../../apps/example-api/prisma/schema.prisma',
  import.meta.url,
);
const generatorSource = new URL('../../prisma/generator.ts', import.meta.url);
const prismaBin = fileURLToPath(new URL('node_modules/.bin/prisma', packageRoot));

/** The example schema without its `generator`/`datasource` blocks. */
export function exampleModels(): string {
  return readFileSync(exampleSchema, 'utf8').replace(
    /^(?:generator|datasource)\s+\w+\s*\{[\s\S]*?^\}\s*$/gm,
    '',
  );
}

export default async function setup(): Promise<void> {
  const url = process.env.FILA_IT_DATABASE_URL;
  if (!url) throw new Error('FILA_IT_DATABASE_URL is not set');

  rmSync(generated, { recursive: true, force: true });
  const schemaDir = new URL('schema/', generated);
  mkdirSync(schemaDir, { recursive: true });
  writeFileSync(
    new URL('base.prisma', schemaDir),
    [
      'generator client {',
      '  provider            = "prisma-client"',
      '  output              = "../client"',
      '  moduleFormat        = "esm"',
      '  importFileExtension = "ts"',
      '}',
      '',
      'generator fila {',
      // The generator's source, run by Node's type stripping: the same code as the bin, unbuilt.
      `  provider = "node ${fileURLToPath(generatorSource)}"`,
      '  output   = "../fila"',
      '}',
      '',
      'datasource db {',
      '  provider = "postgresql"',
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(new URL('example.prisma', schemaDir), exampleModels());
  writeFileSync(new URL('extra.prisma', schemaDir), readFileSync(new URL('extra.prisma', here)));

  // `migrate diff` prints nothing without a datasource URL in the config, even though it does not
  // connect to it.
  writeFileSync(
    new URL('prisma.config.ts', generated),
    "export default { schema: './schema', datasource: { url: 'postgresql://unused@localhost:1/unused' } };\n",
  );
  const schemaPath = fileURLToPath(schemaDir);
  const sqlPath = fileURLToPath(new URL('schema.sql', generated));
  const env = { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' };
  const cwd = fileURLToPath(generated);
  execFileSync(prismaBin, ['generate', '--schema', schemaPath], { cwd, env, stdio: 'pipe' });
  execFileSync(
    prismaBin,
    ['migrate', 'diff', '--from-empty', '--to-schema', schemaPath, '--script', '-o', sqlPath],
    { cwd, env, stdio: 'pipe' },
  );
  const sql = readFileSync(sqlPath, 'utf8');
  if (!sql.includes('CREATE TABLE')) throw new Error('prisma migrate diff produced no SQL');

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(
      `DROP SCHEMA IF EXISTS "${DB_SCHEMA}" CASCADE; CREATE SCHEMA "${DB_SCHEMA}"; SET search_path TO "${DB_SCHEMA}";\n${sql}`,
    );
  } finally {
    await client.end();
  }
}
