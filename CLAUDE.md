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

Planning stage; nothing implemented yet. The plan is in `docs/PLAN.md` (decided: Prisma 7, UI as npm package, Postgres in Docker for the example, name `fila-ts` with packages `@fila-ts/core|nest|react`). Execution plan (phases, work packages, T3 orchestration with Opus 5.5 only — orchestrator + Opus subtasks in worktrees, worktree/merge rules) is in `docs/WORKPLAN.md`. Next step is Fase 0 — wait for the user to say go before scaffolding.

**Version pins (verified 2026-12-03):** TypeScript 6.0.x (Nest CLI 12 needs it; TS 7 is `latest` on npm), `prisma`/`@prisma/client` 7.10.x (npm `latest` is an 8.0 RC), TanStack Table v8. Don't use `nestjs-zod` (no Nest 12 support).

**Naming:** never use "Filament" in product, package, or API names (e.g. `FilaModule`, not `FilamentModule`) — it's another project's mark. Saying "inspired by Filament" in docs, with credit, is fine.

## Reference source code

`source-projects/` (git-ignored, shallow clones) holds upstream repos to study, not to depend on: `filament` (5.x — API/UX reference, docs in `docs/` and `packages/*/docs/`), `refine` (v5 — engine; `packages/refine-ui` is a shadcn registry to start the UI from), `shadcn-ui`, `tablecn` (advanced data-table UX), `shadcn-admin` (admin shell), `nestjsx-crud` (abandoned; ideas only). Re-clone with `git clone --depth 1` if missing.
