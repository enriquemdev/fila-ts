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
the list, create and edit pages from it. Server-only behaviour (scope, hooks) is added in the API with
`defineResourceServer`, so no ORM code reaches the browser bundle.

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
    user: DemoUser;               // what getUser returns; typed in scope and hooks
    tx: Prisma.TransactionClient; // `tx` in hooks
  }
}

export const filaOptions: FilaModuleForRootAsyncOptions = {
  resources: exampleResources,
  metadata: filaMetadata,
  path: 'admin',
  isGlobal: true,
  inject: [PrismaService],
  // getUser is required and fails closed: return null → 401. The demo is open on purpose.
  useFactory: (prisma: PrismaService) => ({ prisma, getUser: () => DEMO_USER }),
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
`GET /options/:relation`.

**Resources with server-only behaviour.** `resources` lists each resource **once**: wrap it in place
with `defineResourceServer` instead of also keeping the bare one (a resource registered twice makes
`FilaModule` fail at startup):

```ts
resources: [customers, products, orders, defineResourceServer(users, { scope, hooks })], // not [...exampleResources, wrappedUsers]
```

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
- A form field's `disabled: true` is **visual only**: the server still accepts that key in
  `POST`/`PATCH` while it is in `input`/`update`. For a read-only field, leave it out of `input` (and
  `update`) or reject it in a hook; `defineResource` warns in development about a `disabled` field that
  is still writable.
- `select` fields on an enum take their options from `z.enum`; `belongsTo` fields
  (`belongsTo(() => customers, { foreignKey, titleAttribute, searchable })`, see `orders.ts`) get a
  searchable combobox backed by `GET /:resource/options/:relation`.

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
  are evaluated in the browser with `resolveFormState`, the same fixed point the server uses: a hidden
  or disabled field's value never counts for the fields that depend on it. A layout node is hidden when
  none of its fields is visible. Until WP2.4 the server does not enforce them (see `disabled` above),
  so a field that can be hidden must be optional in `input` (`.nullish()`); a client-side `required`
  closure only blocks the form in the browser.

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
> - **Never put credentials in the resource.** `passwordHash`, tokens, API keys and reset codes must
>   not appear in `schema` (it is the `select`, so they would be returned), in `input` (they would be
>   writable through `POST`/`PATCH`), in table columns, filters or `search`. Fields that are in none of
>   them stay out of the response and cannot be written, filtered or sorted by: keep it that way, and
>   handle passwords in your auth module, not through the generic CRUD.
> - **`role` is a privilege.** As written, any caller of `PATCH /users/:id` can make themselves
>   `admin`. Leave `role` out of `input`, or guard it in the API with `defineResourceServer`
>   (`hooks.beforeUpdate`/`beforeCreate` rejecting changes unless `user.role === 'admin'`), and block
>   self-delete and deleting the last admin the same way.
> - **Scope every query.** `scope` (see above) is the row-level filter ANDed into every list, read,
>   write and `options` call; use it so an editor cannot read or modify other accounts.
> - **`getUser` fails closed:** return `null` for unauthenticated requests (→ 401). The generic
>   policies/permissions layer arrives in Fase 2 (WP2.1); until then `scope` and hooks are the only
>   authorization the toolkit gives you, so treat `users` as unsafe to expose without them.

### 4. Tests

- `apps/example-resources/src/resources.test.ts`: the whitelist each resource derives against the
  generated metadata, and its input rules.
- `apps/example-api/test/users.e2e-spec.ts`: the generated endpoints against Postgres.
- `apps/example-web/e2e/admin-smoke.spec.ts`: list, create, search, edit and delete through the panel,
  one entry per resource.

### Cost

`users` is 51 lines in one file plus 2 changed lines in `index.ts`; no migration, no API code, no
route files. For comparison: `customers` 67, `products` 73, `orders` 98 lines (with a `belongsTo`
and a relation filter). What repeats across the four, and what the Fase 3 DSL should remove, is in
[`PLAN.md` §6](PLAN.md#patrones-repetidos-en-fase-1--candidatos-a-dsl).
