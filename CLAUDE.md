# fila-ts

A reusable, Filament-style admin panel toolkit for **NestJS (backend) + Next.js (frontend)**, meant to be dropped into future Nest/Next systems.

## Background / decisions so far

- No mature open-source "Filament for NestJS + Next.js" exists (as of Dec 2026). Closest: AdminJS (Nest-embedded, not Next), Refine / react-admin (frontend-only CRUD frameworks), Payload (Next-native but a CMS, not Nest).
- **Filament code is not reusable** (PHP + Livewire + Blade + Alpine). Its **concepts/API design are** (MIT): Panels, Resources (List/Create/Edit/View pages), Form schema (fluent field builders), Table schema (columns, filters, row/bulk actions), Infolists, Actions (modal actions), Relation managers, Widgets, Notifications, Policies, global search, multi-tenancy, plugins.
- **Architecture direction:** a shared TypeScript package defines resources once; NestJS reads it to generate CRUD endpoints + validation + safe (whitelisted) filtering/sort/pagination/search + policies; Next.js reads it to render tables and forms. Same language on both ends means closures (e.g. `visible: (values) => …`) work as plain TS — the advantage over Filament's server-only model.
- **Frontend engine:** Refine (headless, v5) + shadcn/ui + TanStack Table + react-hook-form + zod. Don't hand-roll data fetching/state.
- **Incremental approach:** start with the "middle ground" — shared zod schemas per resource, a generic Nest `CrudController<T>` base with whitelisted filtering, generic `<ResourceTable>` / `<ResourceForm>` components — then extract a Filament-like DSL once real patterns repeat across 5–10 resources.
- Pick **one ORM** first rather than abstracting across Prisma/Drizzle/MikroORM/TypeORM early → **Prisma 7** (decided).
- Likely a pnpm/Turborepo monorepo: shared core package, Nest module package, Next/React UI package, plus example apps.

Illustrative target DSL (not final):

```ts
export const OrderResource = resource('orders', {
  model: Order,
  form: [
    text('reference').required().max(50),
    select('status').options(OrderStatus).default('pending'),
    belongsTo('customer').searchable(['name', 'email']),
  ],
  table: [col('reference').searchable().sortable(), badge('status'), col('customer.name')],
  filters: [selectFilter('status')],
  policy: { delete: (user, order) => user.isAdmin && order.status !== 'paid' },
});
```

## Status

Fase 1 done; Gate F1 passed with its conditions fixed (`docs/reviews/F1-gate-claude.md`, `F1-gate-gemini.md`). Fase 2 in progress: WP2.0 (contracts, `docs/protocol.md` §12–§18) merged after review, fixes and re-check (`docs/reviews/wp2.0.md`); WP2.1 (policies, `GET /_me`, `$abilities`, demo `viewer` role) , WP2.3 (layouts `section`/`grid`/`fieldset`/`tabs`/`wizard`, infolist, default `show` view) and WP2.8 (query builder on `table.queryBuilder`) merged (`docs/reviews/wp2.1.md`, `wp2.3.md`, `wp2.8.md`); all waves (A–E) implemented and merged; batched cross review of 2.2, 2.4, 2.5, 2.6 and 2.7 pending; WP2.2 (actions), WP2.4 (reactive forms), WP2.5 (relation managers), WP2.6 (global search, soft deletes; migration `customer_deleted_at`) and WP2.7 (file upload, `FilaStorage`; migration `user_avatar`) merged with their cross reviews deferred (reviews batched later at the user's request); lanes in waves A (2.1, 2.3, 2.8) → B (2.2, 2.4) → C (2.5) → D (2.6) → E (2.7), each lane owning its files (`docs/WORKPLAN.md` §7). Merged to `main`, each lane with its cross-family review and fixes: Fase 0 (WP0.1 scaffold; WP0.2's hand-made CRUD was removed in WP1.7), WP1.0 (`@fila-ts/core` contracts), WP1.1 (`@fila-ts/nest`: Prisma generator `fila-prisma-generator` → `src/generated/fila/metadata.ts`, query compiler, Prisma error mapping, serializer), WP1.2 (`FilaModule`: generated per-resource controllers, `options/:relation`), WP1.3/1.3b/1.3c (`@fila-ts/react` data provider, `FilaPanel`, panel shell), WP1.4/1.4c (Base UI primitives, `AdminShell`, theme, date-only pickers; demo at `/ui-kit`), WP1.5 (`ResourceTable`, default `list` view), WP1.6 (`ResourceForm`, default `create`/`edit` views) and WP1.7 (integration: `customers`, `products`, `orders`, `users` all served by `FilaModule` and rendered by the generic panel at `/admin`; a resource costs ~50 lines, no route files). How to add a resource: `docs/usage.md`. Lanes table and review carry-overs in `docs/WORKPLAN.md`. Each lane gets a fresh cross-account review before merge (`docs/reviews/`). Parallel lanes use their own DB `fila_test_<lane>` and ports. What Fase 1 should extract from WP0.2 is in `docs/PLAN.md` §6. Apps: `apps/example-api` (Nest 12 + Prisma 7, port 4000, `/api`), `apps/example-web` (Next 16.5, panel at `/admin`, port 3000), `apps/example-resources` (shared resource definitions), `apps/contract-tests` (client ↔ `FilaModule` contract). Plan: `docs/PLAN.md`; execution plan, spike decisions (binding) and deviations: `docs/WORKPLAN.md` §5; spike reports: `docs/spikes/`.

Finishing Fase 2 for the first consumer (Prime D2D), 2026-12-07: wave 1 running — WP2.9 fields (virtual write-only inputs, password, per-relation options scope), WP2.10 CSV export + configurable page cap, WP2.11 touch density + host embedding, deferred reviews of WP2.2 and WP2.4 (both reviews merged, ready with conditions: WP2.4 3 Serious, WP2.2 2 Serious, `docs/reviews/wp2.2.md`, `wp2.4.md`; fixes WP2.12 merged after an independent re-check; WP2.9 fields and WP2.11 touch/embedding (`--fila-*` tokens, breaking for hosts theming via shadcn names) merged; WP2.10 export merged after review and fixes; wave 2: reviews of 2.5/2.6 and 2.7 merged (2.5 ready; 2.6 and 2.7 with conditions); running WP2.13 read-side field visibility, WP2.14 upload fixes, WP2.15 relations/search/soft-delete fixes; at most 3 lanes at once); wave 2 (fixes, read-side field visibility, reviews of 2.5–2.7, D2D fit, Gate F2, `0.1.0` tarballs) follows (`docs/WORKPLAN.md` §7, "Cierre de Fase 2").

**Commands:** `pnpm i` → `pnpm db:up` (Postgres 17 on :54320 via OrbStack, never Docker Desktop; on this machine prefer the native DBngin Postgres on :5432 when it is running, by pointing `apps/example-api/.env` at it; dbs `fila_dev`/`fila_test`) → `pnpm db:migrate` → `pnpm db:seed` → `pnpm dev`. Verify with `pnpm turbo build typecheck lint test` and `pnpm e2e` (Playwright ports/build dir via `E2E_API_PORT`, `E2E_WEB_PORT`, `E2E_NEXT_DIST_DIR`; lanes use their own). `prisma migrate reset` is blocked for AI agents — ask the user to run `pnpm db:reset`.

**Conventions:** ESM everywhere; inside `packages/*` relative imports use `.ts`/`.tsx` extensions (tsdown rewrites them), apps use `.js`; package `exports` use the `@fila-ts/source`/`development` conditions (see WORKPLAN §5); anything with global React context is a peer dependency of `@fila-ts/react`.

**Version pins (verified 2026-12-03):** TypeScript 6.0.x (Nest CLI 12 needs it; TS 7 is `latest` on npm), `prisma`/`@prisma/client` 7.10.x (npm `latest` is an 8.0 RC), TanStack Table v8. Don't use `nestjs-zod` (no Nest 12 support).

**Naming:** never use "Filament" in product, package, or API names (e.g. `FilaModule`, not `FilamentModule`) — it's another project's mark. Saying "inspired by Filament" in docs, with credit, is fine.

## Reference source code

`source-projects/` (git-ignored, shallow clones) holds upstream repos to study, not to depend on: `filament` (5.x — API/UX reference, docs in `docs/` and `packages/*/docs/`), `refine` (v5 — engine; `packages/refine-ui` is a shadcn registry to start the UI from), `shadcn-ui`, `tablecn` (advanced data-table UX), `shadcn-admin` (admin shell), `nestjsx-crud` (abandoned; ideas only). Re-clone with `git clone --depth 1` if missing.
