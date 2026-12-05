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

## UI / Layout / Theme

A live kitchen sink of everything below is at `/ui-kit` in `apps/example-web`.

### Host setup (styles, peers, providers)

```bash
pnpm add @fila-ts/react @base-ui/react next-themes sonner react react-dom
```

`@base-ui/react` (the primitives) is a **peer** too. Plain libraries (`lucide-react`,
`react-day-picker`, `class-variance-authority`, `cn`) are regular dependencies.

In the host's global stylesheet (Tailwind v4, created by `shadcn init`), add one line after the
Tailwind imports so Tailwind scans the package's classes:

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "shadcn/tailwind.css";
@import "@fila-ts/react/styles.css"; /* ← the only line the host adds */
```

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

### Theme tokens (what the host must define)

The package **defines no colors, radii or fonts**. It only uses shadcn's semantic utilities
(`bg-primary`, `text-muted-foreground`, `rounded-lg`, `bg-sidebar`…), which resolve to the host's CSS
variables through shadcn's `@theme inline` block. So the host's theme applies as is, and changing
`--primary` or `--radius` restyles every component. `shadcn init` (any base color) generates all of
these in `:root` and `.dark`:

| Group | Variables |
|---|---|
| Surfaces | `--background` `--foreground` `--card` `--card-foreground` `--popover` `--popover-foreground` |
| Brand / states | `--primary` `--primary-foreground` `--secondary` `--secondary-foreground` `--muted` `--muted-foreground` `--accent` `--accent-foreground` `--destructive` |
| Lines / focus | `--border` `--input` `--ring` |
| Sidebar | `--sidebar` `--sidebar-foreground` `--sidebar-primary` `--sidebar-primary-foreground` `--sidebar-accent` `--sidebar-accent-foreground` `--sidebar-border` `--sidebar-ring` |
| Shape | `--radius` (the `--radius-sm…4xl` scale is derived from it in `@theme inline`) |
| Fonts (optional) | `--font-sans`, `--font-heading` (`@theme inline`) |

Also needed from `shadcn/tailwind.css` (imported by `shadcn init`): the `data-open`, `data-closed`,
`data-checked`… custom variants and `@custom-variant dark (&:is(.dark *))`. Charts tokens are not
used yet.

> **Contrast.** With shadcn's default *neutral* light palette, `--muted-foreground` on `--muted`
> (avatar fallbacks, kbd) measures 4.34:1 and destructive tints (`destructive` badge/button) 4.0:1,
> slightly under WCAG AA for small text; the dark palette passes. Hosts that need strict AA should
> darken `--muted-foreground` / `--destructive` in `:root`.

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

The sidebar state is written to the `fila_sidebar_state` cookie; a server layout can read it and pass
`defaultSidebarOpen` to avoid a flash.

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
