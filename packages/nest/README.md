# @fila-ts/nest

NestJS side of fila-ts: generated CRUD endpoints with whitelisted querying (the module itself lands
in WP1.2). This package also holds everything that talks Prisma, so a Prisma upgrade stays local:
the **metadata generator**, the **query compiler**, the **error mapping** and the **record
serializer** (WP1.1). Normative behaviour: [`docs/protocol.md`](../../docs/protocol.md).

## Prisma metadata generator

The Prisma 7 client does not expose enough metadata at runtime (spike S1), so fila-ts ships its own
generator. Add it next to the client generator; `prisma generate` writes `metadata.ts`:

```prisma
generator fila {
  provider = "fila-prisma-generator"   // bin of @fila-ts/nest
  output   = "../src/generated/fila"   // default; keep it git-ignored like the client
  // exportName = "filaMetadata"       // optional
  // fileName   = "metadata.ts"        // optional
}
```

```ts
import { filaMetadata } from './generated/fila/metadata.js';
// export const filaMetadata = { models, enums, constraints } as const satisfies ModelMetadata;
```

- Output: core's `ModelMetadata` — models and fields in schema order (kind, type, nullability,
  list, id, unique, default, `@updatedAt`, `@db.*`, `@map`, relations with their foreign keys) and
  enums.
- `constraints`: database constraint name → fields, for P2002 (Prisma 7 with driver adapters only
  reports the constraint name). Names come from `map:` or from Prisma's Postgres convention
  (`{table}_pkey`, `{table}_{columns}_key`, `{table}_{columns}_fkey`, truncated to 63 bytes like
  Prisma does). The DMMF does not expose `@relation(map: …)`, so a renamed foreign key is listed
  under its default name (P2003 is a generic 409 anyway).
- The file imports `type ModelMetadata` from `@fila-ts/core`, so the host type-checks it.
- Run `prisma generate` after every schema change (`migrate dev` no longer runs it in Prisma 7).
- The bin (`bin/fila-prisma-generator.js`) loads `dist/prisma-generator.js`: in this monorepo,
  turbo builds `@fila-ts/nest` before `example-api#generate`.

Programmatic API (for tests and tools): `buildModelMetadata(dmmf.datamodel)`,
`renderMetadataModule(metadata, { source?, exportName? })`, `constraintName(table, columns,
'key' | 'fkey')`, `primaryKeyName(table)`.

## Query compiler

`parseListQuery` (core) validates the query string against the whitelist; the compiler turns the
result into Prisma arguments. Build one compiler per resource at startup — it cross-checks the
whitelist with the metadata and throws `QueryCompileError` on any mismatch:

```ts
const whitelist = deriveWhitelist(orders, filaMetadata);
const compiler = createListQueryCompiler(whitelist, filaMetadata);

const parsed = parseListQuery(request.query, whitelist); // 400 body on error
if (!parsed.ok) throw new BadRequestException(parsed.error);
const { findMany, count } = compiler.list(parsed.value, { scope });
const [rows, total] = await prisma.$transaction([
  prisma.order.findMany(findMany),
  prisma.order.count(count),
]);
```

| Export | What it does |
|---|---|
| `createListQueryCompiler(whitelist, metadata)` | `{ list(query, { scope? }), where(filters, terms?), orderBy(sort), select, whitelist }` |
| `compileListQuery(query, whitelist, { metadata, scope? })` | One-off form of the above |
| `compileSelect(whitelist)` | `select` of every record: schema keys + each `belongsTo` with its `select` (use it for get/create/update/delete too) |
| `compileSearchWhere(terms, fields)` | Search semantics (§6) on a model's own string fields, for `options/:relation?search=` |
| `andWhere(...parts)` | ANDs `where` fragments (skips `undefined`/`{}`, flattens `AND`) and checks each with `assertWhere`. For `findFirst`/`count`; **not** for `update`/`delete`, whose `where` must be a unique input (`{ id, AND: [scope] }`; WP1.1 review I1, helper due in WP1.2) |
| `assertWhere(where)` | Fails closed on a server-built `where`/scope that Prisma would silently widen: `undefined` values at any depth, a Promise, a class instance, functions. `list()` runs it on `scope`. |
| `QueryCompileError` | An invariant `parseListQuery` guarantees was broken: a server bug → 500 |
| Types | `CompiledListQuery`, `FindManyArgs`, `WhereInput`, `OrderByInput`, `SelectInput`, `ListQueryOptions` |

Semantics (protocol §4–§6), all verified against Postgres in the integration suite:

- **Strings**: case-insensitive (`mode: 'insensitive'`, only on `string` fields — never enums or
  ids). `eq`/`ne`/`contains`/`ncontains`/`startswith`/`endswith` and search terms are literal
  (`escapeLike`: Prisma compiles them to `ILIKE`); `in`/`nin` are not escaped (`LOWER(col) IN …`).
- **NULL**: negative operators (`ne`, `nin`, `ncontains`) also match NULL — a nullable column, or
  no related record through an optional relation. The compiler emits the NULL branches explicitly
  (`NOT` alone loses them to SQL's three-valued logic) and only where the metadata says they can
  exist (Prisma rejects `null` on required columns and `is: null` on required relations). This is
  why the compiler needs the metadata.
- `in: []` matches nothing (`{ id: { in: [] } }`), `nin: []` matches everything; `between` with a
  `null` side is open.
- **Dates**: a day is the whole UTC day `[start, end)` (table in §5.3), for `@db.Date` and
  `DateTime`; the end of `9999-12-31` is expressed as `≤ 9999-12-31T23:59:59.999Z`. Instants are
  compared as is.
- **Numbers**: `Decimal` values stay canonical strings (no float rounding); `BigInt` as safe
  integers.
- **Relations**: `rel.attr` paths compile to `{ rel: { is: … } }`; sorting to `{ rel: { attr } }`.
- **Search**: every term must match some searchable field (AND of ORs), relations included.
- **Sort**: empty → `defaultSort`; `id asc` is always appended unless the client sorts by `id`.
- **Scope**: ANDed with everything; `count` gets the same `where` as `findMany`.
- Defense in depth: every path is looked up in the whitelist `Map`s, operators and value types are
  re-checked, pagination is bounded; unexpected input throws `QueryCompileError`.

`getMany` needs nothing special: it is a list with `filters=[{ field: 'id', operator: 'in', … }]`
(§10.2).

## Prisma errors

`prismaErrorToFilaError(error, metadata)` → `FilaErrorBody | undefined` (duck-typed: works with any
copy of the host's client; `undefined` for non-Prisma errors):

| Prisma | Response |
|---|---|
| P2002 | 422 `unique`, `Has already been taken` under each field of the constraint (via `metadata.constraints`; `_form` if unknown) |
| P2025 | 404 `not_found` |
| P2003 | 409 `conflict`, generic message |
| anything else (validation, unknown, init…) | 500 `internal`, generic message |

Prisma messages are never forwarded (they can contain queries, schema or source excerpts): log the
original error server-side. Also exported: `isPrismaError`, `uniqueFields(meta, metadata)`,
`UNIQUE_MESSAGE`.

## Record serializer

`createRecordSerializer(whitelist, metadata)` → `(row) => JsonRecord`: only the whitelisted keys
(record schema + each `belongsTo` with its `select`, or `null`), with `Decimal` → canonical string
(`"49.9"`), `BigInt` → string, `DateTime` → `toISOString()`, `@db.Date` → `YYYY-MM-DD`, `Bytes` →
base64. `toJsonValue(value)` converts a single value without metadata.

## Tests

- `pnpm test`: unit tests (no database), including the attack table (parse → compile).
- `pnpm test:e2e`: integration suite against Postgres (`TEST_DATABASE_URL`, read from the
  environment or `apps/example-api/.env`). It combines the example schema with
  `src/query/integration/extra.prisma`, generates the client and the metadata into
  `src/query/integration/.generated/` (git-ignored) and creates the tables from scratch in their
  own Postgres schema `fila_nest_it`, so it never touches the example app's tables.
