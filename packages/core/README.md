# @fila-ts/core

Isomorphic core of fila-ts: **resource definitions** and the **admin query protocol**, shared by the
NestJS module (`@fila-ts/nest`) and the React panel (`@fila-ts/react`). Define a resource once; both ends
derive the same whitelist, validate the same values and speak the same protocol.

The concepts (resources, tables, columns, filters, forms, record titles) are inspired by
[Filament](https://filamentphp.com) (MIT). fila-ts is an independent project, not affiliated with Filament.

- No dependencies. `zod` ^4.6 is a **peer** (one zod instance per app: schemas, registries, `instanceof`).
- Platform-neutral ESM; works in Node, Next (server and client) and the browser.
- Normative protocol spec: [`docs/protocol.md`](../../docs/protocol.md).

## Defining a resource

Plain objects (a fluent DSL comes later). Every field reference is type-checked against the schemas.

```ts
import { belongsTo, decimalString, defineResource } from '@fila-ts/core';
import { z } from 'zod';
import { customers } from './customers';

export const ORDER_STATUSES = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'] as const;

export const orders = defineResource('orders', {
  model: 'Order',                       // Prisma model
  recordTitle: 'reference',             // names a record (breadcrumbs, dialogs, options)
  // The record as the API returns it (JSON). Its keys are the only columns ever selected.
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(ORDER_STATUSES),
    customerId: z.number().int(),
    total: decimalString(),             // Prisma Decimal travels as a string
    createdAt: z.iso.datetime(),
  }),
  // Create payload (form + server). The PATCH schema is derived: all keys optional, no defaults.
  input: z.object({
    reference: z.string().trim().min(3).max(50),
    status: z.enum(ORDER_STATUSES).default('pending'),
    customerId: customers.id.schema,    // strict id: a positive int32, never "3"
    total: decimalString(),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
      searchable: ['name', 'email'],
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'reference', sortable: true },
      { type: 'text', field: 'customer.name', label: 'Customer', sortable: true },
      { type: 'badge', field: 'status', colors: { delivered: 'success', cancelled: 'danger' } },
      { type: 'money', field: 'total', currency: 'EUR', sortable: true },
      { type: 'datetime', field: 'createdAt', sortable: true },
    ],
    filters: [
      { type: 'select', field: 'status', multiple: true },
      { type: 'select', field: 'customerId', relation: 'customer' },
      { type: 'dateRange', field: 'createdAt' },
    ],
    search: ['reference', 'customer.name', 'customer.email'],
    defaultSort: [{ field: 'createdAt', order: 'desc' }],
  },
  form: {
    fields: [
      { type: 'text', name: 'reference' },
      { type: 'belongsTo', name: 'customerId', relation: 'customer', searchable: true },
      { type: 'select', name: 'status' },
      { type: 'number', name: 'total', step: 0.01 },
    ],
  },
});
```

| Part | Options |
|---|---|
| Columns | `text` (`limit`), `badge` (`colors`, `labels`), `boolean`, `date`, `datetime`, `number` (`decimals`), `money` (`currency`); all take `field` (own field or `relation.field`), `label`, `sortable`, `alignment`, `placeholder` |
| Filters | `select` (`options`, enum values, or `relation`; `multiple`), `ternary` (boolean, or `nullable: true` for "has a value"), `dateRange`, `text` (`operator`) |
| Table | `columns`, `filters`, `search`, `splitSearchTerms` (default `true`), `defaultSort`, `perPageOptions`, `defaultPerPage` |
| Form fields | `text`, `email`, `textarea`, `number`, `select`, `toggle`, `date`/`datetime`, `belongsTo` (name = the relation's foreign key) |
| Resource | `model`, `label`, `pluralLabel`, `recordTitle`, `id` (`intId()` default, `uuidId()`, `stringId()`), `schema`, `input`, `update`, `relations`, `table`, `form`, `navigation` |

> **Form rules are enforced on the server** (since WP2.4, docs/protocol.md §14.2). A hidden or
> `disabled` field is not written (its key is dropped before validation), `required` and select
> `options` are checked again, and `policy.fields` decides who writes a field. So a field that can be
> hidden must be optional in `input` (`.nullish()` or a `.default()`), with the condition in `required`;
> in development `defineResource` warns about a field that can stop being writable on create but that
> `input` requires.

`defineResource` returns a frozen `Resource` with every default applied. What the types cannot catch
throws a `ResourceDefinitionError` listing every problem: structural ones in `defineResource` (duplicate
columns, a `belongsTo` field that is not the foreign key, an input with refinements and no explicit
`update`), type ones in `deriveWhitelist` (a `dateRange` filter on a string, a badge color for a value the
enum does not have, a field that does not exist in the database).

**Cyclic relations** (`Category.parent`, `users.team` ↔ `teams.owner`): TypeScript cannot infer a
resource whose type depends on itself (TS7022). Give `belongsTo` the target's record schema as the type
argument and annotate the thunk; paths and `InferRecord` are still checked against that schema:

```ts
const categorySchema = z.object({ id: z.number().int(), name: z.string(), parentId: z.number().int().nullable() });
export const categories = defineResource('categories', {
  schema: categorySchema,
  relations: {
    parent: belongsTo<typeof categorySchema>((): AnyResource => categories, {
      foreignKey: 'parentId',
      titleAttribute: 'name',
    }),
  },
  // … table: { columns: [{ type: 'text', field: 'parent.name' }] }
});
```

Types:

```ts
type Order = InferRecord<typeof orders>;            // record + { customer?: { id?, name?, … } | null }
type OrderForm = InferInput<typeof orders>;         // form values
type NewOrder = InferCreateData<typeof orders>;     // validated create payload
type OrderPatch = InferUpdateData<typeof orders>;   // validated PATCH payload
type OrderId = InferId<typeof orders>;              // number
```

## Fase 2 contracts (WP2.0)

Contracts only: the server (`@fila-ts/nest`) and the UI (`@fila-ts/react`) implement them in lanes
2.1–2.8 (docs/WORKPLAN.md §7). Normative spec: docs/protocol.md §12–§18. Concepts inspired by Filament
(actions, schemas, infolists, relation managers, policies), with credit.

```ts
export const orders = defineResource('orders', {
  // …schema, input, relations, table as in Fase 1…
  form: {
    schema: [                                   // layouts; `fields: [...]` (flat) still works
      { type: 'section', heading: 'Order', columns: 2, schema: [
        { type: 'text', name: 'reference', disabled: ({ operation }) => operation === 'edit' },
        { type: 'select', name: 'status', default: 'pending' },
        { type: 'textarea', name: 'notes', visible: ({ get }) => get('status') === 'cancelled',
          required: ({ get }) => get('status') === 'cancelled' },
      ] },
      { type: 'tabs', tabs: [{ label: 'Customer', schema: [
        { type: 'belongsTo', name: 'customerId', relation: 'customer' },
      ] }] },
    ],
  },
  infolist: { schema: [{ type: 'section', schema: [{ type: 'text', field: 'customer.email', link: true }] }] },
  actions: ({ action }) => ({
    markPaid: action({
      kind: 'row',                              // 'header' | 'row' | 'bulk'
      visible: ({ record }) => record?.status === 'pending',  // enforced on the server too
      form: z.object({ paidAt: z.iso.date() }),
      fields: [{ type: 'date', name: 'paidAt', required: true }],
    }),
  }),
  relationManagers: { items: hasMany(() => orderItems, { inverse: 'order' }) },
  globalSearch: { fields: ['reference', 'customer.name'], details: ['customer.name'] },
  softDeletes: true,                            // `deletedAt`: nullable date-time in `schema`
});
```

- **Closures** get `{ operation, get, record, can }` and are typed by the definition (`get('nope')` and a
  wrong `default` do not compile). They must be pure and synchronous: the same function runs in the browser
  and on the server, and one that throws fails closed. `applyFormRules` / `evaluateFormState` are the rule
  engine (clients render `resolveFormState`, the same fixed point as the server) (fixed-point dropping/reversion of non-writable fields, schema `.default()` support on
  create/actions, `required`, and dynamic `options` checked against resulting values on PATCH); the server
  enforces them on every write (WP2.4).
- **Policies** are server-only (`ResourcePolicy`, evaluated by `checkAbility`: fail-closed when a resource
  declares `policy` and omits an operation/action rule; allow without `policy` unless `strictPolicies: true`;
  `policy.fields` opt-in; `policy.actions` discriminated by kind with `{ any, record }` for bulk); the client
  gets abilities: `GET /_me` (`meResponseSchema`) and `$abilities` on each record (`getRecordAbilities`,
  `abilityChecker` with optional optimistic fallback when `listRecordAbilities: false`).
- **Actions**: `resolveActions(resource, 'table' | 'bulk' | 'list' | 'view' | 'edit')` lists built-in and
  custom buttons as `ActionDescriptor`s; `actionEnvelopeSchema(kind, codec, { hasForm })`,
  `actionResponseSchema`, `prefixErrors`/`splitActionErrors` define `POST /:resource/actions/:action`.
  Action forms do not support `belongsTo` in Fase 2 (handlers validate referential ids against target scopes).
- **Infolist**: entries are table columns (same renderers); default: one per column.
- **Relation managers**: `hasMany(() => target, { inverse })`; annotate the thunk for cyclic resources
  (`(): AnyResource => target`), as with `belongsTo`. `relationManagerPath(resource, id, relation)`.
- **Global search**: `parseGlobalSearchQuery` / `serializeGlobalSearchQuery` (`?q=`), needs `recordTitle`.
- **Soft deletes**: `trashed=without|with|only` in `parseListQuery`/`serializeListQuery` (only on resources
  with `softDeletes`).

## Whitelist

```ts
const whitelist = deriveWhitelist(orders, filaMetadata); // metadata: output of the Prisma generator
```

The whitelist lists the only fields, operators, relation paths and sort keys the protocol accepts for a
resource, with each field's type and nullability. Without metadata it is derived from the zod schemas
alone (fine on the client); the server always passes metadata, which also checks the resource against the
database (models, fields, relations, enum values, writable keys) and decides nullability and number kinds.
`ModelMetadata` is the shape the fila-ts Prisma generator emits.

## Query protocol

```ts
// client
const params = serializeListQuery({
  page: 2,
  perPage: 25,
  sort: [{ field: 'createdAt', order: 'desc' }],
  search: 'ada lovelace',
  filters: [{ field: 'status', operator: 'in', value: ['pending', 'shipped'] }],
});
fetch(`/api/admin/orders?${params}`);

// server (never throws)
const result = parseListQuery(request.query, whitelist);
if (!result.ok) throw new BadRequestException(result.error); // 400 invalid_query body
result.value; // ParsedListQuery: defaults applied, values coerced to each field's type
```

- `Filter` is a subset of Refine's `CrudFilters` (same JSON). Operators per type: `OPERATORS_BY_TYPE`,
  `operatorsFor(type, nullable)`. Semantics (case-insensitive literal strings, `NULL` on negative
  operators, `in: []`, whole-UTC-day dates…): docs/protocol.md §5.
- Values: `protocolString()`, `protocolNumber(kind)`, `protocolDecimal()` (canonical string), `protocolBoolean()`, `protocolDate()`,
  `protocolDateTime()`, `parseTemporal()`, `escapeLike()`, `splitSearchTerms()`, `findNulPath()`.
- Helpers: `normalizeFilters()`, `extractSearchFilter()` and the `$search` pseudo-field
  (`SEARCH_FILTER_FIELD`) for Refine's filter state.
- Limits: `DEFAULT_PER_PAGE`, `MAX_PER_PAGE` (the default page cap; `HARD_MAX_PER_PAGE` bounds a
  configured one, `resolveMaxPerPage(resource, panelMax)` gives the effective one), `MAX_SORTERS`,
  `MAX_FILTERS`, `MAX_FILTER_DEPTH`, `MAX_IN_VALUES`, `MAX_BULK_IDS`, the export limits
  (`DEFAULT_EXPORT_MAX_ROWS`, `MAX_EXPORT_ROWS`, `DEFAULT_EXPORT_BATCH_SIZE`)… (docs/protocol.md §7).
- CSV export (docs/protocol.md §20): `parseExportQuery`/`serializeExportQuery` (the list query
  without pagination), `EXPORT_CSV_PATH`, the headers (`EXPORT_ROWS_HEADER`,
  `EXPORT_LIMIT_HEADER`, `EXPORT_ERROR_HEADER`), `exportTooLargeMessage`, `exportFilename`,
  `contentDisposition`, `filenameFromContentDisposition`, and the encoder (`encodeCsvRow` with
  per-cell `guards`, `encodeCsvCell`, `neutralizeFormula`, `roundDecimalString`, `CSV_BOM`,
  `CSV_EOL`).
- Requests and responses: `ListQuery` (`Pagination` + `sort`, `filters`, `search`), `ParsedListQuery`,
  `ListResponse<T>`, `BulkResponse`, `OptionsResponse`.

Options of a `belongsTo` (`GET /:resource/options/:relation`, docs/protocol.md §10.4):

```ts
// client: a search, or the labels of the current values (each id is its own `ids` parameter)
fetch(`/api/admin/orders/options/customer?${serializeOptionsQuery({ ids: [3, 7] })}`); // ?ids=3&ids=7

// server (never throws): ids are parsed with the target's codec, at most MAX_IN_VALUES
const result = parseOptionsQuery(params, relation.idCodec, { splitTerms: true });
result.value; // ParsedOptionsQuery: { search?, searchTerms, ids? }
```

## Ids

```ts
const codec = intId();           // or uuidId(), stringId({ maxLength, pattern })
codec.parse('42');               // { ok: true, value: 42 }; '042', '0x2', ' 42' → { ok: false }
codec.schema;                    // strict body schema (no coercion); undefined/null → ID_REQUIRED_MESSAGE ("Required")
codec.itemSchema;                // same, for list elements: undefined/null → the format message
codec.filterSchema;              // also accepts the canonical string ("42"), for URL round trips
bulkRequestSchema(codec);        // { ids: [...] }, 1..MAX_BULK_IDS, de-duplicated
```

## Errors

Every 4xx/5xx under the admin prefix is a `FilaErrorBody` (`{ statusCode, message, errors?, code? }`, a
superset of Refine's `HttpError`). `errors` is keyed by field path; `_form` (`FORM_ERROR_KEY`) holds
messages that belong to no field.

```ts
validationError(issuesToFieldErrors(zodError.issues)); // 422 validation
invalidQueryError({ sort: ['Unknown field'] });          // 400 invalid_query
notFoundError();                                         // 404 not_found
const { fieldErrors, formErrors } = splitFormErrors(body.errors, ['reference', 'customerId']);
```

## Server contracts

`defineResourceServer(resource, { scope, hooks })` and `FilaModule.forRoot({ prisma, getUser, resources,
metadata })` live in `@fila-ts/nest`. `getUser` is mandatory and fails closed (401); `scope` restricts every
operation, including writes and `belongsTo` options (docs/protocol.md §11). The Fase 2 server contracts
(`policy`, action handlers, `strictPolicies`, `describeUser`) are typed there too; policies are enforced
since WP2.1, and `defineResourceServer` rejects `actions` until WP2.2 implements them.
