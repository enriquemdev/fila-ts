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

With `app.setGlobalPrefix('api')` every resource lives at `/api/admin/<name>`:
`GET /` (list), `GET /:id`, `POST /`, `PATCH /:id`, `DELETE /:id`, `POST /bulk/delete` and
`GET /options/:relation`.

### 3. Web (Next.js 16, App Router)

Global stylesheet (Tailwind v4): `@import "@fila-ts/react/styles.css";`. Root layout: next-themes'
`ThemeProvider` and one `FilaToaster` (see `apps/example-web/src/app/providers.tsx`). Then three
files under the panel's base path, and never another route file:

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
    name: z.string().trim().min(2, 'Name must have at least 2 characters').max(100),
    email: z.string().trim().toLowerCase().max(255).pipe(z.email('Invalid email address')),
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
- `select` fields on an enum take their options from `z.enum`; `belongsTo` fields
  (`belongsTo(() => customers, { foreignKey, titleAttribute, searchable })`, see `orders.ts`) get a
  searchable combobox backed by `GET /:resource/options/:relation`.

### 3. Register it — one line

```ts
// apps/example-resources/src/index.ts
export { USER_ROLES, users } from './users.ts';
export const exampleResources = [customers, products, orders, users] as const;
```

That is all. The API mounts `/api/admin/users` (both apps read `exampleResources`), and the panel
shows "Users" in the sidebar with list, create and edit pages at `/admin/users…`. When the server
needs more, wrap it in the API only:

```ts
defineResourceServer<typeof users, AppUser, Prisma.UserWhereInput>(users, {
  scope: ({ user }) => (user.isAdmin ? undefined : { id: user.id }), // ANDed into every query
  hooks: { beforeCreate: (data, { tx }) => data },                   // inside the write transaction
})
```

### 4. Tests

- `apps/example-resources/src/resources.test.ts`: the whitelist each resource derives against the
  generated metadata, and its input rules.
- `apps/example-api/test/users.e2e-spec.ts`: the generated endpoints against Postgres.
- `apps/example-web/e2e/admin-smoke.spec.ts`: list, create, search, edit and delete through the panel,
  one entry per resource.

### Cost

`users` is 42 lines in one file plus 2 changed lines in `index.ts`; no migration, no API code, no
route files. For comparison: `customers` 67, `products` 73, `orders` 98 lines (with a `belongsTo`
and a relation filter). What repeats across the four, and what the Fase 3 DSL should remove, is in
[`PLAN.md` §6](PLAN.md#patrones-repetidos-en-fase-1--candidatos-a-dsl).
