# @fila-ts/nest

NestJS side of fila-ts: `FilaModule` generates the CRUD endpoints of the admin protocol, with
whitelisted querying, validation, scopes and hooks (WP1.2). This package also holds everything that talks Prisma, so a Prisma upgrade stays local:
the **metadata generator**, the **query compiler**, the **error mapping** and the **record
serializer** (WP1.1). Normative behaviour: [`docs/protocol.md`](../../docs/protocol.md).

## FilaModule

One import mounts the admin API of every resource: a generated controller per resource, validation,
the protocol's error bodies, `scope` and hooks (docs/protocol.md §2, §9–§11).

### Setup

```ts
// fila.config.ts
import { customers, orders, products } from '@my-app/resources'; // shared with the Next app
import { defineResourceServer, type FilaModuleForRootAsyncOptions } from '@fila-ts/nest';
import { filaMetadata } from '../generated/fila/metadata.js'; // fila-prisma-generator
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

declare module '@fila-ts/nest' {
  interface FilaRegister {
    user: AppUser;                  // type of getUser, scope and hook contexts
    tx: Prisma.TransactionClient;   // type of `tx` in hooks
  }
}

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: [
    customers,
    products,
    defineResourceServer<typeof orders, AppUser, Prisma.OrderWhereInput>(orders, {
      scope: ({ user }) => (user.isAdmin ? undefined : { customer: { ownerId: user.id } }),
    }),
  ],
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService],
  useFactory: (prisma: PrismaService) => ({
    prisma,
    getUser: (ctx) => ctx.switchToHttp().getRequest().user ?? null,
  }),
};

// app.module.ts
@Module({
  imports: [PrismaModule, FilaModule.forRootAsync(filaOptions)],
  providers: [
    // Optional: also answer unknown routes, malformed JSON and too-large bodies under the admin
    // prefix with the protocol body (other routes keep Nest's default handling). The prefix is
    // `/{globalPrefix}/{path}` read from the app (`app.setGlobalPrefix`), anchored at the start.
    // With `path: ''` it covers only the routes of your generated resources, not the whole app.
    { provide: APP_FILTER, useExisting: FilaExceptionFilter },
  ],
})
export class AppModule {}
```

With `app.setGlobalPrefix('api')`, the resources live at `/api/admin/<resource>`.

### Options

`FilaModule.forRoot(options)` or `FilaModule.forRootAsync({ ...static, inject, useFactory })`.

| Option | Kind | Default | |
|---|---|---|---|
| `prisma` | runtime | — (required) | A `PrismaClient` (or `$extends`-ed one). Delegates are looked up by model (`Order` → `prisma.order`) and checked when the module starts |
| `getUser(ctx)` | runtime | — (required) | Resolves the user; see below |
| `transaction` | runtime | Prisma's | `{ maxWait?, timeout? }` (ms) of the write transactions |
| `resources` | static | — (required, ≥ 1) | Each resource once, bare or wrapped by `defineResourceServer` |
| `metadata` | static | — (required) | `filaMetadata` from the generator; cross-checked with every resource |
| `path` | static | `'admin'` | Prefix under the global prefix; `''` mounts at its root |
| `isGlobal` | static | `false` | Nest global module |
| `maxPerPage` | static | `MAX_PER_PAGE` (100) | Page cap of every resource without `table.maxPerPage`, 1…`HARD_MAX_PER_PAGE` (1000); bulk ids follow it. Pass the same value to `FilaPanel maxPerPage` (protocol §20.10) |
| `export` | runtime | — | CSV export defaults and audit: `{ maxRows?, bom?, batchSize?, onExport?(event) }` (protocol §20, `docs/usage.md#csv-export`) |

Runtime options may come from `useFactory`. The static ones are always given directly (also in
`forRootAsync`), because the controllers and whitelists are built from them when the module is
defined.

**Startup validation.** `forRoot`/`forRootAsync` collect every problem and throw them together as
one `ResourceDefinitionError` (from core): a missing or malformed `metadata`, an empty `resources`,
a bad `path`, a resource registered twice, a non-function `scope`/hook, a non-boolean `controller`,
every whitelist ↔ metadata mismatch (unknown fields, a filtered `String @db.Uuid`, a select that
is not a column…), and every `belongsTo` whose target is not registered (or is a different object
than the one the relation points to). When the module initializes, it also checks that `prisma`
has `$transaction` and a delegate per model, and that `getUser` is a function. A bad resource never
reaches runtime as a 500.

### Resources

- A bare resource (from the shared package) gets a controller with no scope and no hooks.
- `defineResourceServer(resource, { scope?, hooks?, controller? })` adds the server-only half. It
  lives in the API, never in the shared package.
- `controller: false` registers the resource **without** generating its routes. It still counts as
  a `belongsTo` target, so its `scope` filters `options/:relation` and the foreign keys other
  resources write. Use it for a resource that keeps a hand-written controller. Every `belongsTo` target must be registered, with or without a
  controller.
- `FilaService` (injectable) exposes `version`, `path`, `metadata` and `resources`
  (`{ name, controller }[]`). Each generated controller is named `<Pascal>FilaController` and
  carries the resource name under the metadata key `FILA_RESOURCE`.

### `getUser` and `scope`

`FilaGuard` runs first on every generated endpoint:

1. `getUser(ctx)`; if it returns anything falsy (`null`, `undefined`, `false`, `0`, `''`) → **401** `unauthorized`, before parsing the
   query or touching the database. If it **throws**, the error propagates unchanged: an
   `HttpException` keeps its status, anything else is a generic 500. Throw an
   `UnauthorizedException` yourself if you want a 401 there.
2. A `POST`/`PUT`/`PATCH` whose `Content-Type` is not `application/json` → **415**.

Unknown routes under the admin path also go through the guard (401 without a user, 404 with one), so
they do not reveal which resources exist. To answer 401 **before the body parser** (a malformed or
oversized JSON body is otherwise 400/413 even without a user), install the middleware before
`init()`, after CORS: `app.use(app.get(FilaAuthMiddleware).handler)`; `FilaGuard` then reuses the
user and `getUser` runs once. See `docs/protocol.md` §11.1.

There is no "public" mode: a demo writes `getUser: () => ({ id: 'demo' })`.

`scope({ user, resource, operation, execution })` returns a Prisma `where` (or `undefined` for no
restriction). It is checked with `assertWhere` (fails closed on `undefined` values, Promises, class
instances…) and ANDed with everything:

| Operation | Effect of the scope |
|---|---|
| `list` (and `count`, getMany) | Only rows inside it; `total` counts the same rows |
| `get`, `update`, `delete` | A record outside it is 404 (`update`/`delete` use `uniqueWhere`) |
| `bulkDelete` | Ids outside it are not deleted nor counted |
| `create`, `update` | The written record is read back in the transaction; outside the scope → rollback and **403** `forbidden` |
| `options/:relation`, foreign keys in a body | The **target** resource's scope: an id outside it → 422 on the foreign key field. `relations.<name>.scope` narrows or replaces it per relation (protocol §19.3) |

Reads through a relation (embedded `customer`, `customer.name` filters/sort/search) apply only the
parent's scope (protocol §11.2).

### Hooks and the transaction

```ts
defineResourceServer(orders, {
  hooks: {
    beforeCreate: (data, { user }) => ({ ...data, createdById: user.id }),
    beforeUpdate: (data, { record }) => data,             // record: the current one, serialized
    afterSave: async (record, { tx }) => { await tx.auditLog.create({ data: { … } }); },
    beforeDelete: (record) => { if (record.status === 'paid') throw new ConflictException('Paid'); },
    afterDelete: (record, { tx }) => { … },
  },
});
```

- Each write (`create`, `update`, `delete`, `bulk/delete`) is **one interactive transaction**;
  every hook runs inside it, after body validation, and gets `tx` (the transaction client) in its
  context. Writes through `tx` commit or roll back with the record; the global client would escape
  the transaction.
- Throwing in any hook rolls everything back. An `HttpException` keeps its status (e.g. 409 to veto
  a delete); anything else is a 500. So `afterSave`/`afterDelete` are not the place for emails or
  queues.
- `beforeCreate`/`beforeUpdate` must return the data to write (an object; otherwise 500) and may add
  columns. Foreign keys are checked against the target's scope before the hook runs.
- Keys declared in the resource's `virtual` (write-only inputs such as a password) are not in `data`:
  they arrive in `context.virtual` (frozen; a key that was not sent is absent) for `beforeCreate`,
  `beforeUpdate` and `afterSave`, and are stripped again from what a hook returns, so they never reach
  Prisma or a response (protocol §19.1).
- Order on create: FK check → `beforeCreate` → insert → read back inside the scope → `afterSave`.
  Update: load the current record in the scope (404) → FK check → `beforeUpdate` → update → read
  back → `afterSave`.
- Bulk delete runs `beforeDelete`/`afterDelete` per record (loaded by id order); one veto → nothing
  is deleted.
- `list` runs `findMany` + `count` in one `RepeatableRead` transaction, so `total` matches `data`.

### Policies and `GET /_me`

```ts
defineResourceServer<typeof orders, AppUser>(orders, {
  policy: {
    before: (user) => (user.superAdmin ? true : undefined), // Gate::before
    viewAny: () => true,
    view: () => true,
    create: (user) => user.role === 'admin',
    update: (user) => user.role === 'admin',
    delete: (user, order) => user.role === 'admin' && order.status === 'pending',
    deleteAny: (user) => user.role === 'admin',
    fields: { notes: (user) => user.role === 'admin' }, // opt-in field writes
  },
  listRecordAbilities: true, // default; false omits $abilities in lists
});
FilaModule.forRoot({ …, strictPolicies: false, describeUser: (user) => ({ id: user.id, name: user.name }) });
```

- Evaluated on every request with `checkAbility` (`@fila-ts/core`): **401 → 404 (route, id, scope) →
  403 (policy) → 422 (body)**. Bodies of `create`/`update`/`bulk/delete` are validated in
  `FilaResourceService`, after the policy, so a user without permission gets 403 for any body.
- With a policy, a missing rule denies; without one everything is allowed unless `strictPolicies`.
  `fields` is opt-in (denied keys are dropped before validation). The policy is checked at startup
  (unknown rules, actions or fields → `ResourceDefinitionError`).
- `options/:relation` needs `viewAny || create` on the parent and `viewAny` on the target; bulk delete
  needs `deleteAny` and deletes (and counts) only the records `delete` allows.
- Records carry `$abilities` (lists unless `listRecordAbilities: false`; `get`/`create`/`update`
  always, with `fields`). `GET /{path}/_me` answers `{ user, resources }` (`meResponseSchema`): the
  known keys of `describeUser` and the resource abilities of every resource with a controller.
- Rules are called with the record as the API returns it; keep them cheap (they run per row in lists).

### Endpoints

Under `/{globalPrefix}/{path}/{resource}` (e.g. `/api/admin/orders`):

| Method | Route | Body | Response |
|---|---|---|---|
| `GET` | `/` | — (`?page&perPage&sort&search&filters`, protocol §4) | 200 `{ data, total }` |
| `GET` | `/:id` | — | 200 record |
| `POST` | `/` | `resource.input` | 201 record |
| `PATCH` | `/:id` | `resource.update` (partial) | 200 record |
| `DELETE` | `/:id` | — | 200 the deleted record |
| `POST` | `/bulk/delete` | `{ ids }` (1 … the page cap, `MAX_BULK_IDS` by default, strict) | 200 `{ count }` |
| `GET` | `/options/:relation` | — (see below) | 200 `{ data: { value, label }[] }` |
| `GET`, `HEAD` | `/export/csv` | — (`?sort&search&filters&trashed`, protocol §20) | 200 `text/csv`, streamed (only with `defineResourceServer(resource, { export })`; 404 otherwise) |

Records contain exactly the keys of the resource's schema plus each `belongsTo` with its `select`
(or `null`), serialized as in [Record serializer](#record-serializer). A malformed route id (per the
resource's id codec) is a 404, like a missing one.

**`options/:relation`** (`:relation` is the `belongsTo` name, e.g. `orders/options/customer`):

- no parameters → the first `MAX_OPTIONS` (50) target records, by `titleAttribute` asc, then `id`;
- `?search=ada lovelace` → same order and limit, every term matching some `searchFields` field of the
  relation (protocol §6);
- `?ids=3&ids=7` → the labels of those ids: **one `ids` parameter per id** (a comma never splits,
  string ids may contain one), at most `MAX_IN_VALUES` (100), each in the target codec's canonical
  form (`01` is rejected), duplicates removed; only the ones inside the target's scope are returned,
  in no guaranteed order;
- `search` with `ids`, a repeated `search`, an unknown parameter or a malformed id → 400
  `invalid_query` (`errors` under `ids.<n>`, `search`, `ids` or the parameter name); an unknown
  relation → 404;
- `label` is `String(titleAttribute)`, or `#<id>` when the title is null or empty. Build the query
  with core's `serializeOptionsQuery({ search?, ids? })`; the server parses it with
  `parseOptionsQuery`.

### Errors

Every error of a generated endpoint (and, with the global filter, of any route under the admin
prefix) has the protocol body `{ statusCode, message, errors?, code? }`:

| Status | `code` | When | `errors` |
|---|---|---|---|
| 400 | `invalid_query` | Query string outside the protocol or the whitelist (unknown/repeated param, field, operator, `perPage` > 100…) | per parameter/path: `sort`, `filters.0.field`, `ids.1` |
| 400 | `bad_request` | Malformed JSON (global filter only); a `FilaValidationPipe` on a query/param of a hand-written route | per parameter |
| 401 | `unauthorized` | `getUser` returned nothing | — |
| 403 | `forbidden` | The written record would leave the scope | — |
| 404 | `not_found` | Missing, outside the scope, malformed id, unknown relation, unknown route | — |
| 409 | `conflict` | P2003 (record in use: delete, bulk delete), P2034, or a hook's `ConflictException` | — |
| 413 | `payload_too_large` | Body over the platform limit (global filter only) | — |
| 415 | `unsupported_media_type` | Body that is not JSON | — |
| 422 | `validation` | Body invalid per the zod schema; a `\u0000` anywhere; FK to a missing or out-of-scope record; P2000/P2007/P2011/P2020 | per field path (`items.0.quantity`), `_form` for the root (a body that is not an object) or for database data errors |
| 422 | `unique` | P2002 | `Has already been taken` under each field of the constraint |
| 500 | `internal` | Anything else: `QueryCompileError` (server bug), unknown Prisma errors, unexpected exceptions | — (generic message; the detail is only logged by `FilaExceptionFilter`) |

```json
{ "statusCode": 422, "message": "Validation failed", "code": "unique",
  "errors": { "sku": ["Has already been taken"] } }
```

Malformed JSON and too-large bodies fail before any controller, so only a global
`FilaExceptionFilter` (see Setup) turns them into protocol bodies.

`toFilaErrorBody(exception, { metadata })` exposes the mapping. `FilaValidationPipe(schema)` is
Nest 12's `StandardSchemaValidationPipe` with these bodies (body → 422, query/params → 400), usable
in hand-written controllers.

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
whitelist with the metadata and throws a `ResourceDefinitionError` (all problems at once) on any mismatch:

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
| `compileSelect(whitelist, metadata)` | `select` of every record: schema keys + each `belongsTo` with its `select` (use it for get/create/update/delete too) |
| `compileSearchWhere(terms, fields)` | Search semantics (§6) on a model's own string fields, for `options/:relation?search=` |
| `andWhere(...parts)` | ANDs `where` fragments (skips `undefined`/`{}`, flattens `AND`) and checks each with `assertWhere`. For `findFirst`/`count`; **not** for `update`/`delete`, whose `where` must be a unique input (use `uniqueWhere`) |
| `uniqueWhere(scope, id)` | `{ id }`, or `{ id, AND: [scope] }` with a scope: the unique `where` of `update`/`delete`. A record outside the scope is P2025 → 404 |
| `compileOptionsQuery(relation, parsed, scope?)` / `toOption(relation, row)` | `findMany` args of `options/:relation` (from core's `parseOptionsQuery`) and the `{ value, label }` of a row (`#<id>` when the title is null or empty) |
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
| P2000, P2007, P2011, P2020 | 422 `validation` under `_form`, generic message (`DATA_ERROR_MESSAGES`) |
| P2034 (serialization failure, deadlock) | 409 `conflict` (the client may retry) |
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
