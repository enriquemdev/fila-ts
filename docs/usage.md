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
2. **Stylesheet (Tailwind v4).** After the Tailwind imports add
   `@import "@fila-ts/react/styles.css";` (it registers the package sources with Tailwind and
   brings the panel's own theme: `--fila-*` tokens with neutral defaults, light and dark). Map your
   brand onto the `--fila-*` tokens if you want; see
   [Embedding in a host app](#embedding-in-a-host-app).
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

## Embedding in a host app

The panel is meant to live inside an existing Next.js + Tailwind v4 app with its own design system
(and its own shadcn-like tokens). It is isolated from the host's CSS in four ways.

### Stylesheet and layers

```css
/* app/globals.css of the host */
@import "tailwindcss";
@import "tw-animate-css";              /* the panel's open/close animations */
@import "shadcn/tailwind.css";         /* data-* variants and utilities (no-scrollbar…) */
@import "@fila-ts/react/styles.css";   /* @source of the package + the panel's theme and rules */

@custom-variant dark (&:is(.dark *));  /* class-based dark mode (next-themes attribute="class") */

/* …the host's own tokens, @theme, @layer base, components… */
```

- **`@source`.** `styles.css` registers the package's `src/` and `dist/` with Tailwind, so the host
  compiles the panel's classes with its own Tailwind. Nothing else to configure.
- **Layers.** fila adds no layer of its own: its CSS goes into Tailwind's layers. Default tokens in
  `theme` (zero specificity), the panel's scope rules in `base`, touch density in `utilities`
  (two attributes of specificity, so it wins over the components' `h-8`/`text-sm`). With Tailwind's
  usual order `@layer theme, base, components, utilities;` the host needs no `@layer` statement, and
  the host's `utilities` (e.g. a `className` on a fila component) beat fila's `base`.
- **Unlayered host CSS** beats every layer, Tailwind's utilities included. That is how the
  evaluation's `a { color: var(--brand) }` turned the "New user" link-button green on green. fila
  ships one unlayered guard: `[data-fila-scope] [data-slot] { all: revert-layer }` drops unlayered
  declarations on fila's own elements (they all carry `data-slot`) back to the layered ones, and
  `box-sizing: revert-layer` does the same for every element in the panel (a host
  `* { box-sizing: content-box }`). Specificity (0,2,0): it beats `a`, `a:hover`, `.prose a`; a host
  rule with more (an id, three classes) still wins. Prefer moving the host's global element rules
  into `@layer base`; then Tailwind's utilities win everywhere, inside and outside the panel.
  Consequence: inside the panel, style fila components with utilities or layered CSS, not with
  unlayered selectors. Your own markup rendered inside the panel (custom fields, cells, pages)
  carries no `data-slot`, so it keeps the host's styles; give it utilities if the host's global
  element rules don't suit it there.
- **Nothing leaks out.** Every rule of `styles.css` is under `[data-fila-scope]` or
  `[data-fila-density]`, except the default tokens on `:where(:root)` / `:where(.dark)`, which only
  define `--fila-*` variables (a test checks it). There is no `a`, `button`, `body` or `*` rule.

### Tokens: `--fila-*`

Components read only `--fila-*` variables (through the package's own theme keys: `bg-fila-primary`,
`text-fila-muted-foreground`, `rounded-fila-lg`, `font-fila-heading`), never the host's
`--primary`, `--muted`, `--border` or `--radius`, which a host may define with other meanings.
Defaults are shadcn's *neutral* palette (light, and dark under `.dark`). Set any `--fila-*` token
anywhere: on `:root`, on a wrapper around the panel, or on the panel root (`FilaPanel`'s
`className`/`style`). Utilities read the value where they apply, so the nearest one wins.

| `--fila-*` token | What | Example mapping from a shadcn-style host |
|---|---|---|
| `background` / `foreground` | Page and text | `var(--background)` / `var(--foreground)` |
| `card`, `popover` (+ `-foreground`) | Cards, dialogs, menus | `var(--card)`, `var(--popover)` |
| `primary` / `primary-foreground` | Primary buttons, checked controls, links | `var(--primary)` / `var(--primary-foreground)` |
| `secondary`, `accent` (+ `-foreground`) | Secondary buttons, hover, selected items | `var(--secondary)`, `var(--accent)` |
| `muted` / `muted-foreground` | Read-only surfaces / help text, placeholders | `var(--muted)` / `var(--muted-foreground)` |
| `destructive` (+ `-foreground`) | Delete, errors | `var(--destructive)` |
| `border`, `input`, `ring` | Lines, control borders, focus ring | `var(--border)`, `var(--input)`, `var(--ring)` |
| `sidebar`, `sidebar-foreground`, `sidebar-primary`, `sidebar-primary-foreground`, `sidebar-accent`, `sidebar-accent-foreground`, `sidebar-border`, `sidebar-ring` | Navigation | `var(--card)`, `var(--foreground)`, `var(--primary)`, …, `var(--selected)` for `sidebar-accent` |
| `chart-1` … `chart-5` | Reserved for widgets | — |
| `radius` | Base radius; `sm…4xl` are 0.6×…2.6× of it | `var(--radius)` |
| `font-heading` | Titles' font (unset: the inherited font) | `var(--font-heading)` |

```css
/* Brand the panel from the host's tokens (unlayered or in @layer base, after the imports). */
:root {
  --fila-primary: var(--brand-forest);
  --fila-primary-foreground: #fff;
  --fila-ring: var(--brand-forest);
  --fila-radius: 0.75rem;
}
```

**Migrating from 0.0.x (breaking).** Until WP2.11 the components used shadcn's utilities
(`bg-primary`, `rounded-lg`…) and so read the host's `--primary`, `--radius`… A host that themed
the panel through those variables must now set the `--fila-*` ones. To keep the old behaviour
(the panel follows the host's shadcn theme), paste this compatibility block:

```css
:root, .dark {
  --fila-background: var(--background); --fila-foreground: var(--foreground);
  --fila-card: var(--card); --fila-card-foreground: var(--card-foreground);
  --fila-popover: var(--popover); --fila-popover-foreground: var(--popover-foreground);
  --fila-primary: var(--primary); --fila-primary-foreground: var(--primary-foreground);
  --fila-secondary: var(--secondary); --fila-secondary-foreground: var(--secondary-foreground);
  --fila-muted: var(--muted); --fila-muted-foreground: var(--muted-foreground);
  --fila-accent: var(--accent); --fila-accent-foreground: var(--accent-foreground);
  --fila-destructive: var(--destructive); --fila-border: var(--border);
  --fila-input: var(--input); --fila-ring: var(--ring);
  --fila-sidebar: var(--sidebar); --fila-sidebar-foreground: var(--sidebar-foreground);
  --fila-sidebar-primary: var(--sidebar-primary);
  --fila-sidebar-primary-foreground: var(--sidebar-primary-foreground);
  --fila-sidebar-accent: var(--sidebar-accent);
  --fila-sidebar-accent-foreground: var(--sidebar-accent-foreground);
  --fila-sidebar-border: var(--sidebar-border); --fila-sidebar-ring: var(--sidebar-ring);
  --fila-radius: var(--radius); --fila-font-heading: var(--font-heading);
}
```

The host's `@theme inline` token block and its `--primary`, `--muted`… are no longer read by the
panel. `tw-animate-css`, `shadcn/tailwind.css` (its `data-*` variants and utilities such as
`no-scrollbar`) and the class-based `dark` variant still are.
Classes of your own code that customize fila components (`className`) keep working, but to follow
the panel's theme use the `fila-` names (`bg-fila-muted`). Custom components and lanes merging into
the package run `pnpm --filter @fila-ts/react tokens:namespace` (rewrites `src/`) and
`tokens:check` (fails on un-namespaced tokens; also a unit test).

**Dark mode** works as before with next-themes `attribute="class"` (the defaults switch under
`.dark`). A host with another switch (`[data-theme=dark]`, media query) sets the `--fila-*` tokens
for its dark theme itself; mapping them to host variables that already switch does it in one place.

### Portals

Base UI portals dialogs, sheets, menus, popovers, selects, comboboxes and tooltips. In fila they
portal into a container **inside** the panel root (`FilaScope`), not into `<body>`, so they inherit
the tokens set on a wrapper, the density and the guard. Consequences: don't put the panel inside an
element with `transform`, `filter`, `contain` or `overflow: hidden` + `position` (fixed popups
would be positioned or clipped by it); the panel root itself creates no stacking context (popups
use `z-50`). Outside a panel, wrap fila components in `<FilaScope>` (as `/ui-kit` does).
`FilaToaster` is mounted by the host outside the panel: it reads the global `--fila-*` defaults (or
your `:root` mapping).

**Base UI vs Radix.** fila's primitives are shadcn's `base-nova` style on Base UI. A host whose own
shadcn setup uses Radix works (separate portals and focus management, no shared context), but ships
two primitive libraries; prefer Base UI for the host's shadcn too when starting fresh.

### Density (`touch`)

```tsx
<FilaPanel density="touch" … />  {/* 'comfortable' (default) | 'touch' */}
```

`density` sets `data-fila-density` on the panel root; styles.css does the rest, for every component
and popup in the panel (no per-component props):

- every interactive target (buttons, links, inputs, selects, menu items, options, tabs,
  pagination, row action triggers, nav items, dialog close, calendar days, chip remove buttons) is
  at least 44×44 px (`--fila-target: 2.75rem`);
- checkboxes, radios and switches keep a compact look (20 px) with a 44×44 hit area (`::after`);
- inputs, selects, comboboxes and textareas use 16 px text, so iOS does not zoom on focus;
- the collapsed icon rail widens to fit 44 px items, the sidebar rail (mouse only) is hidden,
  `touch-action: manipulation` removes the tap delay.

A `fila-touch:` Tailwind variant is available for custom components inside the panel
(`fila-touch:p-4`). The example app reads a `fila_density=touch` cookie (its e2e touch projects set
it); a tablet app normally passes `density="touch"` always.

### Responsive layout and safe areas

- **Sidebar.** Below `lg` (1024 px; iPad portrait, phones) it is an off-canvas drawer opened by the
  header's menu button: a modal sheet with focus trapped, Escape and navigation close it, focus
  returns to the button. From `lg` it is the collapsible sidebar.
- **Tables.** The table scrolls sideways inside its own container (never the page) and the actions
  column is pinned to its right edge. A row with more than one action shows a single "⋮" menu
  ("Actions for {record}") when the **table** is narrower than 56 rem (`ROW_ACTIONS_INLINE_MIN_WIDTH`,
  measured on the table, so a table beside the sidebar on an iPad in landscape collapses too); with
  one action, or a wider table, the buttons stay inline. Below `md` the filters move into a bottom
  sheet behind a "Filters" button with the active count; the toolbar wraps. The bulk-action bar
  sticks under the header while the list scrolls. Column priorities (hide a column below a
  breakpoint) are not available yet: they need a column option in `@fila-ts/core`.
- **Top bar.** Below `md` the page's header actions (View, Delete, record actions…) move to a
  second row of the sticky top bar, which scrolls sideways if they still don't fit; the bar's
  measured height (`--fila-header-height`) keeps the sticky bulk-action bar below it.
- **Dialogs and sheets** are capped to the viewport and scroll inside; dialog footers (the action
  modal's buttons) stick to the bottom.
- **Safe areas.** With `viewport-fit=cover` (Next: `export const viewport = { viewportFit: 'cover' }`
  in the root layout), the header, sidebar, drawer, sheets and page content pad themselves with
  `env(safe-area-inset-*)`, so nothing sits under the notch or the home indicator.

Tests: `apps/example-web/e2e/touch/` runs on WebKit at 820×1180, 1180×820 and 390×844 with touch
(no page-level horizontal scroll, targets ≥ 44×44, controls ≥ 16 px, axe without serious/critical
violations), and `e2e/host-conflict.spec.ts` mounts a panel under hostile unlayered host CSS at
`/host-conflict` and compares computed styles inside and outside it.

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

## CSV export

A list can be downloaded as CSV: what the table shows (search, sort, filters, query builder, trash),
every page of it, through the same parser, whitelist, `scope` and policies as the list
(docs/protocol.md §20). It is **opt-in per resource on the server**:

```ts
// apps/example-api/src/fila/fila.config.ts
defineResourceServer(customers, { policy: exportableForAdmins, export: true }), // the table's columns
defineResourceServer(orders, { policy: orderPolicy, export: orderExport }),     // columns of its own

// apps/example-api/src/fila/exports.ts
export const orderExport: ResourceExportOptions<typeof orders, DemoUser> = {
  filename: 'orders',                                     // orders-2026-12-07T10-30-00Z.csv
  columns: [
    { field: 'reference' },
    { field: 'customer.name', label: 'Customer' },        // a belongsTo attribute, no N+1
    { field: 'status', values: 'label' },                 // the badge's label, not the raw enum
    { field: 'total' },                                   // money column → "Total (EUR)", 2 decimals
    { field: 'notes', visible: (user) => user.role === 'admin' }, // read rule: dropped otherwise
    { field: 'createdAt', label: 'Created', format: (value) => String(value).slice(0, 10) },
  ],
  // maxRows: 50_000, bom: false, booleans: ['Yes', 'No'],
};
```

- **Endpoint:** `GET /api/admin/<name>/export/csv?sort=&search=&filters=&trashed=` (the list's query
  minus `page`/`perPage`, which are a 400), plus `HEAD` with the same checks and no body. A resource
  without `export` answers 404.
- **Who:** `viewAny` **and** the new `export` policy rule. Like every rule, a resource with a
  `policy` but no `export` rule denies it (fail closed); `policy.export` on a resource without
  `export` is a startup error. `GET /_me` lists `export: true|false` only for exportable resources,
  and the panel shows its **Export CSV** button only when it is `true`.
- **Columns** come from the record schema only (never `input` or hidden fields): the table's columns
  by default, or `columns` (keys of the record schema, or `relation.field` of a declared `belongsTo`
  whose field is in the target's record schema; checked at startup).
- **Relation columns follow the target's access:** `customer.email` (an attribute the list does not
  already return through `relation.select`) is only exported to users with `viewAny` on
  `customers`; for others the column is dropped, like a `visible` rule that says no. The list's own
  relation title (`customer.name`) is always kept. Finer rules still go in `visible`.
- **Format:** UTF-8 with a BOM (Excel; `bom: false` per resource or module), CRLF, RFC 4180 quoting,
  dates `YYYY-MM-DD`, datetimes ISO UTC, decimals as exact strings. Cells starting with `=`, `+`, `-`,
  `@` (or their full-width forms `＝＋－＠`), tab or CR get a leading `'` (formula injection), except
  plain numbers such as `-12.50`.
- **The `'` stays visible.** Excel, LibreOffice and Numbers show it when they open the CSV: a phone
  `+1 555…` reads `'+1 555…` in the sheet. That is the price of never evaluating a cell. A column
  whose values are validated on write and can never start a formula may opt out with
  `{ field: 'phone', formulaGuard: false }` (cells are still quoted).

  > **Warning:** with `formulaGuard: false`, a value such as `=HYPERLINK("https://evil", "Click")`
  > runs in the spreadsheet of whoever opens the file. Only use it on fields whose input schema
  > rejects such values (e.g. a strict E.164 regex), never on free text.
- **Size:** rows are read in keyset batches (`batchSize`, default 500) and streamed with
  backpressure; a client that disconnects stops the queries. Above the row cap (`maxRows`, module
  default 10 000, at most 1 000 000) the export is refused up front with 422 `export_too_large` and
  the count, so a user narrows the filters instead of getting a truncated file. An error after the
  first byte aborts the response (never a clean-looking partial file).
- **Exact batches:** keyset batches need the cursor to be the stored value and the comparison to be
  the database's. The server checks each sort key against the Postgres catalog once per process:
  enums use Postgres' own order, and a sort on a column it cannot page exactly (a `timestamptz`
  with microseconds, a `real`, an enum with `@map`) uses `OFFSET` batches instead, with a warning in
  the log. Prefer `@db.Timestamptz(3)` for sortable timestamps. There is no snapshot: if rows move
  while a file is streaming so that a row repeats or the total no longer matches the count, the
  export **fails** (aborted response, `failed` audit) rather than send a wrong file; the user simply
  retries.
- **No concurrency limit:** the module does not limit how many exports run at once. Throttle the
  route in the host (`@nestjs/throttler`, a proxy) if that matters. Every `HEAD` runs the full
  `count`, so the default `navigate` mode counts twice per download.
- **Audit:** `FilaModuleOptions.export.onExport(event)` gets the user, resource, validated query,
  columns, rows and outcome (`completed`, `too_large`, `aborted`, `failed`), exactly once per
  export. For `completed` it runs before the response ends, and throwing aborts the download.
- **Cross-origin panels:** expose the export headers in CORS
  (`exposedHeaders: ['Content-Disposition', 'X-Fila-Export-Rows', 'X-Fila-Export-Limit']`) so the
  panel can show the file name, row count and cap.

**Client.** `dataProviderOptions.exportMode` chooses how the browser downloads. `navigate`, the
default when the session is in cookies, sends a `HEAD` preflight and then lets the browser download
the `GET` itself with a same-tab link: the file streams to disk and works on iPad Safari. A failed
`HEAD` is shown as the error (no second request). If the `GET` still fails before its first row
(rows were added past the cap, the database is down), the browser downloads a small
`<name>-export-error.txt` with the message and the panel stays where it was. `fetch`,
the default when the provider has its own `headers` or `fetch` (bearer tokens), reads the file into a
`Blob`, then saves it. Neither opens a window. Outside `ResourceTable`, use
`useDataProvider()().exportCsv({ resource, sorters, filters })` or `<ExportCsvButton>`.

## Page size cap

`perPage` is capped at 100 (`MAX_PER_PAGE`) by default. Raise or lower it for a whole panel, or for
one resource, between 1 and 1 000 (`HARD_MAX_PER_PAGE`):

```ts
// API: every resource of the module
FilaModule.forRootAsync({ ...filaOptions, maxPerPage: 250 });
// Web: the same value, so tables and requests stay within it
<FilaPanel maxPerPage={250} … />
// Shared resource: wins over both (server and client read it from the definition)
table: { maxPerPage: 500, perPageOptions: [50, 100, 500], … }
```

The server answers 400 above the effective cap, and `perPageOptions`/`defaultPerPage` above it are a
startup error on both sides. Bulk delete and bulk actions accept as many ids as one page holds (a
selection is at most a page), so size `transaction.timeout` when you raise it. For more rows than a
page, use the CSV export.

## Relation managers

A relation manager is the table of a parent's children on its View and Edit pages ("the orders of
this customer"), like Filament's. It reuses the child resource's whole table (columns, filters,
search, sort, pagination, actions) through `GET /:resource/:id/relations/:relation`
(docs/protocol.md §16). The example: `customers` → `orders`.

```ts
// customers.ts (parent): the child's belongsTo back to this resource is the `inverse`.
import { type AnyResource, defineResource, hasMany } from '@fila-ts/core';
import { orders } from './orders.ts';

export const customers = defineResource('customers', {
  // …
  relationManagers: {
    orders: hasMany((): AnyResource => orders, {
      inverse: 'customer',      // orders.relations.customer = belongsTo(() => customers, …)
      // label: 'Orders',       // default: the child's pluralLabel
      // pages: ['view', 'edit'] (default), readOnlyOnView: true (default)
    }),
  },
});
```

- **The import cycle.** `customers` imports `orders` and `orders`' `belongsTo` points back. Keep the
  `(): AnyResource =>` return annotation (without it TypeScript reports TS7022, "implicitly has type
  any … referenced in its own initializer"), and in the child do not touch the parent at module top
  level: write its id schema as `customerId: intId().schema` rather than `customers.id.schema`, or
  the ESM cycle hits the TDZ.
- **Registration.** The child must be registered in `FilaModule` with the **same instance** (`===`,
  checked at startup), as for any `belongsTo` target. Registered with `controller: false`, the manager
  is read-only on every page, with no links (the child has no pages of its own).
- **Server order.** Parent inside its `scope` (`operation: 'get'`, 404; a parent in the trash is
  accepted) → parent `view` (403) → child `viewAny` (403) → the query string against the **child's**
  whitelist (400) → child `scope` with `operation: 'relation'`, ANDed with `customerId = :id`, which no
  client filter can remove.
- **Writes** go through the child's own endpoints, policy and scope: nothing new to secure. On Edit
  (and on View with `readOnlyOnView: false`) "New order" opens `/admin/orders/create?customerId=<id>`
  with the customer prefilled, plus `returnTo=<the customer page>`: saving or cancelling comes back to
  the customer instead of the orders list. Only a View/Edit page of the panel is accepted as
  `returnTo`.
- **Read-only cases.** View (by default), a child with `controller: false`, a user whose `_me` denies
  the child's `viewAny` (the manager is not shown), and a parent in the trash (managers read-only, its
  Edit page closed).
- **Scope.** If the child's scope narrows by `operation`, include `relation` (see "Soft deletes" and
  protocol §11.2 for the full list): a scope that only restricts `list`/`get` shows every child here.

## Soft deletes (trash)

`softDeletes: true` turns `DELETE` into "move to the trash": a nullable `DateTime` column (default
`deletedAt`, or `softDeletes: { field }`) is set instead of deleting the row (docs/protocol.md §18).

```prisma
model Customer {
  // …
  email     String    @unique   // made partial by a migration, see below
  deletedAt DateTime?
}
```

```ts
// customers.ts: the column is in `schema` (the client needs it), never in `input`/`update`.
schema: z.object({ /* … */ deletedAt: z.iso.datetime().nullable() }),
softDeletes: true,
```

What you get:

- Lists hide the trash by default; the table's **Trash** filter (`?trashed=with|only`) shows it, with
  trashed rows dimmed. `getMany` asks `trashed=with`, so references still resolve.
- `DELETE /:id` and bulk delete trash active records; `restore` and `forceDelete` are built-in row,
  bulk and View actions (`POST /:resource/actions/restore|forceDelete` with `{ id }` or `{ ids }`).
  They are listed in `table.actions`/`bulkActions` by default for resources with soft deletes.
- `GET /:id` and the parent of a relation manager accept a trashed record; `PATCH`, `DELETE` and
  custom actions on it are 404; a foreign key to a trashed record is 422; `options` pickers skip the
  trash; global search skips it.
- **Abilities.** Policy rules `restore`, `restoreAny`, `forceDelete`, `forceDeleteAny` (a resource
  with a `policy` denies them unless declared, like every built-in). A record's `$abilities` follow
  its state: in the trash `update`, `delete` and custom row actions are `false`; active, `restore` and
  `forceDelete` are `false`. The panel never opens Edit for a trashed record.
- **Hooks.** `beforeRestore`/`afterRestore` (`operation: 'restore'`). `beforeDelete`/`afterDelete` run
  on the soft delete (`'delete'`/`'bulkDelete'`) **and again** on `forceDelete` (`'forceDelete'`):
  check `context.operation` in cleanup that must only run once. `restore` and `forceDelete` also call
  the `scope` with their own operation name.
- **Unique keys.** A full unique index keeps the key of a trashed row taken (a new customer cannot use
  a deleted customer's email, and the list does not show why). Make it partial in a migration — Prisma
  cannot write the predicate — keeping `@unique` in the schema and Prisma's index name so
  `prisma migrate diff` stays empty and a P2002 still maps to the field:

  ```sql
  -- prisma/migrations/20261207220000_customer_email_unique_active/migration.sql
  DROP INDEX "Customer_email_key";
  CREATE UNIQUE INDEX "Customer_email_key" ON "Customer"("email") WHERE "deletedAt" IS NULL;
  ```

  Restoring a record whose key an active one now holds answers 422 `unique` on that field (veto it in
  `beforeRestore` if you prefer another status). Never `findUnique` by such a key: trashed duplicates
  may exist.
- **Files.** Soft delete keeps a record's uploaded files (a restore needs them).

## Global search (Cmd+K)

`globalSearch` adds a resource to the panel's command palette (`⌘K` / `Ctrl+K`, the search button
in the top bar) backed by `GET /_search?q=…` (docs/protocol.md §17). It needs `recordTitle`.

```ts
// customers.ts
recordTitle: 'name',
globalSearch: { details: ['email', 'phone'] },
// or: globalSearch: true, or { fields: ['name', 'email'], details: […], limit: 5 }
```

- `fields` (what `q` matches; default `table.search`, else `[recordTitle]`) and `details` (label →
  value lines under the title) are whitelisted paths of the schema, relation paths included (they
  read the related record with the parent's scope only, as §11.2 says). `limit` defaults to 5.
- Per resource, in navigation order: `viewAny` (else the resource takes no part), `scope` with
  `operation: 'search'`, no trash, ordered by `recordTitle` then `id`. A result whose `view` the policy
  denies is left out, so a result never opens a 403 page. Resources with `controller: false` never
  take part.
- The palette appears when at least one resource with `globalSearch` is listable. It searches from 2
  characters with a 200 ms debounce (Enter searches at once), and Enter or a click opens the record's
  View. It is an ARIA combobox: focus stays in the input, arrows move through the results.
- Every search runs one `ILIKE '%…%'` per resource and field. On big tables add a trigram index in a
  migration: `CREATE EXTENSION IF NOT EXISTS pg_trgm;` and
  `CREATE INDEX … ON "Customer" USING gin ("name" gin_trgm_ops);`.
