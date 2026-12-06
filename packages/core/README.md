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

> **`disabled` on a form field is visual only.** It disables the control in the browser; the server still
> accepts the key in `POST`/`PATCH` as long as `input`/`update` contain it, so `role: { disabled: true }`
> does **not** make `role` immutable. To make a field read-only, leave it out of `input` (and `update`),
> or reject it in a `beforeCreate`/`beforeUpdate` hook. In development `defineResource` warns when a
> `disabled` field is still writable.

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
- Limits: `DEFAULT_PER_PAGE`, `MAX_PER_PAGE`, `MAX_SORTERS`, `MAX_FILTERS`, `MAX_FILTER_DEPTH`,
  `MAX_IN_VALUES`, `MAX_BULK_IDS`, … (docs/protocol.md §7).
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
operation, including writes and `belongsTo` options (docs/protocol.md §11).
