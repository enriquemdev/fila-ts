# Review WP1.3b · Panel + shell

- **Scope**: `origin/main...origin/wp/1.3b-panel-shell` (`6d7c67c..841fb12`, 5 commits, 27 files): `packages/react/src/{panel,layout,routing}/**`, `packages/react/src/index.ts`, `packages/react/README.md`, `apps/example-web/src/app/panel/**`, `apps/example-web/e2e/{panel,panel-shell}.spec.ts`, and `Desviación WP1.3b` in `docs/WORKPLAN.md`.
- **Reviewer**: Fresh adversarial review (Gemini 4 Neon), 2026-12-04.
- **Verdict**: **merge after B fixes** (2 blockers, both small and surgical). Important items I1–I5 can be addressed in this WP or in WP1.5/WP1.6/WP2.1 as noted.

## 1. What was checked beyond the orchestrator's suite

The orchestrator already verified `pnpm turbo build typecheck lint test --force` (25/25, 164 react tests) and `pnpm e2e` (32 API + 21 Playwright). In addition, I ran:

| Check | Result |
|---|---|
| `tsdown` build of `@fila-ts/core` and `@fila-ts/react` + inspection of `packages/react/dist/**` | `'use client'` preserved on every client module (`fila-panel.js`, `panel-layout.js`, `page-header.js`, `page-scope.js`, `sidebar-state-provider.js`, `sidebar-state-context.js`, `shell-config.js`, `fila-view.js`); `sidebar-state.js`, `fila-page.js`, `icon-registry.js`, `resource-navigation.js`, `breadcrumbs.js`, `identity.js`, `page-header-store.js` are directive-free (server-safe); zero `any` in emitted `.d.ts`. |
| Peer dependency & import audit across `packages/react/src/**` | All global-context packages (`react`, `next`, `@base-ui/react`, `@refinedev/*`, `@tanstack/*`, `react-hook-form`, `next-themes`, `sonner`, `zod`, `@fila-ts/core`) remain peers; zero direct `next/*` imports. |
| Bundle measurement of `icon-registry.tsx` (36 `lucide-react@1.86.0` ESM icon modules) | 19.21 KB raw / 3.72 KB gzipped. |
| Temporary Vitest + jsdom + `axe-core` adversarial probes against React 19.3.1 (deleted before commit) | Confirmed B1, B2, I1, I2 (including React 19 `<Activity mode="hidden">` hiding portaled DOM nodes), I3 (`localeCompare` + `NaN` sort); verified OK: `<StrictMode>` + `<Activity>`, late-resolving `<Suspense>` inside hidden `<Activity>`, `FilaPanel` without `<ThemeProvider>`, and 0 `axe-core` violations on `PanelLayout` with `authProvider`. |

## 2. Findings

### B — Blockers

**B1. Custom routes under `basePath` outside `<FilaPage>` permanently display a `"Not found"` breadcrumb (and flash `"Not found"` in SSR even when calling `useFilaPageHeader`).**
- **Where**: `packages/react/src/panel/panel-layout.tsx:17-34`, `packages/react/src/panel/panel-layout.tsx:78-88`
- **Concrete failure scenario** (verified by probe):
  `README.md:310` and `page-header.ts:33` explicitly support custom routes sharing the panel layout outside `<FilaPage>` (for example `app/panel/settings/page.tsx` or `app/panel/customers/analytics/page.tsx`). When `page` is `null` (SSR, initial hydration render, and permanently on any custom route that does not call `useFilaPageHeader`), `PanelLayout` falls back to `routeFromPathname(pathname, panel.basePath, panel.resourcesByName)`, which returns `resolveFilaRoute(slug, resourcesByName)`:
  - On `/panel/settings` without `useFilaPageHeader`, `resolveFilaRoute(['settings'], ...)` returns `{ page: 'not-found', reason: 'unknown-resource' }`, so the top bar **permanently** renders a `Not found` breadcrumb on a valid page.
  - On `/panel/customers/analytics` without `useFilaPageHeader`, `'analytics'` fails `id.parse`, rendering `Customers / Not found`.
  - Even if `/panel/settings` calls `useFilaPageHeader({ breadcrumbs: [{ label: 'Settings' }] })`, SSR HTML and the first hydration render still emit `Not found`, flashing to `Settings` once `useLayoutEffect` runs.
- **Why tests missed it**: `routeFromPathname` has 0% unit test coverage (`panel-layout.test.tsx` only renders `<FilaView>`, whose `useLayoutEffect` populates `page` synchronously before assertions run; see I5).
- **Suggested fix**: In `routeFromPathname` (`panel-layout.tsx:30`), return `undefined` when the resolved route is `not-found`:
  ```ts
  const route = resolveFilaRoute(slug, resourcesByName);
  return route.page === 'not-found' ? undefined : route;
  ```
  Real catch-all 404 pages rendered by `<FilaView>` still mount `<FilaPageScope route={route}>` in `useLayoutEffect` (before paint on the client) and display `Not found` / `Customers / Not found`, while custom sibling routes never show or flash a bogus `Not found` breadcrumb. Add unit tests for SSR (`renderToString`) and custom routes under `basePath`.

**B2. The home item (`Dashboard`) is highlighted with `aria-current="page"` on 404 pages, hidden resource pages, and custom routes.**
- **Where**: `packages/react/src/panel/panel-layout.tsx:67-72` (via `packages/react/src/layout/navigation.ts:9-15, 28-43`)
- **Concrete failure scenario** (verified by probe):
  `PanelLayout` adds the home item with `href: panel.urls.home()` (e.g. `/panel`) and no `isActive` override. `resolveActiveHref` picks the longest `href` that is a path prefix of `currentPath`. When the user visits:
  - a 404 route (`/panel/nope`),
  - a hidden resource whose pages still work (`/panel/secrets`, `navigation: { hidden: true }`), or
  - a custom route not listed in the sidebar (`/panel/settings`),
  no resource item matches, so `pathMatches('/panel', '/panel/nope')` wins. The sidebar marks `Dashboard` as active and sets `aria-current="page"` on it while `<main>` displays `Page not found` (or `Secrets`), breaking both visual active state and WAI-ARIA semantics.
- **Suggested fix**: Mark the home item as exact-match active in `PanelLayout` (using `NavItem.isActive`, which `isNavItemActive` checks before `activeHref`):
  ```ts
  const homeHref = panel.urls.home();
  // in navigationFromResources options.home / or add `exact?: boolean` to `NavItem`:
  ```
  Adding `isActive?: boolean` to `NavigationFromResourcesOptions['home']` (or `exact?: boolean` on `NavItem` in `layout/navigation.ts`) and computing exact equality on stripped pathnames (`stripPath(pathname) === stripPath(homeHref)`) keeps `Dashboard` active only on `/panel` (and `/panel/`), never on `/panel/nope` or `/panel/secrets`.

---

### I — Important

**I1. Multiple `useFilaPageHeader` calls on a custom page outside `<FilaPage>` overwrite each other instead of merging, and `FilaPageScope` is not exported.**
- **Where**: `packages/react/src/panel/page-header.ts:39-49`, `packages/react/src/index.ts:73-77`
- **Concrete failure scenario** (verified by probe):
  `page-header.ts:32-33` and `README.md:300,310` state that several components of one page can call `useFilaPageHeader` and their fields merge, and that outside `<FilaPage>` the component counts as its own page. When `scope === null`, each hook call generates its own `key = useId()` and calls `store.mountPage(key, undefined)`. If `<ReportsPage>` calls `useFilaPageHeader({ breadcrumbs: [{ label: 'Reports' }] })` and child `<ReportsToolbar>` calls `useFilaPageHeader({ actions: <ExportButton /> })`, child layout effects run before parent layout effects, so `ReportsPage` registers last in `pages` and `compute()` only merges publications for the last page — **silently dropping `actions`**. Even two `useFilaPageHeader` calls in the same component overwrite each other. Hosts cannot opt into a shared scope because `FilaPageScope` is not exported from `packages/react/src/index.ts`.
- **Suggested fix** (this WP or WP1.5):
  1. Export `FilaPageScope` (with `route?: FilaRoute` optional) so custom routes can explicitly wrap their subtree; and/or
  2. When `scope === null`, attach unscoped publishers to a shared fallback page id (e.g. `'$unscoped'`) managed with a mount ref-count (or `mountPage` only while at least one unscoped publisher is active), so multiple hooks on a custom route merge cleanly while still withdrawing under `<Activity>`.

**I2. Rendering `actions` outside the page's React subtree breaks `useFilaRoute()`, WP1.6 `FormProvider`, and error/Suspense isolation — and the portal objection does not hold in React 19.**
- **Where**: `packages/react/src/panel/page-header-store.ts:24-28`, `packages/react/src/panel/panel-layout.tsx:92-99`, `docs/WORKPLAN.md:219`
- **Concrete failure scenarios** (verified by probes):
  1. **Context loss**: Any component passed via `useFilaPageHeader({ actions: <MyAction /> })` that calls `useFilaRoute()` throws `Error: useFilaRoute() must be used inside a <FilaPage>` because `PanelLayout` renders outside `<FilaRouteContext.Provider>` (`fila-view.tsx:52`). In WP1.6 (`ResourceForm`), a top-bar Submit/Delete/Status action cannot read `react-hook-form`'s `FormProvider` (`useFormContext()` / `useFormState()`).
  2. **Error/Suspense blast radius**: An error or suspension thrown inside a page's `actions` bubbles to `PanelLayout` instead of the page's boundary, taking down the entire shell (sidebar + header).
  3. **Unmemoized `actions` footgun**: Because `sameHeader` checks `Object.is(a.actions, b.actions)` (and `sameBreadcrumbs` checks `Object.is(entry.label, b[i]?.label)` for `ReactNode` labels), passing inline JSX (which even WP1.3b's own `panel-layout.test.tsx:103` does) triggers a synchronous `useLayoutEffect` store update on every render of the view — re-rendering `PanelLayout` / `AdminShell` on every keystroke in a WP1.6 form. Calling both `useFilaPageHeader({ actions: <...> })` and `useFilaPageHeaderState()` in the same component would infinite-loop.
  4. **Portal + Activity works in React 19**: `docs/WORKPLAN.md:219` rules out a portal on the assumption that *"no está claro que Activity oculte los nodos portados."* Verified in React 19.3.1: `<Activity mode="hidden">` sets `display: none` on portaled DOM nodes and restores them on `'visible'` (while tearing down their effects while hidden).
- **Suggested fix** (decide before WP1.5/WP1.6/WP2.2 lock in the `actions` API): Keep `recordTitle` and `breadcrumbs` in the store (plain data, SSR-safe), and consider delivering `actions` through a header slot element (`ref` provided by `PanelLayout` via context) + `createPortal` (e.g. a `<FilaPageHeaderActions>` component), pinned by a React 19 `<Activity>` + portal test. If keeping the store-based `actions` prop, at minimum document explicitly that `useFilaRoute()` and `useFormContext()` throw inside `actions`, and fix `panel-layout.test.tsx:103` to follow the memoization guidance.

**I3. `navigationFromResources` uses locale-sensitive `localeCompare` (SSR hydration mismatch risk) and breaks ordering on `NaN` `sort`.**
- **Where**: `packages/react/src/layout/resource-navigation.tsx:34-44`
- **Concrete failure scenarios** (verified by probes):
  1. `a.label.localeCompare(b.label)` (line 43) omits a `locales` argument and uses the runtime's default locale. When Node (e.g. `en-US` / `C`) and a user's browser (e.g. `sv-SE`, `es-ES`, `tr-TR`) disagree on diacritic collation (`'Öl'` vs `'Zebra'` sorts `['Öl', 'Zebra']` in `en` and `['Zebra', 'Öl']` in `sv`), equal-`sort` or unsorted resources render in different orders on server and client, causing a React hydration mismatch in the sidebar.
  2. If a resource has `navigation: { sort: Number.NaN }`, `a.sort !== b.sort` is `true` and `a.sort - b.sort` returns `NaN` (treated as `0`), violating strict weak ordering: `[zeta(2), broken(NaN), alpha(1)]` outputs `['Zeta', 'Broken', 'Alpha']` (`sort: 2` before `sort: 1`).
- **Suggested fix** (this WP or WP1.5): Normalize non-finite `sort` (`typeof sort === 'number' && Number.isFinite(sort) ? sort : undefined`), and pass a deterministic locale (e.g. `localeCompare(b.label, options.locale ?? 'en', { sensitivity: 'base' })`, with `resource.name` as final tiebreaker).

**I4. `PanelLayout` ignores Refine's `accessControlProvider` (`useCan`) when building sidebar navigation.**
- **Where**: `packages/react/src/panel/panel-layout.tsx:59-75`, `packages/react/src/panel/fila-panel.tsx:84, 226`, `packages/react/README.md:60, 215-230`
- **Concrete failure scenario**: `FilaPanel` already accepts `accessControlProvider` and forwards it to `<Refine>`, yet `PanelLayout` renders every non-`hidden` resource in the sidebar regardless of `accessControlProvider.can({ resource, action: 'list' })`. Because `shell.navigation(groups)` is a synchronous pure callback, a host cannot call `useCan` inside it either.
- **Suggested fix**: Policies are scoped to WP2.1 (`docs/WORKPLAN.md:392`), so deferring runtime `useCan` filtering to WP2.1 is reasonable, **provided** `README.md:60` / `215-230` explicitly notes that `accessControlProvider` does not filter sidebar items yet. When WP2.1 adds `useCan` filtering, it must also prune groups whose items all become unauthorized so empty group headings never render.

**I5. Test gaps leave key WP1.3b contracts unproven.**
- **Where**: `packages/react/src/panel/panel-layout.test.tsx`, `packages/react/src/panel/page-header.test.tsx`, `packages/react/src/layout/resource-navigation.test.tsx`, `apps/example-web/e2e/panel-shell.spec.ts`
- **Concrete gaps**:
  1. **`routeFromPathname` (`panel-layout.tsx:17-34`) has 0% unit coverage**: every test in `panel-layout.test.tsx` renders `<FilaView>` in jsdom, so `FilaPageScope`'s `useLayoutEffect` populates `page` before assertions run. Neither SSR (`renderToString`), `basePath="/"`, malformed `%` escapes, nor custom routes outside `<FilaPage>` are tested (directly hiding B1).
  2. **Playwright edit-page SSR breadcrumb assertion is missing**: `e2e/panel-shell.spec.ts:153-155` comments *"breadcrumbs from the first render (id), then the record title"* but only asserts the final `'Ada Lovelace'` state — it never inspects the SSR HTML (unlike the sidebar test) or delays the API response to verify the initial `id` breadcrumb.
  3. **No Playwright coverage of `useFilaPageHeader({ actions })` or custom `breadcrumbs` under real Next.js Activity**: `/panel` only mounts placeholder views that publish `recordTitle`.
  4. **No dedicated unit tests for `defaultIdentityToUser` (`panel/identity.ts`)**: the fallback chain (`name → fullName → email → id`), `avatar` vs `avatarUrl`, whitespace-only names, and non-object inputs returning `undefined` are untested.
  5. **Missing edge-case unit tests**: `<StrictMode>` double effects and late-resolving `<Suspense>` inside hidden `<Activity>` in `page-header.test.tsx`; all-hidden groups listed in `groups` and empty `group: ''` in `resource-navigation.test.tsx`; `shell` options (`homeLabel: false`, `navigationGroups`, `navigation` customizer, `breadcrumbLabels`) and `axe-core` audit in `panel-layout.test.tsx`; hostile `fila_sidebar_state` cookie value on a live Next request in `e2e/panel-shell.spec.ts`.
- **Suggested fix**: Add the `routeFromPathname` / custom-route / `aria-current` tests alongside B1 and B2, add `identity.ts` + StrictMode/Suspense Activity unit tests, and assert the SSR HTML breadcrumb in `e2e/panel-shell.spec.ts:153-155`.

---

### N — Nits

**N1. `FilaSidebarState`'s default `fallback={null}` shadows `<FilaPanel fallback={...}>` during PPR.**
- **Where**: `packages/react/src/panel/sidebar-state.tsx:52-58`, `packages/react/src/panel/fila-panel.tsx:218`, `packages/react/README.md:207-210`
- **Scenario**: A host that configures `<FilaPanel fallback={<PanelSkeleton />}>` and wraps it in `<FilaSidebarState cookies={cookies}>` (as documented) will render `null` in the prerendered shell instead of `<PanelSkeleton />`, because `FilaSidebarState`'s outer `<Suspense fallback={null}>` suspends before `<FilaPanel>` mounts.
- **Suggested fix**: Document in `README.md` that when using `FilaSidebarState`, the loading skeleton should be passed to `<FilaSidebarState fallback={...}>`.

**N2. `FILA_SIDEBAR_COOKIE` duplicates `SIDEBAR_COOKIE_NAME`.**
- **Where**: `packages/react/src/panel/sidebar-state.tsx:13`, `packages/react/src/ui/sidebar-context.ts:6`
- **Scenario**: Currently guarded by `panel-layout.test.tsx:259-263`, so drift will fail CI, but moving the plain string/number constants (`SIDEBAR_COOKIE_NAME`, `SIDEBAR_COOKIE_MAX_AGE`, etc.) into a directive-free `ui/sidebar-constants.ts` imported by both modules removes the duplication structurally.

**N3. `defaultNavigationIcons` (~19.2 KB raw / ~3.7 KB gzip) cannot be tree-shaken by `MinimalLayout` or custom-icon hosts; minor alias drift in JSDoc.**
- **Where**: `packages/react/src/panel/fila-panel.tsx:17, 190`, `packages/react/src/layout/icon-registry.tsx:3, 5-42, 57-94`
- **Scenario**: `FilaPanel` unconditionally imports `defaultNavigationIcons` and merges it into `shellConfig.icons`, so a host using `layout={MinimalLayout}` or a custom layout still ships all 36 lucide icons (~3.7 KB gzip — modest, not a blocker). Moving the default merge into `PanelLayout` makes them tree-shakeable when `PanelLayout` is unused. Also: `BarChart3Icon` is a deprecated alias for `ChartColumnIcon` in `lucide-react@1.86.0`, and several keys (`dashboard`, `book`, `building`, `key`, `message`, `bar-chart`) are short aliases rather than literal lucide kebab names as `icon-registry.tsx:3,57` describes.

**N4. `recordTitleOf` accepts whitespace-only strings and `NaN`, unlike `defaultIdentityToUser`.**
- **Where**: `packages/react/src/panel/breadcrumbs.ts:67-77` vs `packages/react/src/panel/identity.ts:3-6`
- **Scenario**: `identity.ts:5` checks `value.trim() !== ''`, while `breadcrumbs.ts:76` checks `value !== ''` and `:75` turns `Number.NaN` into `'NaN'`. A record with `name: '   '` produces an invisible clickable breadcrumb link on `edit`.
- **Suggested fix**: Check `Number.isFinite(value)` for numbers and `value.trim() !== ''` (returning `value.trim()`) for strings.

**N5. `PanelLayout` reads `useParsed().pathname`, subscribing the entire shell to `useSearchParams()`.**
- **Where**: `packages/react/src/panel/panel-layout.tsx:52`
- **Scenario**: `@refinedev/nextjs-router/app`'s `parse()` calls both `usePathname()` and `useSearchParams()` and runs `qs.parse()` on every query change. Under WP1.5 `ResourceTable` (`syncWithLocation: true`), every search, filter, sort, or page change re-renders the entire `PanelLayout` / `AdminShell` even though `PanelLayout` only reads `pathname`. (Same trade-off as `MinimalLayout` to avoid importing `next/navigation` directly; acceptable for now, worth tracking if shell re-renders become noticeable.)

**N6. No sign-out control when `authProvider` omits optional `getIdentity` (or `getIdentity` fails).**
- **Where**: `packages/react/src/panel/panel-layout.tsx:54, 90-91, 108-110`, `packages/react/src/layout/admin-header.tsx:59`
- **Scenario**: In Refine 5 `AuthProvider`, `getIdentity` is optional. A host configuring `authProvider` without `getIdentity` (or when `getIdentity()` rejects/returns `null`) gets `user = undefined`, so `<UserMenu>` never renders and the user has no sign-out button.
- **Suggested fix**: Document that `getIdentity` is required for the user menu, or render a minimal sign-out button when `authProvider` is present without `getIdentity`.

**N7. `navigationFromResources` group-order documentation and edge keys.**
- **Where**: `packages/react/src/layout/resource-navigation.tsx:59-85, 105-106`, `packages/react/README.md:222`
- **Scenario**: Because `entries` is sorted globally before grouping, unlisted groups appear ordered by their lowest-`sort` (then alphabetically earliest) item rather than by input `resources` order — subtly different from "order of appearance" in `README.md:222`. Additionally, a group literally named `'$main'` collides with the ungrouped section's `key: '$main'`, and a whitespace-only `group: ' '` creates a blank collapsible group heading.

---

## 3. Verified OK

- **WP1.4 review carry-overs closed**: I1 (`FilaSidebarState` server-read cookie under `<Suspense>`, no first-paint flash), I3 (`navigationFromResources` + `defaultNavigationIcons` + `FilaPanel` `icons` prop), and I4 (`page-header-store` + `useFilaPageHeader` + `FilaPageScope` + `defaultBreadcrumbs` + `recordTitleOf`).
- **WP0.2 Activity / `cacheComponents` compliance**: Views still resolve from their own route `params` via `FilaView`, never `useResourceParams()`; `PanelLayout` is the single layout instance and only uses `pathname` for active nav highlighting and the pre-mount breadcrumb fallback.
- **Page-header store lifecycle**: Verified against React 19.3.1 — `<StrictMode>` double effects, hidden `<Activity>` re-renders, late-resolving `<Suspense>` inside hidden `<Activity>`, and full unmount all preserve the visible page's header with no leaked `pages` or `publications` entries.
- **`FilaSidebarState` safety & prerenderability**: Strictly validates cookie values against `'true'` / `'false'` (hostile values become `undefined`); reads `await cookies()` strictly inside `<Suspense>`, keeping the outer shell prerenderable with `cacheComponents: true`; safe no-op when omitted (defaults to expanded); `defaultSidebarOpen` prop overrides the cookie.
- **Icon registry security**: Uses `Object.hasOwn(registry, key)` (blocks `constructor`, `toString`, `__proto__`), never passes icon keys to JSX tags or dynamic imports, and warns at most once per key outside production.
- **Empty groups in `navigationFromResources`**: Resources with `navigation.hidden: true` are filtered before grouping; groups listed in `options.groups` with no visible resources produce no empty group; all-hidden + no `home` returns `[]`.
- **Peers, `dist/` & naming**: All global-context libraries stay in `peerDependencies`; `tsdown` (`unbundle: true`) preserves `'use client'` per module; `SidebarState` and `FilaPage` stay server-safe; `PanelLayout` passes `axe-core` with 0 violations (proper `aside` / `nav` / `banner` / `main` landmarks, skip link, breadcrumb semantics); no `"Filament"` mark used in package or API names; `FilaPanel` props are backwards-compatible (existing `MinimalLayout` remains exported and selectable).

## 4. Notes for WP1.5 / WP1.6 / WP2.1

- **Before WP1.5 / WP1.6**: Decide on I2 (`actions` via portal vs store) before `ResourceTable` / `ResourceForm` adopt `useFilaPageHeader({ actions })`, so views can safely use `useFilaRoute()` and `useFormContext()` without an API break later.
- **WP1.5 / WP1.6**: Call `useFilaPageHeader({ recordTitle: recordTitleOf(resource, result) })` in record views, memoize `actions` (if kept on the store), and pass explicit `resource.name` / `id` props to Refine hooks.
- **WP2.1 (Policies)**: Integrate `useCan({ resource, action: 'list' })` into `PanelLayout` navigation generation and prune groups that become empty after authorization filtering (I4).

## 5. Fixes

Applied on branch `wp/1.3b-review-fixes` (2026-12-04):

| Finding | Resolution | Commit / Reason |
|---|---|---|
| **B1** | Fixed: extracted `routeFromPathname` and return `undefined` when resolved route is `not-found`, so custom routes under `basePath` and SSR/first hydration never show or flash a false `"Not found"` breadcrumb while catch-all 404 views still register theirs. | `b0f852a` |
| **B2** | Fixed: added `NavItem.exact` and enabled it on the home item (`Dashboard`), so it is `aria-current="page"` on exact home matches only (never on 404s, hidden resources, or custom routes). | `b0f852a` |
| **I1** | Fixed: exported `FilaPageScope` (with optional `route`) from `@fila-ts/react`, ref-counted page mounts in `createPageHeaderStore`, and attached unscoped `useFilaPageHeader` calls to a shared `$unscoped` page so multiple hooks on a custom route merge cleanly and withdraw under `<Activity>`. | `c00aa40` |
| **I2** | Fixed: replaced store-based `FilaPageHeader.actions` with portal components `<FilaPageHeaderActions>` and `<FilaPageHeaderActionsSlot />` (rendered by `PanelLayout` before `shell.headerActions`), keeping actions inside the page React subtree (`useFilaRoute()`, `FormProvider`, page `ErrorBoundary`/`Suspense`, and React 19 `<Activity>` hiding). Updated `docs/WORKPLAN.md` §5 and `packages/react/README.md`. | `76750f1`, `96b9dd8` |
| **I3** | Fixed: normalized non-finite `navigation.sort` (`NaN`/`Infinity`) to unsorted, switched label collation to deterministic `localeCompare(..., locale, { sensitivity: 'base' })` (new `locale` option, default `'en'`), and tie-broke by exact label then `resource.name`. | `07aeca8` |
| **I4** | Documented: noted in `packages/react/README.md` (`<FilaPanel>` table and "Navigation from resources") that `accessControlProvider` does not filter sidebar navigation items yet (deferred to WP2.1 Policies; use `navigation.hidden` or `shell.navigation(groups)` in the meantime). | `96b9dd8` |
| **I5** | Fixed: added `routeFromPathname` + SSR tests (`b0f852a`), `defaultIdentityToUser` unit tests, `<StrictMode>` + hidden `<Suspense>` under `<Activity>` tests, `shell` options + `axe-core` audit in `panel-layout.test.tsx`, edge-case `navigationFromResources` tests (`07aeca8`), and Playwright assertions for edit-page SSR breadcrumbs, hostile `fila_sidebar_state` cookie, and 404 `aria-current` (`fd86d85`). Note: Playwright coverage of `<FilaPageHeaderActions>` on `/panel` is deferred until WP1.5/WP1.6 add views with top-bar actions (`/panel` uses placeholder views; portal + React 19 `<Activity>` + `<StrictMode>` is covered in `page-header.test.tsx`). | `b0f852a`, `76750f1`, `07aeca8`, `fd86d85` |
| **N1** | Fixed (docs): documented in `packages/react/README.md` to pass loading skeletons to `<FilaSidebarState fallback={...}>` when wrapping `<FilaPanel>` during PPR. | `96b9dd8` |
| **N2** | Fixed: moved plain sidebar constants (`SIDEBAR_COOKIE_NAME`, etc.) into directive-free `packages/react/src/ui/sidebar-constants.ts`, imported by both `ui/sidebar-context.ts` and server-safe `panel/sidebar-state.tsx`. | `07aeca8` |
| **N3** | Partially fixed / partially rejected: replaced deprecated `BarChart3Icon` with `ChartColumnIcon` and clarified `icon-registry.tsx` JSDoc (`07aeca8`). Rejected moving the `defaultNavigationIcons` merge out of `FilaPanel` into `PanelLayout`: `FilaPanel` imports `PanelLayout` unconditionally as its default `layout`, so moving the merge would not enable tree-shaking for `FilaPanel` callers and would break `useFilaShellConfig().icons` for custom layouts (bundle cost is ~3.7 KB gzip). | `07aeca8` (partial) |
| **N4** | Fixed: `recordTitleOf` and `defaultIdentityToUser` reject non-finite numbers (`NaN`/`Infinity`) and whitespace-only strings, trimming valid strings. | `07aeca8` |
| **N5** | Rejected (deferred): reading `useParsed().pathname` avoids importing `next/navigation` directly in `@fila-ts/react` (matching `MinimalLayout` and the no-`next/*`-imports invariant). Revisit only if WP1.5 `ResourceTable` shows measurable shell re-render overhead. | — |
| **N6** | Fixed (docs): documented in `packages/react/README.md` that the user menu requires `authProvider.getIdentity()` to return a mappable identity (and to use `shell.headerActions` for a standalone sign-out control without `getIdentity`). Avoided rendering a fallback sign-out button when `identity` is `undefined`, which would flash while `useGetIdentity()` is loading. | `96b9dd8` |
| **N7** | Fixed: normalized whitespace-only `navigation.group` to ungrouped, prefixed labeled group keys (`$group:<label>`) to prevent collision with `$main`, and clarified `packages/react/README.md` that unlisted groups follow the order of their first sorted item (matching the existing `resource-navigation.test.tsx` contract). | `07aeca8`, `96b9dd8` |
