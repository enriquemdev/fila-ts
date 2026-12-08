# Using fila-ts

How to wire fila-ts into a NestJS + Next.js monorepo once, and then how to add a resource end to end.
Every snippet comes from the example apps (`apps/example-*`); the resource example is `users`, the
4th resource added in WP1.7, which needed **no API code and no route files**.

Reference docs: [`packages/core/README.md`](../packages/core/README.md) (resource definition),
[`packages/nest/README.md`](../packages/nest/README.md) (`FilaModule`),
[`packages/react/README.md`](../packages/react/README.md) (`FilaPanel`, table, form, layout, theme) and
the normative protocol in [`protocol.md`](protocol.md).

## The three pieces

```
@my-app/resources   isomorphic: defineResource(...) per resource   ← imported by both apps
my-api (NestJS)     FilaModule.forRootAsync({ resources, metadata, ... })
my-web (Next.js)    <FilaPanel resources={...}> + one catch-all route
```

A resource is a plain object (`defineResource`): the record schema (what the API returns), the input
schema (what create accepts; update is derived without defaults), table columns/filters/search/sort,
form fields and navigation. Nest builds the endpoints, validation and whitelist from it; React builds
the list, create and edit pages from it. Server-only behaviour (scope, hooks, policies) is added in the
API with `defineResourceServer`, so no ORM or authorization code reaches the browser bundle.

## One-time setup

### 1. Shared resources package

A workspace package both apps depend on (here `apps/example-resources`, `@fila-ts/example-resources`).
It depends only on `@fila-ts/core` and `zod`, and exports the list of resources:

```ts
// apps/example-resources/src/index.ts
export const exampleResources = [customers, products, orders, users] as const;
```

Next compiles it from source, so give it the same `exports` conditions as `packages/*`
(`@fila-ts/source` / `development` → `src/index.ts`) or publish it built.

### 2. API (NestJS + Prisma 7)

Add the metadata generator to `schema.prisma`, next to the client generator. It writes the models,
fields, enums, relations and constraint names `FilaModule` needs (`src/generated/fila/metadata.ts`):

```prisma
generator fila {
  provider = "fila-prisma-generator"
  output   = "../src/generated/fila"
}
```

Register the module once:

```ts
// apps/example-api/src/fila/fila.config.ts
import { exampleResources } from '@fila-ts/example-resources';
import type { FilaModuleForRootAsyncOptions } from '@fila-ts/nest';
import { filaMetadata } from '../generated/fila/metadata.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

declare module '@fila-ts/nest' {
  interface FilaRegister {
    user: DemoUser;               // what getUser returns; typed in scope, hooks and policies
    tx: Prisma.TransactionClient; // `tx` in hooks
  }
}

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: exampleResources,
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService],
  // getUser is required and fails closed: return null → 401. The demo is open on purpose (its
  // role comes from a header or cookie, see demo-user.ts; never do that in a real app).
  useFactory: (prisma: PrismaService) => ({
    prisma,
    getUser: getDemoUser,
    describeUser: (user) => ({ id: user.id, name: 'Demo admin' }), // the `user` of GET /_me
  }),
};

// apps/example-api/src/app.module.ts
@Module({
  imports: [PrismaModule, FilaModule.forRootAsync(filaOptions)],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useExisting: FilaExceptionFilter }],
})
export class AppModule {}
```

Bootstrap (`apps/example-api/src/configure-app.ts`, shared by `main.ts` and the e2e tests):

```ts
app.setGlobalPrefix('api');
// The panel runs on another origin (Next on :3000, API on :4000). Without CORS the browser blocks
// every request; `credentials: true` is needed as soon as `getUser` reads a cookie or session.
app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000', credentials: true });
// No user → 401 before the body is parsed or the route matched (after CORS, before `init()`):
app.use(app.get(FilaAuthMiddleware).handler);
```

Use an explicit origin (never `*`, which browsers refuse together with credentials). With
`setGlobalPrefix('api')` every resource lives at `/api/admin/<name>`:
`GET /` (list), `GET /:id`, `POST /`, `PATCH /:id`, `DELETE /:id`, `POST /bulk/delete` and
`GET /options/:relation`, plus `GET /api/admin/_me` (the user's abilities, for the panel).

**Resources with server-only behaviour.** `resources` lists each resource **once**: wrap it in place
with `defineResourceServer` instead of also keeping the bare one (a resource registered twice makes
`FilaModule` fail at startup):

```ts
resources: [customers, products, orders, defineResourceServer(users, { scope, hooks })], // not [...exampleResources, wrappedUsers]
```

**Policies (who may do what).** A `policy` in `defineResourceServer` (server-only, inspired by
Laravel/Filament model policies; docs/protocol.md §12) is checked on every request: a denied
operation is 403 `forbidden`, before the body is validated and after the `scope` (a row outside the
scope stays 404). The panel only receives the result — `GET /_me` hides the resources the user cannot
list and blocks the create/edit pages; each record carries `$abilities` — and never decides:

```ts
// apps/example-api/src/fila/policies.ts
const isAdmin = (user: DemoUser) => user.role === 'admin';
export const orderPolicy: ResourcePolicy<typeof orders, DemoUser> = {
  viewAny: () => true,             // list, options of a belongsTo, navigation
  view: () => true,                // GET /:id (a record rule; never filters a list: that is `scope`)
  create: isAdmin,
  update: isAdmin,                 // (user, record) => boolean also works
  delete: (user, order) => isAdmin(user) && !['shipped', 'delivered'].includes(order.status),
  deleteAny: isAdmin,              // bulk delete as a whole; each record also goes through `delete`
  // before: (user) => (user.superAdmin ? true : undefined), // Gate::before
  // fields: { notes: (user) => isAdmin(user) },             // who writes a field (opt-in)
};

resources: [defineResourceServer(orders, { policy: orderPolicy }), …]
```

- **Fail closed:** with a `policy`, a missing rule denies (here a missing `restore` would). Without a
  `policy` everything is allowed, unless `strictPolicies: true` in the module options requires one on
  every resource. Only `true` allows; a rule that throws aborts the request.
- **Plain objects** with the rules as own properties: an unknown rule, action or field name is a
  startup error, so `deleteany` never denies in silence.
- **`fields`** is opt-in: a field without a rule is writable; a denied one is dropped from the body
  (create gets its default, update keeps the stored value).
- `options/:relation` needs `viewAny || create` on the parent **and** `viewAny` on the target.
- Lists attach `$abilities` to every row; with expensive rules set `listRecordAbilities: false` on that
  resource (single-record responses always carry them).

### 3. Web (Next.js 16, App Router)

Before the panel files, the host needs four things (details in
[`packages/react/README.md`](../packages/react/README.md#host-setup-styles-peers-providers)):

1. **Peers.** `@fila-ts/react` leaves everything with a global React context to the host:
   `pnpm add @fila-ts/react @fila-ts/core @base-ui/react @refinedev/core @refinedev/nextjs-router
   @tanstack/react-query @tanstack/react-table react-hook-form @hookform/resolvers next-themes sonner zod`
   (exact ranges in its `package.json` `peerDependencies`; `next`, `react` and `react-dom` too).
2. **Stylesheet (Tailwind v4, as `shadcn init` creates it).** After the Tailwind imports add
   `@import "@fila-ts/react/styles.css";` (it registers the package sources with Tailwind). The host
   must also define shadcn's **theme tokens** in `:root` and `.dark` (`--background`, `--primary`,
   `--sidebar`, `--radius`, … plus the `@theme inline` block and `@custom-variant dark`): the package
   defines no colors of its own. `apps/example-web/src/app/globals.css` is a complete reference.
3. **`<html suppressHydrationWarning>`** in the root layout: next-themes sets the `class` before
   hydration, and React would otherwise warn about the mismatch.
4. **Providers once in the root layout:** next-themes' `ThemeProvider` (`attribute="class"`) and one
   `FilaToaster` (see `apps/example-web/src/app/providers.tsx`).

Then three files under the panel's base path, and never another route file:

```tsx
// apps/example-web/src/app/admin/example-panel.tsx — client module (resources hold functions)
'use client';
export function ExamplePanel({ children }: { children: ReactNode }) {
  return (
    <FilaPanel basePath="/admin" apiUrl={API_URL} resources={exampleResources}
      // cookies to the API on another origin (the demo's role cookie; a real app's session)
      dataProviderOptions={{ credentials: 'include' }}
      brand={brand} linkComponent={Link} shell={shell}>
      {children}
    </FilaPanel>
  );
}

// apps/example-web/src/app/admin/layout.tsx — reads the sidebar cookie on the server
export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return (
    <FilaSidebarState cookies={cookies}>
      <ExamplePanel>{children}</ExamplePanel>
    </FilaSidebarState>
  );
}

// apps/example-web/src/app/admin/[[...slug]]/page.tsx — one catch-all for every page
export default function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
  return <FilaPage params={params} />;
}
```

## Adding a resource, end to end (`users`)

### 1. Database (only if the model is new)

`User` already existed in the example schema, so `users` needed no migration. For a new model, add it
to `schema.prisma` and create the migration without touching existing data:

```bash
cd apps/example-api
pnpm exec prisma migrate dev --create-only --name add_<model>   # review the SQL
pnpm exec prisma migrate deploy && pnpm db:generate             # apply + client + fila metadata
```

(`prisma migrate reset` drops the database; AI agents are blocked from running it.)

### 2. Definition (`@fila-ts/core`) — the only file

```ts
// apps/example-resources/src/users.ts
import { defineResource } from '@fila-ts/core';
import { z } from 'zod';

/** Values of the Prisma enum `Role`, in schema order (checked against the metadata in tests). */
export const USER_ROLES = ['admin', 'editor'] as const;

export const users = defineResource('users', {
  model: 'User',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    role: z.enum(USER_ROLES),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  input: z.object({
    name: z
      .string({ error: 'Name is required' })
      .trim()
      .min(2, 'Name must have at least 2 characters')
      .max(100, 'Name must have at most 100 characters'),
    email: z
      .string({ error: 'Email is required' })
      .trim()
      .toLowerCase()
      .max(255, 'Email must have at most 255 characters')
      .pipe(z.email('Invalid email address')),
    role: z.enum(USER_ROLES).default('editor'),
  }),
  table: {
    columns: [
      { type: 'text', field: 'name', sortable: true },
      { type: 'text', field: 'email', sortable: true },
      { type: 'badge', field: 'role', colors: { admin: 'primary', editor: 'gray' } },
      { type: 'datetime', field: 'createdAt', label: 'Created', sortable: true },
    ],
    filters: [{ type: 'select', field: 'role' }],
    search: ['name', 'email'],
    defaultSort: [{ field: 'name', order: 'asc' }],
  },
  form: {
    fields: [
      { type: 'text', name: 'name', autoComplete: 'name' },
      { type: 'email', name: 'email', autoComplete: 'email' },
      { type: 'select', name: 'role' },
    ],
  },
  navigation: { group: 'Settings', icon: 'user' },
});
```

What each part buys:

- `schema` is the record JSON and its keys are the `select`: nothing else leaves the database.
- `input` validates create on the client (zod resolver) **and** on the server (422 per field). The
  PATCH schema is derived with `deriveUpdateSchema`, so `role` does not reset to `editor` on update.
- Declaring a filter, a sortable column or a search field is what puts the field in the server
  whitelist; anything else in the query string is a 400. `id` is always filterable.
- Unique constraints come from the metadata: a duplicate email is a 422 under `email`.
- Form rules (`visible`, `disabled`, `required`, `options`) are enforced on both the browser and the
  server (`applyFormRules`, [protocol §14.2](protocol.md#142-reglas-en-el-servidor-wp24)): a hidden,
  disabled, or policy-denied field is omitted from payloads and dropped before validation, so a field
  that can be hidden or disabled on create should be optional in `input` (`.nullish()` or a
  `.default()`) with `required` for conditional rules; `defineResource` warns in development if `input`
  requires a hideable/disableable field. On the server, closures only see keys the write schema accepts
  (`input` on create, `update` on edit): `get('x')` for any other key is the stored value on edit (or
  `undefined` on create), never what the body sent, and a form field outside `update` is read-only on
  edit. Use `record` when a rule depends on what is stored rather than on what the user is editing. A
  value hidden only because of another stale value counts again once that value is reverted; rules that
  hide each other in a cycle fail closed (both fields read-only).
- `select` fields on an enum take their options from `z.enum`; `belongsTo` fields
  (`belongsTo(() => customers, { foreignKey, titleAttribute, searchable })`, see `orders.ts`) get a
  searchable combobox backed by `GET /:resource/options/:relation`.

#### Advanced filters (query builder)

List fields in `table.queryBuilder` to get a **Filters** button in the toolbar (tablecn-style):
conditions of *field · operator · value* combined in `and`/`or` groups, one level of nesting
(`MAX_FILTER_DEPTH`). See `products.ts`:

```ts
table: {
  // …columns, filters, search
  queryBuilder: ['price', 'stock', 'active', 'createdAt'],
},
```

- Each listed field becomes filterable on the server with **every** operator of its type
  ([protocol §5.5](protocol.md#55-operadores-por-tipo)), plus `null`/`nnull` when nullable; no API
  code. Paths can be own scalar fields, `belongsTo` foreign keys (searchable picker) or
  `relation.field`.
- The value editor follows the type: text, number, `True`/`False`, enum options, a date picker for
  `date`/`datetime` (a day means the whole UTC day), ranges for `between` and lists for `in`/`nin`.
- The tree lives in the URL next to the quick filters (`filters=[…, {"operator":"and","value":[…]}]`),
  so links and reload keep it; a hand-edited tree that the whitelist rejects is dropped, never a 400.
- The builder refuses changes past the protocol limits (`MAX_FILTERS` nodes counting the quick
  filters, `MAX_IN_VALUES`, `MAX_STRING_LENGTH`, `MAX_FILTERS_PARAM_LENGTH`) with a notice instead of
  sending a request the server would reject. The toolbar's **Reset** clears it with the rest.
- Only the fields you list are offered; quick filters (`table.filters`) and the query builder can
  target the same field and are ANDed.

#### Form layouts (`form.schema`)

`form.fields` is a flat list. For a layout, use `form.schema` instead (never both): the same field
objects, arranged in `section`, `grid`, `fieldset`, `tabs` or one root `wizard`
([protocol §14.1](protocol.md#141-layouts)). `orders.ts` is the example:

```ts
form: {
  schema: [{
    type: 'wizard',
    key: 'order-wizard',
    steps: [
      { label: 'Order', columns: { default: 1, md: 2 }, schema: [
        { type: 'text', name: 'reference' },
        { type: 'belongsTo', name: 'customerId', relation: 'customer', searchable: true },
        { type: 'number', name: 'total', columnSpan: 'full' },
      ] },
      { label: 'Details', schema: [{ type: 'tabs', tabs: [
        { label: 'Status', schema: [{ type: 'select', name: 'status' }] },
        { label: 'Notes', schema: [{ type: 'textarea', name: 'notes' }] },
      ] }] },
    ],
  }],
},
```

- `columns` is `1`–`12` or per breakpoint (`{ default: 1, md: 2 }`); any node or field can set
  `columnSpan` (a number, `'full'` or per breakpoint). Without `columns`, children stack.
- `section`: `heading`, `description`, `icon` (a key of the panel's icon registry), `aside` (heading
  beside the content), `collapsible`/`collapsed`. Without `heading` it is a plain card.
- `tabs`: only the active tab is shown, but **every tab is mounted, validated and submitted**; an error
  in another tab selects it and shows a count on its label. `fieldset` is a bordered group with a
  legend; `grid` has no chrome.
- `wizard` (only as the single root node): on **create** "Next" (or Enter) validates the step before
  moving on and the submit button is on the last step; with `skippable: true` any step can be opened.
  On **edit** every step is reachable and Save is on each one (the record is already complete). The
  request always carries the whole form and the server validates all of it.
- `visible`, `disabled`, `required` and `options` closures (`({ get, operation, record, can }) => …`)
  are evaluated in the browser with `resolveFormState` and enforced on the server with
  `applyFormRules`, using the same bounded fixed point: a hidden, disabled, or policy-denied field is
  not writable, its key is dropped before validation, and its value never counts for the fields that
  depend on it. A layout node is hidden when none of its fields is visible. A field that can be hidden
  or disabled on create must be optional in `input` (`.nullish()` or `.default()`); express conditional
  requirement with `required`. `default` and `afterStateUpdated` (`({ state, old, get, set }) => …`)
  are client-only helpers (see `products.ts` for a complete reactive form example).

#### View page and infolist

`/admin/<resource>/<id>` is the view page (`ResourceView`): the record from `GET /:resource/:id`
rendered by `infolist.schema`. Without `infolist` it shows one entry per table column. Entries are
table columns (`text`, `badge`, `boolean`, `date`, `datetime`, `number`, `money`, same formatting)
without `sortable`, arranged with the same layout nodes (no wizard):

```ts
infolist: {
  schema: [
    { type: 'section', heading: 'Order', columns: { default: 1, md: 2 }, schema: [
      { type: 'text', field: 'reference', copyable: true },
      { type: 'badge', field: 'status', colors: STATUS_COLORS },
    ] },
    { type: 'section', heading: 'Customer', aside: true, schema: [
      { type: 'text', field: 'customer.name', label: 'Name', link: true },
    ] },
  ],
},
```

- `copyable` adds a copy button (the formatted value); `link` (relation paths only) links to the
  related record's view page when that resource is in the panel; `helperText`, `hiddenLabel`,
  `placeholder` (empty value), `formatState` (plain text) and `visible` (`({ record, can }) => …`).
- A relation path (`customer.email`) is added to that relation's `select`, so it also travels in list
  responses. Everything in an infolist is presentation: hiding an entry hides nothing from the API.
- The list links each row's title column to its view page; add `'view'` to `table.actions` to declare
  the row action (`defaultTableActions` does not add it). The record title appears in the heading and
  the breadcrumbs, with an Edit link.

#### Custom actions

An action is a button that runs server code: `row` (table row and view/edit header), `header` (list
page header, no record) or `bulk` (bulk bar, on the selected rows). Normative rules:
[`protocol.md`](protocol.md) §13. It takes three pieces.

**1. The definition** (shared package): what the button is, its form and when it applies.

```ts
// apps/example-resources/src/orders.ts
actions: ({ action }) => ({
  markDelivered: action({
    kind: 'row',
    label: 'Mark delivered',
    icon: 'truck',
    color: 'success',
    // Enforced on the server too: false → 403 (row/header) or the record is skipped (bulk).
    visible: ({ record }) => record !== undefined && record.status !== 'delivered',
    modal: { heading: 'Mark the order as delivered?', submitLabel: 'Mark delivered' },
    form: z.object({ notes: z.string().trim().max(200).nullish() }), // → 422 under data.notes
    fields: [{ type: 'textarea', name: 'notes', label: 'Delivery note' }], // same nodes as a form
    successNotification: { title: 'Order delivered' }, // when the handler returns none
  }),
  exportSummary: action({ kind: 'header', label: 'Export summary', icon: 'file-text' }),
  cancel: action({
    kind: 'bulk',
    color: 'danger',
    confirmation: { title: 'Cancel the selected orders?', confirmLabel: 'Cancel orders' },
    form: z.object({ reason: z.string().trim().min(3) }),
    fields: [{ type: 'textarea', name: 'reason', required: true }],
  }),
}),
```

Other options: `tooltip`, `placement: { table, page }` (row actions; both by default),
`fillForm(({ record }) => …)` (initial values) and `successNotification: false`. Without `form`, the
body must not carry `data` (422).

**2. The handlers** (API only). Every custom action needs one, or the API does not start
(`missing handler`). They run inside the action's transaction (`tx`), after the scope, the policy,
`visible` and the form were checked. A handler may return `{ notification, redirect }`; anything else
is a 500.

```ts
// apps/example-api/src/fila/order-actions.ts
export const orderActions: ActionHandlers<typeof orders, DemoUser, Prisma.OrderWhereInput> = {
  // `record` was read through the scope in this same RepeatableRead transaction, so writing it by
  // id is safe (a concurrent change is a 409).
  markDelivered: async ({ tx, record, data }) => {
    await tx.order.update({ where: { id: record.id }, data: { status: 'delivered' } });
  },
  // A header action reads no record: filter by `scope` yourself, or it counts other tenants' rows.
  exportSummary: async ({ tx, scope }) => ({
    notification: { status: 'info', title: `${await tx.order.count({ where: scope ?? {} })} orders` },
  }),
  cancel: async ({ tx, records, data, afterCommit }) => {
    /* records: the allowed ones only */
    afterCommit(() => mailer.send(/* … */)); // only once the cancellation is committed
  },
};

defineResourceServer(orders, { policy: orderPolicy, actions: orderActions });
```

What a handler gets besides `data` and `record`/`records`:

- **`scope`** — the resource's scope for this user (the same `where` lists and `GET /:id` use;
  `undefined` without one), in every kind of action. `record`/`records` were already read through it;
  **every other read or write of the resource must apply it** with `AND`
  (`where: { AND: [scope ?? {}, { … }] }`, or `where: scope ?? {}` alone). Never spread it
  (`{ ...scope, ownerId: x }`): a key you add replaces the scope's key of the same name and widens it. It does not exclude soft-deleted rows. A scope that throws refuses the action
  (header actions included). Type it with the third parameter of `ActionHandlers` (`TWhere`).
- **`afterCommit(effect)`** — queues an external effect (email, webhook, job) to run after the
  transaction commits, in order, before the response. Nothing runs if the action rolls back (a thrown
  error, an invalid result, a 409 at commit); an effect that throws is logged and the response stays
  successful. Anything done outside `tx` without `afterCommit` happens even when the action rolls back.

What a handler's writes **do not** get (they go straight to Prisma through `tx`, unlike `POST`/`PATCH`/
`DELETE`):

- **Hooks**: no `beforeCreate`/`beforeUpdate`/`afterSave`/`beforeDelete`/`afterDelete`. If your audit
  trail lives in hooks, call the same function from the handler (e.g. a shared `audit(tx, …)` helper),
  or write the audit row in the handler.
- **Field policy** (`policy.fields`): an action "Change role" is not stopped by `fields.role`. Check it
  in the action's `visible`/policy rule, or in the handler (throw a `ForbiddenException`).
- **Foreign keys against the target's scope**: an id from `data` must be checked by the handler
  (`tx.customer.findFirst({ where: { id, ...customerScope } })`), as `action.fields` has no
  `belongsTo` (protocol §13.1).
- **"Still in the scope" after the write**: a row action that moves its record out of the user's scope
  is not a 403; the response just has no `record`. Re-check in the handler if that must be refused.
- **The resource's form rules**: only the action's own `form`/`fields` are validated.

The response of a row action carries the record again (read through the scope, with `$abilities`)
only when the user may `view` it; otherwise `record` is omitted.

**3. Who may run it** (`policy.actions`): `(user)` for a header action,
`(user, record)` for a row action, `{ any: (user) => …, record: (user, record) => … }` for a bulk action
(`any` gates the request and the button; `record` filters, and denied records are `skipped`). A
resource without `policy` allows every action (unless `strictPolicies`); with a `policy`, an action
without a rule is denied (fail closed). `GET /_me` and the record's `$abilities.actions` carry the result, so the
panel hides what is denied; the server answers 403 regardless.

In the panel nothing else is needed: the list header, each row, the bulk bar and the view and edit
headers show the actions that apply. After a run, the resource's lists and record pages read again,
the notification is shown as plain text, and a `redirect` (`{ resource, view, id? }`) goes to that
panel page. A row action whose record left the user's scope (or that the user may not view) sends the
page back to the list. A bulk run with skipped records says how many were skipped. A role without bulk
actions sees no selection column. A button stays busy while its action runs on its target (no double
submit); a failure that means the page is stale (403, 404, 409) refreshes the lists too; focus returns
to the button, or to its row when the action removed it. An action modal validates like a resource
form: a hidden field never blocks the submit.

#### Virtual fields, password fields and relation options scope

Normative rules: [`protocol.md`](protocol.md) §19.

**Virtual (write-only) fields.** A key of `input` that is not a column — a password to hash, a "send
welcome email" flag — is declared in `virtual`. It is validated by `input` (and by the derived `update`,
where it is optional: absent means unchanged), handed to the write hooks apart from the column data,
and never reaches Prisma or any response.

```ts
// apps/example-resources/src/users.ts
input: z.object({ name: …, email: …, password: password.optional() }),
virtual: ['password'],
```

```ts
// apps/example-api/src/fila/users.server.ts — the hash column is not in `schema`, so never returned
export const userHooks: ResourceHooks<typeof users, DemoUser> = {
  async beforeCreate(data, { virtual }) {
    // `data` has the columns only; `virtual` the validated virtual keys that were sent.
    const password = typeof virtual.password === 'string' ? virtual.password : undefined;
    return password === undefined ? data : { ...data, passwordHash: await hashPassword(password) };
  },
  async beforeUpdate(data, { virtual }) { /* same: no `password` key → hash unchanged */ },
};
```

- `context.virtual` is a frozen object; a key that was not sent is absent (`Object.hasOwn`). It is
  typed `Readonly<Record<string, unknown>>`: narrow it with `InferVirtualCreateData<typeof users>`.
- Whatever a `before*` hook returns is written without its virtual keys, so returning
  `{ ...data, password }` by mistake never writes or leaks it.
- A virtual name is never filterable, sortable, searchable or selectable (400), and `policy.fields`
  rules work on it as on a column. An undeclared non-column input key is still a startup error, and a
  virtual name that is a column, a relation, a record key or `id` is one too.
- The hash itself must stay out of `schema` and `input` (see "`users` in production" below).
- The demo hashes inside the write transaction (in `beforeCreate`/`beforeUpdate`): the connection is
  held for the hash (~100 ms or more at these parameters) and a write that then fails, e.g. on a
  duplicate email, has paid for it. Fine for an admin panel; for heavy write traffic, hash before the
  request reaches the CRUD.
- Hashing: prefer your auth module's own function. The demo's `passwords.ts` is a reasonable
  starting point if you have none: scrypt with the OWASP minimum (N=2^17, r=8, p=1, `maxmem` raised
  to fit), a random 16-byte salt, the parameters stored in the hash (`scrypt$N$r$p$salt$key`, so the
  cost can be raised without breaking old hashes), and a `verifyPassword` that parses the stored
  value strictly and returns `false` for anything malformed or out of range before a constant-time
  comparison of equal-length keys.

**Password fields.** `{ type: 'password', name, confirm?, autoComplete?, revealable? }`, in resource
forms and action forms: a masked input with a show/hide button (`type="button"`, `aria-pressed`), never
prefilled (edit starts empty and empties again after saving; `default`s are ignored), and an empty
value is not sent. Until the page hydrates the form is inert (`method="post"`, submit disabled,
password inputs without `name`), and after a save no copy stays in the React Query mutation cache.

- `confirm: true` (or `{ label }`): a second input checked in the browser; its value
  (`<name>Confirmation`) is never sent.
- `confirm: { name: 'passwordConfirmation' }` with that key in the schema: sent, checked by the server
  too (422 `Passwords do not match` under the confirmation key), then dropped before hooks, handlers
  and the database. In a resource the confirmation key must then be declared in `virtual` too
  (startup error otherwise). The "Set password" row action of `users` does this:

```ts
setPassword: action({
  kind: 'row',
  label: 'Set password',
  icon: 'key',
  form: z.object({ password, passwordConfirmation: z.string().optional() }),
  fields: [{
    type: 'password',
    name: 'password',
    label: 'New password',
    confirm: { name: 'passwordConfirmation', label: 'Confirm new password' },
  }],
}),
// API: setPassword: async ({ tx, record, data }) =>
//   tx.user.update({ where: { id: record.id }, data: { passwordHash: await hashPassword(data.password) } })
```

**Relation options scope.** By default a `belongsTo` offers, and accepts on write, the records of the
target resource's own `scope`. The parent's server can narrow (or replace) that per relation:

```ts
// apps/example-api/src/fila/fila.config.ts — no new orders for undeliverable customers
defineResourceServer(orders, {
  policy: orderPolicy,
  actions: orderActions,
  relations: {
    customer: {
      scope: ({ user, operation, record }) => ({ NOT: { email: { endsWith: '.invalid' } } }),
      // targetScope: 'replace', // offer these INSTEAD of the target's scope (default 'and')
    },
  },
});
```

- `scope` gets `{ user, resource, relation, operation: 'options' | 'create' | 'update', record? }`
  (`record` is the stored parent on update) and returns a Prisma `where` on the target model, or
  `undefined`. It is server code; the client cannot widen it (unknown query params → 400).
- `?search=` of `options/:relation` offers only the pickable records; sending another id on
  create/update is a 422 under the foreign key with the same message as a nonexistent id.
- `targetScope: 'replace'` drops the target's scope entirely, **tenancy included**: repeat your
  tenant condition in the relation scope (`{ AND: [{ tenantId: user.tenantId }, …] }`). With
  `'replace'`, a scope that returns `undefined` offers every (non-trashed) record of the target model.
- `?ids=` still labels stored values (an old order keeps showing its customer's name): it resolves
  ids in the target's scope or in the pickable set, so with `'replace'` it can label records that
  `?search=` would not offer, never records the user cannot see otherwise. List filters are not
  restricted by the options scope: they only narrow rows the user already sees.
- On `options` the scope gets no `record` (the endpoint does not know which record the picker is
  for); on `update` it gets the **stored** record, not the new values of that `PATCH`. A scope that
  depends on the parent record must also make sense without it, or the edit picker offers ids the
  save then rejects.
- The check runs whenever the foreign key is in the body; the edit form only sends changed fields.

### 3. Register it — one line

```ts
// apps/example-resources/src/index.ts
export { USER_ROLES, users } from './users.ts';
export const exampleResources = [customers, products, orders, users] as const;
```

That is all. The API mounts `/api/admin/users` (both apps read `exampleResources`), and the panel
shows "Users" in the sidebar with list, create, view and edit pages at `/admin/users…`. When the server
needs more, wrap it in the API only:

```ts
defineResourceServer<typeof users, AppUser, Prisma.UserWhereInput>(users, {
  scope: ({ user }) => (user.isAdmin ? undefined : { id: user.id }), // ANDed into every query
  hooks: { beforeCreate: (data, { tx }) => data },                   // inside the write transaction
})
```

> **`users` in production — what the demo leaves open.** `users` is a demo: the API is open
> (`getUser: () => DEMO_USER`) and `role` is a normal editable field. Before copying it into a real app:
>
> - **Never put stored credentials in the resource.** `passwordHash`, tokens, API keys and reset codes
>   must not appear in `schema` (it is the `select`, so they would be returned), in `input` (they would
>   be writable through `POST`/`PATCH`), in table columns, filters or `search`. Fields that are in none
>   of them stay out of the response and cannot be written, filtered or sorted by: keep it that way. To
>   set a password from the panel, accept a **virtual** `password` and hash it in a hook (above), as the
>   demo does; login, rate limiting and resets still belong to your auth module.
> - **`role` is a privilege.** As written, any caller of `PATCH /users/:id` can make themselves
>   `admin`. Leave `role` out of `input`, or guard it with a field policy
>   (`policy: { …, fields: { role: (user) => user.role === 'admin' } }`), and block self-delete and
>   deleting the last admin with `delete: (user, record) => …` (or a `beforeDelete` hook).
> - **Scope every query.** `scope` (see above) is the row-level filter ANDed into every list, read,
>   write and `options` call; use it so an editor cannot read or modify other accounts.
> - **`getUser` fails closed:** return `null` for unauthenticated requests (→ 401). Then `scope`
>   (which rows exist), `policy` (what may be done with them) and hooks are the authorization the
>   toolkit gives you; the example API only shows `users` to its demo admin (`adminOnly` policy).

### 4. Tests

- `apps/example-resources/src/resources.test.ts`: the whitelist each resource derives against the
  generated metadata, and its input rules.
- `apps/example-api/test/users.e2e-spec.ts`: the generated endpoints against Postgres.
- `apps/example-web/e2e/admin-smoke.spec.ts`: list, create, search, edit and delete through the panel,
  one entry per resource.
- `apps/example-api/test/fila-virtual-fields.e2e-spec.ts` and `fila-relation-scope.e2e-spec.ts`: the
  virtual password never comes back (any read path, errors, logs) and the options scope cannot be
  bypassed; `apps/example-web/e2e/passwords.spec.ts`: the same through the panel.

### Cost

`users` was 51 lines in one file plus 2 changed lines in `index.ts`; no migration, no API code, no
route files. WP2.9 grew it to 101 lines (a virtual password and the "Set password" action), plus the
API's hashing hooks (`users.server.ts`, `passwords.ts`) and one migration for `passwordHash`. For comparison: `customers` 67, `products` 73, `orders` 98 lines (with a `belongsTo`
and a relation filter). What repeats across the four, and what the Fase 3 DSL should remove, is in
[`PLAN.md` §6](PLAN.md#patrones-repetidos-en-fase-1--candidatos-a-dsl).
