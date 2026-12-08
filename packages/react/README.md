# @fila-ts/react

React/Next.js admin panel for fila-ts: renders the resources defined with `@fila-ts/core` on top of
[Refine](https://refine.dev) (headless) and shadcn/ui primitives. Inspired by
[Filament](https://filamentphp.com) (MIT); not affiliated with it.

Everything with global React context is a **peer dependency** (`react`, `next`, `@refinedev/*`,
`@tanstack/react-query`, `@tanstack/react-table`, `react-hook-form`, `@hookform/resolvers`,
`next-themes`, `sonner`, `zod`, `@fila-ts/core`): one instance per app.

## Data provider / Panel

### Setup in a Next app

```tsx
// app/admin/admin-panel.tsx — a client module: resources hold zod schemas and functions, which
// cannot be passed from a Server Component.
'use client';
import { FilaPanel } from '@fila-ts/react';
import { resources } from '@/resources';

export function AdminPanel({ children }: { children: React.ReactNode }) {
  return (
    <FilaPanel basePath="/admin" apiUrl={process.env.NEXT_PUBLIC_API_URL!} resources={resources}>
      {children}
    </FilaPanel>
  );
}

// app/admin/layout.tsx
export default function Layout({ children }: LayoutProps<'/admin'>) {
  return <AdminPanel>{children}</AdminPanel>;
}

// app/admin/[[...slug]]/page.tsx — one catch-all serves every page of the panel.
import { FilaPage } from '@fila-ts/react';
export default function Page({ params }: PageProps<'/admin/[[...slug]]'>) {
  return <FilaPage params={params} />;
}
```

The host mounts its providers once in the root layout: next-themes' `ThemeProvider` and a single
sonner `<Toaster>` (notifications render there; `FilaPanel` never mounts another).

### `<FilaPanel>`

Configures `<Refine>` inside the `<Suspense>` boundary that `cacheComponents` requires, and provides
the panel context.

| Prop | Default | |
|---|---|---|
| `resources` | — | `defineResource` results. Define the array outside render (it is a dependency). |
| `basePath` | `'/admin'` | Where the catch-all lives. Refine resources get full paths under it. |
| `apiUrl` / `dataProviderOptions` | — | Built-in data provider (`createFilaDataProvider`); options: `headers`, `credentials`, `fetch`, `validateQueries`. |
| `dataProvider` | — | Your own provider instead of `apiUrl` (must speak the protocol). |
| `layout` | `PanelLayout` | Component wrapping every page (`{ children }`). `MinimalLayout` is a bare alternative. See [Panel layout](#panel-layout). |
| `brand`, `icons`, `linkComponent`, `defaultSidebarOpen`, `shell` | `'Admin'`, defaults, `PanelLink`, cookie, `{}` | Options of the default layout, see [Panel layout](#panel-layout). |
| `views` | `defaultViews` | Views for every resource (`list`, `create`, `show`, `edit`) and `home`, `notFound`. |
| `resourceViews` | `{}` | Views for one resource by name; they win over `views`. |
| `authProvider`, `accessControlProvider` | — | Passed to Refine. A 401/403 reaches `authProvider.onError`. The navigation is filtered by the server's abilities (`abilities`), not by `accessControlProvider`. |
| `abilities` | `true` | Load `GET {apiUrl}/_me` once per session (`useAbilities()`): the navigation and the home hide resources without `viewAny`; list/create/edit pages the user may not open show "Not allowed" (`FilaForbidden`). Optimistic while unknown (loading, error, no `custom` in the data provider): the server's 403 is the authority. `false` for a server without `_me`. |
| `notificationProvider` | `sonnerNotificationProvider` | |
| `queryClient` | one `createFilaQueryClient()` per panel | Share a client with the host; create it once (`useState`). |
| `options` | `syncWithLocation`, `warnWhenUnsavedChanges`, pessimistic mutations, no telemetry | Refine options merged over the defaults. |
| `fallback` | `null` | Suspense fallback while Refine's router reads the URL. When wrapping `<FilaPanel>` in `<FilaSidebarState>`, pass the skeleton to `<FilaSidebarState fallback={...}>` so it is not shadowed during PPR. |

### Routing: `<FilaPage>` and the view registry

`FilaPage` (a Server Component) awaits the catch-all's `params` inside `<Suspense>` and renders
`FilaView`, which resolves the page from **its own params** — never from Refine's
`useResourceParams()` or the current pathname, which are wrong in the hidden page instances Next keeps
mounted (`cacheComponents`/Activity; docs/WORKPLAN.md §5, "Desviación WP0.2").

| URL (under `basePath`) | Page | View props |
|---|---|---|
| `/` | `home` | `{ resources }` |
| `/{resource}` | `list` | `{ resource }` |
| `/{resource}/create` | `create` | `{ resource }` |
| `/{resource}/{id}` | `show` | `{ resource, id }` |
| `/{resource}/{id}/edit` | `edit` | `{ resource, id }` |
| anything else | `notFound` | `{ reason, resource? }` |

`id` is parsed with the resource's codec (`intId()` → `number`): a malformed id (`/customers/007`)
is `notFound` with reason `invalid-id`, without calling the API, as the server would answer 404.
`create` wins over an id. The not-found view renders inside the panel (HTTP 200).

A view is chosen as `resourceViews[name][page] ?? views[page] ?? defaultViews[page]`. The default
`list` is [`ResourceTable`](#resourcetable); the other defaults are placeholders that read real
data (show, edit as JSON) with loading, error and not-found states until WP1.6 registers
`ResourceForm` as `create`/`edit` in `panel/default-views.ts`.

```tsx
<FilaPanel
  resources={resources}
  apiUrl={API}
  views={{ list: ResourceTable }}
  resourceViews={{ orders: { show: OrderShow } }}
/>
// A view: (props: FilaRecordViewProps) => …  — use props.resource / props.id, not useResourceParams()
```

**Access (WP2.1).** `FilaView` asks `useRouteAccess(route)`: the list needs `viewAny`, create needs
`create` (both from `_me`), edit needs the `$abilities.update` of the record the edit page loaded
(read from Refine's cache, no extra request). A denied page renders `FilaForbidden` instead of the
view. `useAbilities()` gives `status` (`loading` | `ready` | `unavailable`), `user`, `resources`,
`forResource(name)` (pass it to core's `abilityChecker` for a schema's `can`), `allows(name, ability)`
and `refetch()`; invalidate `FILA_ME_QUERY_KEY` after a login change.

Hooks (inside `FilaPanel`): `useFilaPanel()` (basePath, resources, `resourcesByName`, urls, views),
`useFilaResource(name)`, `useFilaUrls()` (`home()`, `list(r)`, `create(r)`, `show(r, id)`,
`edit(r, id)`; ids formatted with the codec and URL-encoded) and `useFilaRoute()` (the `FilaRoute`
of the page a component renders in). `PanelLink` is a client-side link through Refine's router (the
package never imports `next/link`). Pure helpers: `resolveFilaRoute`, `createFilaUrls`,
`normalizeBasePath`, `routeKey`, `toRefineResources`.

### `createFilaDataProvider(options)`

A Refine `DataProvider` for the admin protocol ([docs/protocol.md](../../docs/protocol.md)):

| Method | Request |
|---|---|
| `getList` | `GET {api}/{resource}?page&perPage&sort&search&filters` (`serializeListQuery`). The `$search` pseudo-filter becomes `search=`: NUL characters (`\u0000`) are stripped, length is bounded to `MAX_STRING_LENGTH` Unicode code points (never splitting surrogate pairs) and `MAX_SEARCH_TERMS` terms (when `splitSearchTerms` is true), and `search` is omitted when the resource has no searchable fields. `page`/`perPage` are clamped to `MAX_PAGE` and the page cap (`table.maxPerPage`, else the `maxPerPage` option, else `MAX_PER_PAGE`; views must still clamp their own state, review I2). Sorters are deduplicated, filtered to sortable fields when `resources` is passed, and capped at `MAX_SORTERS` (first ones win). Filter conditions without a string `field` (and `$search` nested inside `and`/`or`) are dropped. |
| | `pagination.mode` `off`/`client`: `page=1&perPage=<page cap>`, and the call **fails** (`too_many_records`) if `total` is larger (no silent truncation, N7). |
| `getMany` | `getList` with `filters=[{"field":"id","operator":"in",…}]`, chunked by `MAX_IN_VALUES` ids (or the page cap, if lower) and 4 KB of encoded URL, at most `GET_MANY_MAX_CONCURRENCY` (4) requests in flight; reordered as requested (canonicalized via `resource.id.filterSchema` when `resources` is passed, e.g. uppercase UUIDs), missing ids omitted. |
| `getOne`, `create`, `update`, `deleteOne` | `GET`/`POST`/`PATCH`/`DELETE` `{api}/{resource}[/{id}]` (ids URL-encoded; empty, `.` and `..` segments are rejected as `invalid_request`). |
| `deleteMany` | `POST {api}/{resource}/bulk/delete { ids }` (one request, all or nothing). Returns `{ data, count }` where `count` is the server's actual deleted count (may be less than `ids.length`). |
| `exportCsv` | The CSV export of the table's state (`{ resource, sorters, filters }`, protocol §20.9): `navigate` mode (default without own `headers`/`fetch`) sends a `HEAD` preflight and lets the browser download the `GET` (same-tab link, streams to disk, iPad-safe); a failed `HEAD` is the error (no second request; 405/501 go straight to the download), and a navigated `GET` that fails anyway downloads a small `*-export-error.txt` instead of leaving the panel; `fetch` mode (default with `headers`/`fetch`) downloads a `Blob` with the provider's headers and saves it with `<a download>`. Never `window.open`. Errors (403, 400, 422 `export_too_large`) reject before any download. `exportCsvUrl(params)` returns the URL; `canExportCsv(provider)` tells whether a provider has it. |
| `custom` | Any method on a URL **relative to `apiUrl`** (or absolute inside it; anything else is refused, as the headers may carry credentials). `GET`/`HEAD` requests with a `payload` are rejected as `invalid_request` before `fetch`. `query` accepts a plain object or `URLSearchParams`: values are stringified and arrays emit repeated parameters (`?ids=1&ids=2`, matching `serializeOptionsQuery`); `sorters`/`filters` use the protocol format (with the same client bounds). |

Options: `apiUrl`, `resources` (recommended: lets the provider drop non-sortable sorters and
unsupported `$search`, respect `splitSearchTerms: false` — without `resources`, `search` is split
and capped at `MAX_SEARCH_TERMS`, the protocol default — canonicalize `getMany` ids, and enable
`validateQueries`), `fetch`, `headers` (object or `() => HeadersInit | Promise<HeadersInit>`, e.g.
a fresh token; rejections are wrapped as `FilaHttpError` unless already one or an `AbortError`;
`meta.headers` is ignored on purpose, because Refine fills `meta` from the page's query string and
a crafted link could otherwise set `Authorization`), `credentials` (`'include'` for cookie auth on
another origin), `maxPerPage` (the page cap of the server's `FilaModule`, protocol §20.10; `FilaPanel`
passes its `maxPerPage` prop), `exportMode` (`'navigate' | 'fetch'`, see `exportCsv`), and `validateQueries` (dev aid, defaults to `true` when `NODE_ENV === 'development'`:
`console.warn` **once** per issue about anything dropped/bounded on the client or anything
`parseListQuery` would reject). React Query's abort signal is passed to `fetch`.

Relation options (`GET {api}/{resource}/options/{relation}`, §10.4):
- `relationOptionsParams({ resource, relation, search | ids, splitTerms? })` returns `RelationOptionsParams | null`:
  - built from core's `serializeOptionsQuery`: one `ids` parameter per id (`?ids=1&ids=2`, so string
    ids containing commas are never split), up to `MAX_IN_VALUES` ids per request;
  - returns `null` when `ids` is empty (`ids: []`), so callers never send `?ids=` (which the server
    would treat as absent and answer with the first `MAX_OPTIONS` records);
  - strips NUL characters from `search`, bounds it to `MAX_STRING_LENGTH` Unicode code points, and
    caps terms at `MAX_SEARCH_TERMS` when `splitTerms` is `true` (default; pass the **target**
    resource's `table.splitSearchTerms`);
  - rejects `ids` + `search` together, `ids.length > MAX_IN_VALUES`, empty string ids, and
    empty/`.`/`..` segments.
- Usage with Refine 5's `useCustom` (note that `useCustom` reads `config.query` and `queryOptions.enabled`):

```tsx
const params = relationOptionsParams({
  resource: 'orders',
  relation: 'customer',
  ids,
});
const { result, query } = useCustom<OptionsResponse, FilaHttpError>({
  url: params?.url ?? '',
  method: 'get',
  config: params ? { query: params.query } : undefined,
  queryOptions: { enabled: params !== null },
});
```

- `fetchRelationOptions(dataProvider, request)` fetches them directly, returning `[]` without
  requesting when `ids: []`, chunking `ids` by `MAX_IN_VALUES` and keeping their order.

### Errors

Every rejection is a `FilaHttpError` (`isFilaHttpError`): Refine's `HttpError` with `statusCode`,
`message`, `errors?` and `code?`.

- A protocol error body (`FilaErrorBody`) is forwarded as is, with the response's status: `errors`
  keeps `_form` and keys that name no field. Refine's `useForm` only maps keys that were sent as
  variables, so forms must show the rest: `getFormErrors(error, fieldNames)` →
  `{ fieldErrors, formErrors }` (`splitFormErrors`, docs/protocol.md §9.2).
- Any other body (a proxy's HTML page) becomes a generic message for its status: no server internals.
- `statusCode: 0` for client-side failures: `network` (retryable), `invalid_response` (a 2xx that is
  not what the protocol promises), `too_many_records`, `invalid_request` (an operator outside the
  protocol, a `custom` URL outside `apiUrl`). An aborted request rejects with its `AbortError`.

`createFilaQueryClient(config?)` / `filaQueryClientConfig(config?)`: React Query defaults of the panel.
Queries retry only network errors and 5xx, at most twice (`shouldRetryRequest`); **never a 4xx**.
Mutations never retry. No refetch on window focus; previous data kept while a list changes page.

## ResourceForm

`ResourceCreateView` and `ResourceEditView` are registered in `defaultViews` for `create` and `edit`
pages. Both wrap `<ResourceForm>`, which builds a `react-hook-form` + `@hookform/resolvers/zod` form
directly from `resource.form.fields`, `resource.input` (`create`) and `resource.update` (`edit`).

```tsx
import { ResourceForm } from '@fila-ts/react';
import { orders } from '@my-app/resources';

<ResourceForm resource={orders} action="create" />
<ResourceForm resource={orders} action="edit" id={42} redirect="show" />
```

- **Fields**: `text`, `email`, `textarea`, `number` (keeps `decimalString()` as a canonical string
  with `type="text" inputMode="decimal"` — note `min`/`step` HTML attributes are not applied on
  decimal inputs, enforce bounds in the Zod schema; `int`/`float` preserve typed text and parse to
  finite numbers for validation/submit), `select` (explicit `options` or enum values
  from `resource.input`), `toggle` (`Switch`), `date` (`DatePicker` with `DateOnly` `YYYY-MM-DD`,
  never `new Date()`), `datetime` (`datetime-local` with `step="1"` ↔ ISO UTC), and `belongsTo`
  (`BelongsToFieldControl`: searchable `Combobox` against `options/:relation` with `?ids=` initial
  label resolution and target `splitSearchTerms` bounding).
- **Partial `PATCH`**: on `edit`, only dirty fields present in `resource.update` are sent
  (`pickDirtyPatch`). Non-updatable fields (e.g. a natural PK `id`) are automatically disabled.
- **Server errors**: mapped via `getFormErrors(error, fieldNames)` — 422 validation/FK/unique errors
  appear under each rendered field (`customerId`, `sku`, …), while `_form`, unrendered field errors,
  and 403 `forbidden` / 409 / 5xx appear in a form-level `role="alert"` banner (F0 gate I7).
- **Not found & header**: a 404 in `edit` renders a dedicated `"<Resource> not found"` state without
  retrying (F0 gate N1). Edit publishes `recordTitle` via `useFilaPageHeader` and renders a top-bar
  "View" link (or custom `headerActions`) through `<FilaPageHeaderActions>`.
- **Unsaved changes & `<Activity>`**: `useUnsavedChangesGuard` prompts before closing the tab
  (`beforeunload`), following an in-app `<a>` link, or traversing browser history (`popstate`
  back/forward) while dirty; it stays active after failed submits and resets discarded drafts only
  when the user confirms leaving (or saves). Limits imposed by Next.js App Router (no pre-navigation
  blocker hook): cancelled back/forward briefly traverses and restores the guarded entry via
  `history.go(delta)` using `window.navigation.currentEntry.index` (in browsers without the
  Navigation API, undo falls back to `history.go(1)` for Back, while `<Activity>` preserves the
  dirty draft across unconfirmed hides so navigating back recovers it); imperative `router.push`
  calls outside `<a>` clicks are not intercepted.

## Panel layout

`FilaPanel`'s default `layout` is `PanelLayout`: the `AdminShell` above, driven by the panel. It
builds the sidebar from the resources, highlights the item of the current pathname, shows the
breadcrumbs and actions of the visible page, and the user menu of the `authProvider`.

### Host setup

```tsx
// app/admin/admin-panel.tsx — the client wrapper (resources cannot cross the RSC boundary)
'use client';
import { FilaPanel } from '@fila-ts/react';
import Link from 'next/link';
import { resources } from '@/resources';

const brand = { name: 'Acme', description: 'Back office', logo: <AcmeLogo /> }; // stable object
const shell = { themeToggle: { mode: 'menu' } } as const;

export function AdminPanel({ children }: { children: React.ReactNode }) {
  return (
    <FilaPanel
      basePath="/admin"
      apiUrl={process.env.NEXT_PUBLIC_API_URL!}
      resources={resources}
      brand={brand}               // name/description/logo; it always links to basePath
      linkComponent={Link}        // optional: default is PanelLink (Refine's router → next/link)
      authProvider={authProvider} // optional: user menu + sign out
      shell={shell}
    >
      {children}
    </FilaPanel>
  );
}

// app/admin/layout.tsx — a Server Component: + 2 lines for the sidebar cookie
import { FilaSidebarState } from '@fila-ts/react';
import { cookies } from 'next/headers';
export default function Layout({ children }: LayoutProps<'/admin'>) {
  return (
    <FilaSidebarState cookies={cookies}>
      <AdminPanel>{children}</AdminPanel>
    </FilaSidebarState>
  );
}
```

Define `brand`, `shell` and `icons` outside render (module scope or `useMemo`): inline objects
re-render the shell on every render of the panel.

### Sidebar state (cookie)

The sidebar writes `fila_sidebar_state` (`'true'`/`'false'`) on every toggle. `FilaSidebarState` (a
Server Component) reads it with the `cookies` function the host passes (the package never imports
`next/headers`) and provides it to every `FilaPanel` below as `defaultSidebarOpen`, so a collapsed
sidebar is already collapsed in the server HTML: no flash after a reload.

- **`cacheComponents`**: reading cookies is request data, so it must happen inside `<Suspense>`.
  `FilaSidebarState` brings its own boundary (`fallback` prop, default `null`). It costs nothing:
  the panel already renders under `FilaPanel`'s boundary (Refine's router reads the URL), so none of
  it was in the prerendered shell anyway. If you show a loading skeleton during PPR, pass it to
  `<FilaSidebarState fallback={...}>` rather than `<FilaPanel fallback={...}>` (otherwise the
  outer `fallback={null}` shadows it).
- Without `FilaSidebarState` the sidebar starts open. A `defaultSidebarOpen` prop on `FilaPanel`
  wins over the cookie. Helpers for custom setups: `readSidebarState(cookieStore)`,
  `FILA_SIDEBAR_COOKIE`.

### Navigation from resources

Each visible resource becomes a sidebar item linking to its list page, from its `navigation`
metadata (`@fila-ts/core`):

| `navigation.` | Effect |
|---|---|
| `group` | Labeled, collapsible group (blank/whitespace-only is treated as ungrouped). Ungrouped resources go first, unlabeled, after the home item. Groups follow `shell.navigationGroups` order, then the order of their first sorted item. |
| `sort` | Ascending finite number inside a group; resources without a finite `sort` follow after those with one; ties by deterministic label collation (`locale`, default `'en'`) then `resource.name`. |
| `icon` | Key in the icon registry (below). Missing → a generic icon (`fallbackNavigationIcon`). |
| `hidden` | Left out of the navigation (its pages still work). |

The label is the resource's `pluralLabel`. A "Dashboard" item for the panel home comes first
(`shell.homeLabel`, `false` to drop it) and matches its own path **exact**-only (never active on
404s, hidden resources, or custom routes). `shell.navigation(groups)` gets the generated
`NavGroup[]` and returns the final one (add links, badges, reorder). `accessControlProvider` does
not filter sidebar items yet (WP2.1 Policies); hide or filter items statically via
`navigation.hidden` or `shell.navigation(groups)` in the meantime. The pure helper is exported:
`navigationFromResources(resources, { href, icons, groups, label, locale, home })`.

### Icon registry

`navigation.icon` is a string key (core has no React). `defaultNavigationIcons` maps a small set of
lucide icons by their kebab-case name: `bar-chart bell book box boxes briefcase building calendar
credit-card dashboard database file-text folder globe home image key list lock mail map-pin message
package receipt settings shield shopping-bag shopping-cart star tag tags truck user users wallet`.

```tsx
import { BadgePercentIcon } from 'lucide-react';
const icons = { discounts: BadgePercentIcon, users: MyUsersIcon, logo: <svg … /> };
<FilaPanel icons={icons} … />  // merged over the defaults; yours win
```

An entry is a component (rendered with `aria-hidden`) or a ready element. An unknown key renders
the generic icon; in development it also logs one `console.warn` per key.

### Brand, links, theme toggle, user menu

- **Brand**: `brand` is a string or `{ name, description?, logo? }` (default `'Admin'`); it links to
  `basePath`.
- **Links**: `linkComponent` is used for navigation, breadcrumbs, brand and user-menu links. Default
  `PanelLink` (Refine's router link, which is Next's `Link` in a Next host); pass `next/link`'s
  `Link` directly if you prefer.
- **Active item**: from the current pathname (Refine's `useParsed()`); the longest matching `href`
  wins, so a record page keeps its resource active.
- **Theme toggle**: in the header by default; `shell.themeToggle`: `false` or `ThemeToggleProps`
  (`{ mode: 'menu' }` for Light/Dark/System). Needs the host's next-themes `ThemeProvider`.
- **User menu**: only with an `authProvider` whose `getIdentity()` returns a mappable identity.
  The user comes from `useGetIdentity()` mapped by `shell.identityToUser` (default
  `defaultIdentityToUser`: `name` → `fullName` → `email` → `id`, `email`, `avatarUrl`/`avatar`);
  "Sign out" calls `useLogout()`. Extra entries: `shell.userMenuItems`. No `authProvider` (or an
  `authProvider` without `getIdentity`) → no user menu; use `shell.headerActions` if you need a
  standalone sign-out button without `getIdentity`.
- Also in `shell`: `headerActions` (global top-bar content), `sidebarFooter`, `sidebarCollapsible`,
  `labels` (shell strings), `breadcrumbLabels`, `contentClassName`.

### Breadcrumbs and header actions from the page

The layout shows the breadcrumbs and top-bar actions of the **visible page**. By default they come
from the page's route (`defaultBreadcrumbs`), Filament style:

| Page | Breadcrumbs |
|---|---|
| home | none |
| list | `Customers` |
| create | `Customers / Create` |
| show | `Customers / Ada Lovelace` |
| edit | `Customers / Ada Lovelace / Edit` |
| not found | `Customers / Not found` or `Not found` |

The record's title comes from the view, which is the one that loads it. Views call
`useFilaPageHeader` for breadcrumbs/record titles and render `<FilaPageHeaderActions>` for top-bar
actions:

```tsx
import {
  FilaPageHeaderActions,
  recordTitleOf,
  useFilaPageHeader,
  type FilaRecordViewProps,
} from '@fila-ts/react';

function OrderEdit({ resource, id }: FilaRecordViewProps) {
  const { result } = useOne({ resource: resource.name, id });     // never useResourceParams()
  useFilaPageHeader({
    recordTitle: recordTitleOf(resource, result), // record[resource.recordTitle]; id until loaded
    // breadcrumbs: [...]                         // or replace them entirely
  });
  return (
    <>
      <FilaPageHeaderActions>
        <DeleteButton id={id} />                  {/* top bar, before global headerActions */}
      </FilaPageHeaderActions>
      …
    </>
  );
}
```

- `recordTitle` replaces the id in the default breadcrumbs; `breadcrumbs` replaces them all (the last
  entry is the current page). Both are optional; several components of a page may publish, merged
  field by field. Values are compared (breadcrumbs by label and href), so calling it every render is
  cheap.
- `<FilaPageHeaderActions>` portals its children into `<FilaPageHeaderActionsSlot />` in the top
  bar, keeping them **inside the page's React subtree**: `useFilaRoute()`, `FormProvider`, and the
  page's error/`<Suspense>` boundaries keep working, multiple action blocks compose naturally, and
  React `<Activity>` hides portaled nodes when the page is inactive.
- **Activity**: Next keeps visited pages mounted but hidden (`cacheComponents`). Pages publish from
  layout effects and withdraw in their cleanup; React tears those down in a hidden subtree and runs
  them again when it is shown, so a hidden page never overwrites the visible page's header, and
  back/forward restore the right one. Each `FilaView` registers its page with its **own route** via
  `<FilaPageScope>`.
- Before any page registered (server render, hydration) the layout derives the breadcrumbs from the
  pathname for known panel routes, so the first paint already has them (with the id; the title
  follows once loaded). Unknown pathnames under `basePath` produce no fallback breadcrumb (never a
  false `"Not found"` on custom sibling routes).
- Outside a `FilaPage` (a custom route under the panel layout), unscoped `useFilaPageHeader` calls
  share a fallback page so multiple hooks on the same custom page merge cleanly; wrap a custom page
  in `<FilaPageScope>` for explicit isolation. `useFilaPageHeaderState()` reads the visible page's
  header (for a custom layout).

### Writing a custom layout

`layout={MyLayout}` receives `{ children }`. Inside it: `useFilaPanel()` (resources, urls…),
`useFilaShellConfig()` (brand, icons, link, `defaultSidebarOpen`, `hasAuthProvider`, `shell`
options), `useFilaPageHeaderState()`, `<FilaPageHeaderActionsSlot />` (portal target for
`<FilaPageHeaderActions>`), and the pure helpers `navigationFromResources` and `defaultBreadcrumbs`.
`PanelLayout` itself is ~100 lines over `AdminShell`.

## ResourceTable

`ResourceTable` is the default `list` view of `FilaPanel` (`defaultViews.list`): the list page of a
resource, generated from `resource.table` (`@fila-ts/core`). Use it elsewhere through the view
registry (`views={{ list: ResourceTable }}`) or wrap it to change its props:

```tsx
const OrdersList = (props: FilaResourceViewProps) => <ResourceTable {...props} locale="es-ES" />;
<FilaPanel resourceViews={{ orders: { list: OrdersList } }} … />
```

| Prop | Default | |
|---|---|---|
| `resource` | — | Given by the panel. |
| `locale` | `'en-US'` | `Intl` locale of numbers, money and dates. Fixed (not the runtime's) so every viewer sees the same format; dates and times are shown in the viewer's time zone. |
| `header` | title + "Export CSV" + "New …" | Replaces the page header (`null` for none). |

**What it renders**

- Columns by type: `text` (`limit` truncates by code points, full text in `title`), `badge`
  (`colors`/`labels`; gray/primary/danger use the host's tokens, info/success/warning use Tailwind
  tints because shadcn has no such tokens), `boolean` (icon + "Yes"/"No" for screen readers),
  `date` (a `YYYY-MM-DD` value is that day, never shifted), `datetime`, `number` (`decimals`) and
  `money` (`currency`; decimal strings are formatted exactly). `alignment` defaults to the end for
  numbers and money. `relation.field` paths read the embedded relation. `placeholder` for empty
  values. The `recordTitle` column (else the first) links to the show page.
- Search box (debounced 300 ms, Enter applies at once) when `table.search` is set.
- Sort: sortable column headers cycle asc → desc → the resource's `defaultSort` (shown on its
  column, with `aria-sort`). One column at a time.
- Filters: `select` (single → `eq`, `multiple` → `in`; options from `options`, the field's enum
  values, or `relation` → searched through `options/:relation`, labels of ids from the URL with
  `?ids=`), `ternary` (`eq true/false`, or `nnull`/`null` with `nullable`), `dateRange`
  (`DateRangePicker` → `between [from, to]` of whole UTC days; `{ from }` alone is an open end) and
  `text` (debounced, `operator`, default `contains`). "Reset" clears search and filters.
- Pagination: "Showing 11–20 of 200", rows per page (`table.perPageOptions`), first/previous/next/last.
  Changing the search, a filter, the sort or the page size goes back to page 1; a page past the end
  (rows deleted) goes to the last one.
- Row actions: Edit (link) and Delete (confirmation dialog, `DELETE /:id`; a 409 says the record is
  in use). Selection checkboxes (page-wide "select all") and a bulk bar with "Delete selected"
  (`POST /bulk/delete`): the toast reports the server's `count`, which may be lower than the
  selection (records already gone or out of scope); a 409 means one is in use and **none** was
  deleted. The selection belongs to one query: any change of page, size, sort, search or filters
  discards it (docs/protocol.md §10.3).
- **Export CSV** in the header (`ExportCsvButton`): downloads every page of what the table shows
  (sort, search, filters, query builder, trash) through `exportCsv`; only when `GET /_me` says
  `export: true` for the resource, also on read-only tables, never on relation-manager tables.
  Pending while it starts; a refusal (e.g. 422 `export_too_large`) is a toast with the server's message.
- States: loading (skeleton rows, `role="status"`), error (`ErrorState` with the API's message and
  "Try again"; never shown as "no results", docs/protocol.md §9.2), empty ("No orders yet" + create)
  and no matches ("No orders found" + "Reset filters"). While a new page loads, the previous rows
  stay, dimmed, with `aria-busy`.

**State in the URL**

The table keeps its state in the URL in the protocol's own list query format
(docs/protocol.md §4), without defaults: `/admin/orders?page=2&perPage=25&sort=-total&search=ada&filters=[…]`.

- Read on mount and on navigation (e.g. the sidebar link resets the table), validated part by part
  with core's `parseListQuery` against the client whitelist: an invalid part falls back to its
  default instead of a 400, `perPage` is clamped to the page cap (`table.maxPerPage`, else
  `FilaPanel maxPerPage`, else `MAX_PER_PAGE`), and filters that no declared
  table filter produces are dropped. The URL is then rewritten to the canonical form.
- Written with `history.replaceState` (Next integrates it with its router: no server round trip,
  no remount, no history entry per keystroke), only while the list is the current page. Other
  query parameters are kept.
- Refine's `syncWithLocation` is not used for tables: its format writes values unencoded (a search
  with `&` or `#` breaks the URL) and it navigates on every change. The table's parameters are also
  kept out of Refine's `meta` (React Query key).

**Building blocks** (for custom list pages): `useResourceTable(resource)` (Refine `useTable` with
`resource.name`, the URL sync and the selection), `ColumnCell`, `readTableQuery`/`writeTableQuery`
(`TableQueryState` ↔ `URLSearchParams`), `TABLE_QUERY_PARAMS`, `filterKey`, `toFilterCondition`.

## UI / Layout / Theme

A live kitchen sink of everything below is at `/ui-kit` in `apps/example-web`.

### Host setup (styles, peers, providers)

```bash
pnpm add @fila-ts/react @base-ui/react next-themes sonner react react-dom
```

`@base-ui/react` (the primitives) is a **peer** too. Plain libraries (`lucide-react`,
`react-day-picker`, `class-variance-authority`, `cn`) are regular dependencies.

In the host's global stylesheet (Tailwind v4), add one line after the Tailwind imports. It
registers the package's sources with Tailwind (`@source`) and brings the panel's own theme
(`--fila-*` tokens with neutral light/dark defaults):

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "shadcn/tailwind.css";
@import "@fila-ts/react/styles.css"; /* ← the only line the host adds */

@custom-variant dark (&:is(.dark *));
```

`shadcn init` writes the other lines: `tw-animate-css` (open/close animations), `shadcn/tailwind.css`
(`data-*` variants, `no-scrollbar`…) and the class-based `dark` variant are still needed; the host's
`@theme inline` tokens (`--primary`…) are not read by the panel. Layers, the unlayered-CSS guard, portals, density and safe areas:
[`docs/usage.md` → Embedding in a host app](../../docs/usage.md#embedding-in-a-host-app).

Mount the providers **once** in the root layout. The package only consumes them:

```tsx
'use client';
import { FilaToaster } from '@fila-ts/react';
import { ThemeProvider } from 'next-themes';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
      <FilaToaster richColors closeButton />
    </ThemeProvider>
  );
}
```

`<html suppressHydrationWarning>` is required by next-themes. If the host already mounts shadcn's
`<Toaster>`, don't mount `FilaToaster` too: `toast()` from `sonner` renders in whichever one exists.

### Theme tokens (`--fila-*`)

Components read only **`--fila-*`** variables, through the package's own theme keys
(`bg-fila-primary`, `text-fila-muted-foreground`, `border-fila-border`, `rounded-fila-lg`,
`font-fila-heading`), never the host's `--primary`, `--muted`, `--radius`… (a host may define those
with other meanings). `styles.css` gives them shadcn's *neutral* defaults on `:where(:root)` and
`:where(.dark)` (zero specificity, so any host declaration wins). Set them on `:root`, on a wrapper
or on the panel root to brand the panel:

| Group | Variables |
|---|---|
| Surfaces | `--fila-background` `--fila-foreground` `--fila-card` `--fila-card-foreground` `--fila-popover` `--fila-popover-foreground` |
| Brand / states | `--fila-primary` `--fila-primary-foreground` `--fila-secondary` `--fila-secondary-foreground` `--fila-muted` `--fila-muted-foreground` `--fila-accent` `--fila-accent-foreground` `--fila-destructive` |
| Lines / focus | `--fila-border` `--fila-input` `--fila-ring` |
| Sidebar | `--fila-sidebar` `--fila-sidebar-foreground` `--fila-sidebar-primary` `--fila-sidebar-primary-foreground` `--fila-sidebar-accent` `--fila-sidebar-accent-foreground` `--fila-sidebar-border` `--fila-sidebar-ring` |
| Shape | `--fila-radius` (`rounded-fila-sm…4xl` are 0.6×…2.6× of it) |
| Font (optional) | `--fila-font-heading` (titles; unset: the inherited font) |

**Breaking (WP2.11).** These were shadcn's `--primary`, `--radius`… and the classes `bg-primary`,
`rounded-lg`… A host that themed the panel through its shadcn variables maps them once (a
compatibility block is in `docs/usage.md`). Code merged into `src/` runs `pnpm tokens:namespace`
(rewrites shadcn token classes and `var(--token)`), and `pnpm tokens:check` / a unit test fail on
leftovers. `pnpm registry:local` applies the same rewrite to the upstream registry.

> **Contrast.** With the default *neutral* light palette, `--fila-muted-foreground` on
> `--fila-muted` (avatar fallbacks, kbd) measures 4.34:1 and destructive tints 4.0:1, slightly under
> WCAG AA for small text; the dark palette passes. Hosts that need strict AA darken
> `--fila-muted-foreground` / `--fila-destructive`.

### Panel root, density and portals

`FilaPanel` renders a `FilaScope` root (`data-fila-scope`, `data-fila-density`) with a portal
container inside it: dialogs, sheets, menus, popovers, selects and tooltips portal there (not into
`<body>`), so they inherit tokens set on a wrapper and the density. `FilaPanel` takes
`density?: 'comfortable' | 'touch'` (default `'comfortable'`; `'touch'`: 44×44 targets, 16 px
form text, larger hit areas for toggles) and `className`. Outside a panel, wrap fila components in
`<FilaScope density=…>`; `usePortalContainer()` / `FilaPortalContainerContext` give custom portals
the same container. The `fila-touch:` variant styles custom components in touch density.
`MOBILE_BREAKPOINT` (sidebar drawer) is 1024 px (`lg`).

### Primitives (`ui/`)

shadcn 4.24 `base-nova` components on [Base UI](https://base-ui.com), same API and classes as
`shadcn add` produces (MIT, copied from the shadcn registry). Composition uses Base UI's `render`
prop (not `asChild`): `<DialogTrigger render={<Button variant="outline" />}>Edit</DialogTrigger>`.

| Module | Exports |
|---|---|
| button | `Button`, `buttonVariants`, `ButtonProps`, `ButtonVariantProps` |
| button-group | `ButtonGroup`, `ButtonGroupText`, `ButtonGroupSeparator`, `buttonGroupVariants` |
| input, textarea, label | `Input`, `Textarea`, `Label` |
| field | `Field`, `FieldLabel`, `FieldDescription`, `FieldError` (`errors` prop de-duplicates messages), `FieldGroup`, `FieldSet`, `FieldLegend`, `FieldContent`, `FieldTitle`, `FieldSeparator`, `fieldVariants` |
| input-group | `InputGroup`, `InputGroupAddon`, `InputGroupButton`, `InputGroupInput`, `InputGroupText`, `InputGroupTextarea`, `inputGroupAddonVariants`, `inputGroupButtonVariants` |
| select | `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator`, `SelectScrollUpButton`, `SelectScrollDownButton` |
| combobox | `Combobox`, `ComboboxInput` (`showTrigger`, `showClear`), `ComboboxContent`, `ComboboxList`, `ComboboxItem`, `ComboboxEmpty`, `ComboboxGroup`, `ComboboxLabel`, `ComboboxCollection`, `ComboboxSeparator`, `ComboboxTrigger`, `ComboboxValue`, `ComboboxChips`, `ComboboxChip`, `ComboboxChipsInput`, `useComboboxAnchor` |
| checkbox, switch, radio-group | `Checkbox`, `Switch`, `RadioGroup`, `RadioGroupItem` |
| calendar, date-picker | `Calendar`, `CalendarDayButton`, `DatePicker`, `DateRangePicker` (+ `DatePickerProps`, `DateRangePickerProps`) |
| date-only | `DateOnly`, `DateOnlyRange`, `isDateOnly`, `fromDateOnly`, `toDateOnly`, `dateOnlyToUtc`, `createDateOnlyFormatter`, `DEFAULT_DATE_LOCALE` (server-safe) |
| dialog, alert-dialog, sheet | `Dialog*`, `AlertDialog*` (incl. `AlertDialogAction`/`Cancel`/`Media`), `Sheet*` |
| dropdown-menu, popover, tooltip | `DropdownMenu*` (items, checkbox/radio items, sub-menus, shortcut), `Popover*`, `Tooltip`, `TooltipTrigger`, `TooltipContent`, `TooltipProvider` |
| table, pagination | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`; `Pagination*` |
| display | `Badge`, `badgeVariants`, `Avatar*`, `Breadcrumb*`, `Card*`, `Collapsible*`, `Empty*`, `emptyMediaVariants`, `Kbd`, `KbdGroup`, `ScrollArea`, `ScrollBar`, `Separator`, `Skeleton`, `Spinner` |
| sidebar | `SidebarProvider`, `Sidebar`, `SidebarInset` (takes `render`), `SidebarTrigger`, `SidebarRail`, `SidebarHeader`/`Content`/`Footer`, `SidebarGroup*`, `SidebarMenu*`, `SidebarInput`, `SidebarSeparator`, `sidebarMenuButtonVariants`, `useSidebar`, `SidebarContextProps` |
| toaster | `FilaToaster`, `FilaToasterProps` |

#### Dates: `YYYY-MM-DD`, whole UTC days

`DatePicker` / `DateRangePicker` work with **date-only strings** (`DateOnly`, `YYYY-MM-DD`), the same
model as core's `protocolDate()` and the `date` field / `dateRange` filter: a calendar day with no
time and no timezone. The day the user clicks is the string reported, saved and shown, east or west
of UTC; never send a `Date` from the calendar (`toISOString()` shifts local midnight to the previous
day east of UTC).

```tsx
const [due, setDue] = useState<DateOnly | null>('2026-12-04');
<DatePicker id="due" value={due} onValueChange={setDue} minDate="2026-01-01" />;

const [range, setRange] = useState<DateOnlyRange | null>(null); // { from, to? }
<DateRangePicker value={range} onValueChange={setRange} />;
```

- **Value**: controlled (`value`, `null` = empty) or uncontrolled (`defaultValue`).
  `onValueChange(DateOnly | null)` / `onValueChange(DateOnlyRange | null)`; a range is `{ from }` after
  the first click and `{ from, to }` after the second. A string that is not a real day within
  `MIN_DATE`–`MAX_DATE` shows as empty; a valid day outside `minDate`/`maxDate` is still shown (old
  records stay editable). A range with an invalid or earlier `to` shows as empty.
- **Bounds**: `minDate` / `maxDate` (`YYYY-MM-DD`) default to, and are clamped to, core's
  `MIN_DATE` / `MAX_DATE`; days outside are disabled. Explicit bounds also limit month navigation.
- **Label**: formatted from the string with `Intl.DateTimeFormat(locale, { dateStyle: 'medium',
  timeZone: 'UTC' })`, memoized. `locale` (date-fns) defaults to `en-US`, never the runtime's, so the
  server and the browser render the same text (no hydration mismatch). Override with `formatDate`.
- **Forms**: `ref` goes to the trigger (react-hook-form's `field.ref`), as do `id`/`aria-*`; `onBlur`
  (`field.onBlur`) fires when focus leaves the trigger *and* its popup, not when the calendar opens;
  the popup is named by `calendarLabel`; `DatePicker`'s `name` adds a hidden input with the value. `calendarProps` reach
  the `Calendar` (its `disabled` is merged with the bounds).
- **Helpers** (server-safe): `isDateOnly(v)` (what `protocolDate()` accepts), `fromDateOnly(s)` →
  local-midnight `Date` for calendar widgets, `toDateOnly(date)` → `YYYY-MM-DD` from local
  components, `dateOnlyToUtc(s)` → the UTC-midnight instant, `createDateOnlyFormatter(locale?,
  options?)`.

Differences from a plain `shadcn add` (each one is marked in the source with a `// fila-ts:` comment):
`cva` variants and the sidebar context/hook live in their own modules (Fast Refresh); calendar slot
components are hoisted (no remount per render) and the day button reads the locale from
react-day-picker's context; the desktop `Sidebar` is an `<aside>`; `SidebarInset` accepts `render`;
`SidebarProvider` with only `onOpenChange` stays uncontrolled; the sidebar cookie is
`fila_sidebar_state`; `Ctrl/⌘+B` is ignored inside inputs, textareas, selects and contenteditable;
`SidebarMenuSkeleton`'s width comes from `useId` (hydration-safe); combobox trigger/clear buttons have
accessible names (`ComboboxChip` `removeLabel`). i18n props for the built-in English strings: `Sidebar` `mobileTitle` /
`mobileDescription`, `SidebarTrigger` / `SidebarRail` `label`, `ComboboxInput` `triggerLabel` /
`clearLabel`. The toaster is `FilaToaster` (not `Toaster`).

#### Updating the primitives

`registry-baseline/` (not exported, not published) holds the registry items `src/ui` was copied from:
`base-nova` as served by `https://ui.shadcn.com/r/styles/base-nova/<item>.json` when shadcn 4.24.1
was current (`manifest.json` has the date and the item → module map).

```bash
pnpm --filter @fila-ts/react registry:diff    # upstream changes: baseline → fresh download (exit 1 if any)
pnpm --filter @fila-ts/react registry:local   # our edits: baseline → src/ui  (or: … registry:local sidebar)
pnpm --filter @fila-ts/react registry:update  # after porting: the fresh download becomes the baseline
```

1. `registry:diff` shows what upstream changed since the baseline (sources and dependencies).
2. Port those hunks to `src/ui` by hand; `registry:local <item>` shows our own edits on that item,
   with the baseline rewritten as `shadcn add` would write it (relative imports, lucide icons,
   `cn-font-heading` → `font-heading`, `cn-rtl-flip` → `rtl:rotate-180`) and both sides formatted by
   Biome, so what remains is ours: moved `cva`/context code, `// fila-ts:` changes, Biome fixes
   (`import type`, `===`, keys) and `biome-ignore`s.
3. Keep every functional edit marked `// fila-ts: <why>`. Unmarked Biome fixes are fine.
4. `registry:update`, then `pnpm turbo build typecheck lint test`. `src/ui/registry-baseline.test.ts`
   fails if a primitive has no baseline item or a new `cn-*` marker reaches the code (only
   `cn-menu-*`, `cn-calendar-*` and `cn-toast`, which the host doesn't style, are allowed).

### Layout (`layout/`)

Presentational and **driven by props**: no Refine, no router. The panel (or any host) passes the
navigation, the current path, breadcrumbs, the user and a link component.

```tsx
'use client';
import { AdminShell, PageHeader, Button, type NavGroup } from '@fila-ts/react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const navigation: NavGroup[] = [
  { items: [{ label: 'Dashboard', href: '/admin', icon: <HomeIcon /> }] },
  {
    label: 'Shop', // labeled groups are collapsible (collapsible: false to opt out, defaultOpen)
    items: [
      { label: 'Orders', href: '/admin/orders', icon: <ShoppingCartIcon />,
        badge: { content: 12, variant: 'destructive', label: '12 pending orders' } },
      { label: 'Catalog', href: '/admin/catalog', items: [{ label: 'Products', href: '/admin/products' }] },
    ],
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <AdminShell
      brand={{ name: 'Acme', description: 'Admin', href: '/admin', logo: <AcmeLogo /> }}
      navigation={navigation}
      currentPath={usePathname()}
      linkComponent={Link}
      breadcrumbs={[{ label: 'Orders', href: '/admin/orders' }, { label: 'Edit' }]}
      headerActions={<GlobalSearch />}
      user={{ name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl }}
      userMenuItems={[{ label: 'Profile', href: '/admin/profile', icon: <UserIcon /> }]}
      onSignOut={logout}
    >
      <PageHeader title="Orders" description="…" actions={<Button>New order</Button>} />
      {children}
    </AdminShell>
  );
}
```

| Export | What it is |
|---|---|
| `AdminShell` / `AdminShellProps` | Sidebar (collapsible to icons, a sheet on mobile, `Ctrl/⌘+B`) + sticky header + `<main>`; skip link. Props: `brand`, `navigation`, `currentPath`, `breadcrumbs`, `headerActions`, `user`, `userMenuItems`, `onSignOut`, `themeToggle` (`false` or `ThemeToggleProps`), `sidebarFooter`, `sidebarCollapsible` (`icon`/`offcanvas`), `defaultSidebarOpen` / `sidebarOpen` + `onSidebarOpenChange`, `linkComponent`, `labels` (i18n), `contentClassName` |
| `AdminSidebar`, `AdminNav`, `AdminHeader`, `AdminBreadcrumbs`, `UserMenu` | The pieces, to compose a custom shell (must be inside `SidebarProvider`; they read the link component and labels from `AdminShell`'s context, defaulting to `<a>` and English) |
| `PageHeader` | Title (`h1` by default, `headingLevel`), description, `actions`, `children`. Server-safe |
| `EmptyState`, `ErrorState`, `LoadingState` | Empty (icon, title, description, `action`); error (`role="alert"`, `onRetry`, `retryLabel`, `action`); loading (`role="status"`, `spinner` or `skeleton` rows). Server-safe |
| Types | `NavGroup`, `NavItem`, `NavBadge`, `NavBadgeVariant`, `ShellBrand`, `BreadcrumbEntry`, `ShellUser`, `UserMenuItem`, `ShellLinkComponent`, `ShellLinkProps`, `AdminShellLabels`, `defaultShellLabels` |
| `resolveActiveHref(groups, path)`, `pathMatches(href, path)` | Active-item logic: the longest `href` that is the path or an ancestor wins (`/admin` is not active on `/admin/orders`); query/hash ignored. `NavItem.isActive` overrides it |

The sidebar state is written to the `fila_sidebar_state` cookie; `FilaSidebarState` reads it on the
server for the panel (see [Panel layout](#panel-layout)), and a custom host can do the same with
`readSidebarState(await cookies())` → `defaultSidebarOpen`.

### Theme (`theme/`)

| Export | What it is |
|---|---|
| `ThemeToggle` / `ThemeToggleProps` | `mode="toggle"` (light ↔ dark button, default) or `mode="menu"` (Light / Dark / System radio menu); `labels` for i18n. Uses next-themes' `useTheme()` |
| `useHydrated()` | `false` on the server and during hydration, `true` after. The toggle renders the stored theme only after hydration, so there is no hydration mismatch |

### Development (UI)

- `pnpm --filter @fila-ts/react test` — vitest. Node tests run in Vite's SSR environment; DOM tests opt
  in with a `// @vitest-environment jsdom` docblock (Testing Library + user-event + axe-core).
- `pnpm --filter @fila-ts/react build` — tsdown, `unbundle` (keeps `"use client"` per module).
- Each module exports only components; `cva` variants, contexts and hooks go in separate files so
  Fast Refresh keeps working.
