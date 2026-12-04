# @fila-ts/react

React/Next.js admin panel for fila-ts: renders the resources defined with `@fila-ts/core` on top of
[Refine](https://refine.dev) (headless) and shadcn/ui tokens. Inspired by
[Filament](https://filamentphp.com) (MIT); not affiliated with it.

Everything with global React context is a **peer dependency** (`react`, `next`, `@refinedev/*`,
`@tanstack/react-query`, `@tanstack/react-table`, `react-hook-form`, `next-themes`, `sonner`, `zod`,
`@fila-ts/core`): one instance per app.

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
| `layout` | `MinimalLayout` | Component wrapping every page (`{ children }`). The full shell comes from WP1.4. |
| `views` | `defaultViews` | Views for every resource (`list`, `create`, `show`, `edit`) and `home`, `notFound`. |
| `resourceViews` | `{}` | Views for one resource by name; they win over `views`. |
| `authProvider`, `accessControlProvider` | — | Passed to Refine. A 401/403 reaches `authProvider.onError`. |
| `notificationProvider` | `sonnerNotificationProvider` | |
| `queryClient` | one `createFilaQueryClient()` per panel | Share a client with the host; create it once (`useState`). |
| `options` | `syncWithLocation`, `warnWhenUnsavedChanges`, pessimistic mutations, no telemetry | Refine options merged over the defaults. |
| `fallback` | `null` | Suspense fallback while Refine's router reads the URL. |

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

A view is chosen as `resourceViews[name][page] ?? views[page] ?? defaultViews[page]`. The defaults
are placeholders that read real data (list with pagination, show, edit as JSON) with loading, error
and not-found states; WP1.5 registers `ResourceTable` as `list` and WP1.6 `ResourceForm` as
`create`/`edit` in `panel/default-views.ts`.

```tsx
<FilaPanel
  resources={resources}
  apiUrl={API}
  views={{ list: ResourceTable }}
  resourceViews={{ orders: { show: OrderShow } }}
/>
// A view: (props: FilaRecordViewProps) => …  — use props.resource / props.id, not useResourceParams()
```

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
| `getList` | `GET {api}/{resource}?page&perPage&sort&search&filters` (`serializeListQuery`). The `$search` pseudo-filter becomes `search=`. `page`/`perPage` are clamped to `MAX_PAGE`/`MAX_PER_PAGE`, `search` to `MAX_STRING_LENGTH` and `MAX_SEARCH_TERMS`, duplicate sorters dropped. |
| | `pagination.mode` `off`/`client`: `page=1&perPage=MAX_PER_PAGE`, and the call **fails** (`too_many_records`) if `total` is larger (no silent truncation, N7). |
| `getMany` | `getList` with `filters=[{"field":"id","operator":"in",…}]`, chunked by `MAX_IN_VALUES` ids and 4 KB of encoded URL, in parallel; reordered as requested, missing ids omitted. |
| `getOne`, `create`, `update`, `deleteOne` | `GET`/`POST`/`PATCH`/`DELETE` `{api}/{resource}[/{id}]` (ids URL-encoded). |
| `deleteMany` | `POST {api}/{resource}/bulk/delete { ids }` (one request, all or nothing). |
| `custom` | Any method on a URL **relative to `apiUrl`** (or absolute inside it; anything else is refused, as the headers may carry credentials). `query` values are stringified, arrays joined with `,`; `sorters`/`filters` use the protocol format. |

Options: `apiUrl`, `resources` (bounds search per resource, enables `validateQueries`), `fetch`,
`headers` (object or `() => HeadersInit | Promise<HeadersInit>`, e.g. a fresh token; `meta.headers` is
ignored on purpose, because Refine fills `meta` from the page's query string and a crafted link could
otherwise set `Authorization`), `credentials` (`'include'` for cookie auth on another origin), and
`validateQueries` (dev aid: `console.warn` what the server would reject, using the client whitelist).
React Query's abort signal is passed to `fetch`.

Relation options (`GET {api}/{resource}/options/{relation}`, §10.4): `relationOptionsParams({ resource,
relation, search | ids })` builds the `custom` params (for `useCustom`), and
`fetchRelationOptions(dataProvider, request)` fetches them, chunking `ids` by `MAX_OPTIONS` and keeping
their order.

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
