<img src="assets/icon.svg" width="64" height="64" alt="">

# fila-ts

Admin panel toolkit for **NestJS + Next.js**, inspired by [Filament](https://filamentphp.com): define a resource once and get tables, forms, filters, actions and policies on both ends.

> Status: Fase 1 (MVP) — `@fila-ts/core`, `@fila-ts/nest` and `@fila-ts/react` serve the example
> admin end to end (customers, products, orders, users). **How to use it and add a resource:
> [docs/usage.md](docs/usage.md).** Plan: [docs/PLAN.md](docs/PLAN.md), [docs/WORKPLAN.md](docs/WORKPLAN.md).

fila-ts is an independent project and is not affiliated with or endorsed by Filament.

## Requirements

- Node.js ≥ 24 (`.nvmrc`; developed on Node 26)
- pnpm 12 (exact version pinned in `packageManager`)
- Postgres 17 for the example: Docker with Compose (e.g. OrbStack) via `pnpm db:up`, or a native
  Postgres with a `fila` role (point `apps/example-api/.env` at it)

## Setup

```bash
pnpm i
cp apps/example-api/.env.example apps/example-api/.env
pnpm db:up        # Postgres 17 on localhost:54320 (databases fila_dev and fila_test)
pnpm db:migrate   # prisma migrate dev + prisma generate
pnpm db:seed      # deterministic demo data (20 users, 200 customers, 100 products, 400 orders)
pnpm dev
```

- API: http://localhost:4000/api/health
- Web: http://localhost:3000 — admin panel at http://localhost:3000/admin (UI kit demo at `/ui-kit`)

`pnpm dev` runs, through Turborepo: `tsdown --watch` for `@fila-ts/core` and `@fila-ts/nest` (the API
restarts when they change), `nest build --watch` + `node --watch` for the API, and `next dev` for the web
app, which compiles `@fila-ts/react` from source with HMR.

## Monorepo layout

```
packages/
  core/          @fila-ts/core    isomorphic definitions + query protocol (only depends on zod)
  nest/          @fila-ts/nest    NestJS module (FilaModule)
  react/         @fila-ts/react   UI package: Base UI + shadcn tokens, Refine as engine
apps/
  example-resources/  @fila-ts/example-resources: the shared resource definitions (private)
  example-api/        NestJS 12 (ESM, SWC) + Prisma 7 + Postgres; FilaModule serves the resources
  example-web/        Next.js 16 (App Router) + Tailwind 4; FilaPanel at /admin
  contract-tests/     HTTP contract between the react data provider and FilaModule
docker-compose.yml   Postgres for the example (compose project "fila-ts")
docs/                plan, work plan and spike reports
```

### Package conventions

- ESM everywhere. Packages are built with **tsdown** to `dist/`; Node always runs `dist/`.
- `exports` carry a `@fila-ts/source` condition (→ `src/index.ts`) that `tsc` (`customConditions`) and
  vitest (`ssr.resolve.conditions`) use, so typecheck and tests never need a build. `core` and `react`
  also expose `development` → source, used by `next dev`. `publishConfig.exports` drops both on publish.
- Relative imports inside `packages/*` use `.ts`/`.tsx` extensions (tsdown rewrites them to `.js`);
  the Nest app uses `.js` (SWC).
- The host app styles `@fila-ts/react` with its own shadcn tokens by adding
  `@import "@fila-ts/react/styles.css";` to its global stylesheet.

## Scripts (root)

| Script | What it does |
|---|---|
| `pnpm dev` | All dev servers / watchers (`turbo run dev`) |
| `pnpm build` | Build packages and apps (`turbo run build`) |
| `pnpm typecheck` | `tsc --noEmit` everywhere (`next typegen` first in the web app) |
| `pnpm lint` | Biome check per package |
| `pnpm format` / `pnpm check` | Biome format / check with fixes on the whole repo |
| `pnpm test` | Unit tests (vitest) |
| `pnpm e2e` | API e2e (supertest), then the admin's Playwright e2e, both against `fila_test` (migrated and seeded automatically; Playwright starts its own API on :4100 and a production build of the web app on :3100 — override with `E2E_API_PORT`, `E2E_WEB_PORT`, `E2E_NEXT_DIST_DIR` — and uses the installed Chrome — set `PLAYWRIGHT_CHROMIUM=1` for the bundled Chromium) |
| `pnpm db:up` / `db:down` | Start / stop Postgres (`docker compose`) |
| `pnpm db:migrate` | `prisma migrate dev` + `prisma generate` |
| `pnpm db:generate` | `prisma generate` (Prisma client in `apps/example-api/src/generated`, git-ignored) |
| `pnpm db:seed` | Wipe and re-seed `fila_dev` |
| `pnpm db:reset` | Drop and recreate `fila_dev`, then generate and seed (destroys data) |

The CI-style gate is `pnpm turbo build typecheck lint test` (+ `pnpm e2e` with Postgres up).
