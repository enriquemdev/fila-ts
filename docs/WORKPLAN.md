# fila-ts — Plan de trabajo (ejecución en T3 Code)

> Complementa a [PLAN.md](PLAN.md), que describe el **qué** (arquitectura y decisiones). Este documento describe el
> **cómo**: paquetes de trabajo, orden, paralelismo, qué modelo hace cada cosa y cómo se integra.
> Fecha: 2026-12-03.

## 1. Hallazgos que condicionan la ejecución

Verificados contra npm y la máquina local el 2026-12-03:

| Hallazgo | Consecuencia |
|---|---|
| Docker: **OrbStack** instalado (Docker 29.8, Compose 5.5). | Postgres del ejemplo vía `docker compose`. |
| `prisma@latest` apunta a **8.0.0-rc.39**; Prisma 7 es `7.10.1`. | Fijar `prisma` y `@prisma/client` a `7.10.x` explícitamente. Encapsular Prisma en `@fila-ts/nest` para que migrar a 8 sea local. |
| `typescript@latest` es **7.0.2** (compilador nativo), pero `@nestjs/cli@12` depende de `typescript ~6.0.2`. | Fijar **TypeScript 6.0.x** en todo el monorepo. Pasar a TS 7 más adelante, tras un spike. |
| `nestjs-zod@5.6` declara como peer `@nestjs/common ^10 \|\| ^11`; Nest ya va por **12.6**. | No usar `nestjs-zod`. Escribimos nuestro propio `ZodValidationPipe` y el filtro de errores (~50 líneas). |
| `@refinedev/react-table` requiere TanStack Table **v8**; `@refinedev/*` sin releases desde 2026-04. | Usar TanStack Table v8 (es la que usa shadcn). Mantener aislado el acoplamiento a Refine (ver PLAN §3). |
| Next 16.5 acepta React 19; Refine 5 acepta React 18/19 y `next: *`. | Sin bloqueo teórico. Se confirma en el spike S3. |
| No hay remote de GitHub ni `gh` instalado. | Las integraciones se hacen con merges locales a `main`. Crear un remote es opcional pero recomendable para tener CI. |
| Local: Node 26.14, pnpm 12.25. | Fijar `packageManager` y `engines` en el `package.json` raíz. |

Versiones objetivo iniciales:
- Next 16.5, React 19.3, Nest 12.6, Prisma 7.10, zod 4.6, Tailwind 4.3.
- shadcn CLI 4.24, Refine core 5.0.12, react-hook-form 7.92, TanStack Table 8.21, TanStack Query 5.
- vitest 5, Playwright 1.65, Biome 2.6, tsdown 0.23, Turborepo 2.11.

## 2. Modelo de ejecución en T3

### Roles (decisión 2026-12-03: **solo modelos Opus**)
- **Orquestador**: un hilo principal con **Claude Opus 5.5**. Mantiene `main`, escribe los briefs, lanza subtareas, revisa, integra y actualiza los docs. Hace él mismo las tareas de *contrato* (APIs públicas, tipos de `core`).
- **Implementador**: subtareas `delegate_task` con **Claude Opus 5.5** (`isolation: "worktree"`), para paquetes de trabajo bien acotados.
- **Revisión**: cada rama la revisa una subtarea Opus *nueva* (rol `review`, sin el contexto de quien la implementó) sobre el diff de la rama. Los hallazgos pequeños los corrige el orquestador directamente.

Tabla de asignación:

| Tipo de tarea | Modelo | Effort |
|---|---|---|
| Contratos y API pública, genéricos de TS complejos, integración | Opus 5.5 (orquestador) | high / xhigh |
| Lanes de implementación, tests, spikes | Opus 5.5 (subtarea en worktree) | high |
| Revisión de ramas | Opus 5.5 (subtarea nueva, rol `review`) | high |

> **Cuentas Claude**: repartir las subtareas Opus entre las dos instancias disponibles en T3, `claude_tiqui` ("Claude-Tiqui") y `claudeAgent` ("Claude Enrique"), alternando para balancear el uso. Las lanes en paralelo se reparten entre ambas.
>
> **GPT-6.1 Sol** queda reservado para **revisión adversarial**, solo cuando el usuario lo invoque explícitamente. El orquestador no lo lanza por iniciativa propia.

### Reglas de orquestación
1. **Commit antes de delegar.** Las subtareas con `isolation: "worktree"` parten del último commit y no ven cambios sin commitear.
2. **Una lane = un worktree = una rama** `wp/<id>-<slug>`, creada desde `main`.
3. **Propiedad de rutas.** Cada brief indica qué rutas puede tocar la lane. Ninguna lane edita contratos de `packages/core` salvo la tarea de contrato. Si una lane necesita un cambio de contrato, lo propone en su resumen y lo aplica el orquestador.
4. **Dependencias.** Una lane solo añade dependencias en *su* `package.json`. El lockfile se regenera al integrar (`pnpm install`).
5. **Máximo 3–4 lanes en paralelo** para que la integración siga siendo manejable.
6. **Integración.** Antes de mergear cada rama a `main`: `pnpm install && pnpm turbo build typecheck lint test`; e2e cuando aplique. Merge con `--no-ff` y mensaje que referencie el WP.
7. **Definición de hecho de cada WP**: criterios de aceptación cumplidos, tests verdes, sin `any` en API pública, docs del paquete actualizados si cambia la API, y resumen final con rama, commit y estado.
8. **Esperas sin polling.** Tras lanzar subtareas, el orquestador sigue el `next` que devuelve la herramienta y no hace polling.

### Plantilla de brief para subtareas
Los hijos no heredan el historial del orquestador, así que cada brief debe ser autocontenido:

```
Proyecto: fila-ts (/Users/aiengineer/Documents/Dev/fila-ts). Lee CLAUDE.md, docs/PLAN.md y docs/WORKPLAN.md §<WP>.
Objetivo: <1–2 frases>
Contexto/contratos: <archivos y tipos que debes respetar>
Referencias: <rutas en source-projects/ a estudiar>
Rutas que puedes modificar: <lista>   No toques: <lista>
Entregables: <archivos/funciones>
Criterios de aceptación: <lista verificable>
Verificación: <comandos exactos>
Al terminar: commit en tu rama wp/<id>-<slug>; resumen con decisiones, desviaciones y propuestas de cambio de contrato.
```

## 3. Mapa de fases y dependencias

```
Prerrequisitos (usuario) ─┐
                          ▼
F0  S1 ║ S2 ║ S3 (spikes en paralelo) ──► WP0.1 scaffold ──► WP0.2 CRUD a mano (customers)
                                                                   │
F1                                    WP1.0 contratos core (Opus) ◄┘
                                          │
          ┌───────────────┬───────────────┼────────────────┬─────────────────┐
          ▼               ▼               ▼                ▼                 │
   WP1.1 query      WP1.3 data       WP1.4 UI shell   (espera 1.4)           │
   compiler         provider+panel   + tokens                                │
          ▼               │               ├──► WP1.5 ResourceTable           │
   WP1.2 FilaModule       │               └──► WP1.6 ResourceForm            │
   (CRUD genérico)        │                                                  │
          └───────────────┴──────────► WP1.7 integración + 3 resources + e2e ◄┘
                                          ▼
F2   WP2.0 contratos F2 ──► policies │ actions │ infolist+layouts │ reactividad │ relaciones │ búsqueda/soft-delete/upload
                                          ▼
F3   DSL fluida │ widgets │ import/export │ tenancy │ i18n │ CLI generador │ CI + publicación
```

## 4. Prerrequisitos (los hace el usuario)
- [x] Instalar **OrbStack**.
- [ ] *(Opcional, recomendado)* Crear el repo remoto en GitHub e instalar `gh` para tener CI en GitHub Actions.
- [ ] *(Opcional)* Crear la organización `fila-ts` en npmjs.com para reservar el scope.
- [ ] Hacer commit del estado actual (`CLAUDE.md`, `docs/`, `.gitignore`, `README.md`) para que los worktrees lo hereden. Lo puede hacer el orquestador si se lo pides.

## 5. Fase 0 — Fundaciones

### S1 · Spike Prisma 7 (Opus, research, worktree)
- **Objetivo**: confirmar cómo obtener **en runtime** la metadata del schema (modelos, campos, tipos, relaciones, ids) con el generador `prisma-client` de Prisma 7, usando `@prisma/adapter-pg`.
- **También**: cómo acceder a un delegate dinámico (`client[model]`) con tipos razonables; cómo expresar `contains` + `mode: 'insensitive'`, filtros sobre relaciones (`customer: { is: { name: … } }`), `orderBy` sobre relaciones, y `count` + `findMany` en una transacción.
- **Entregable**: `docs/spikes/S1-prisma.md` con hallazgos y snippets verificados en un mini proyecto desechable dentro del worktree (no se mergea código).

### S2 · Spike Nest 12 toolchain (Opus, research, worktree)
- **Objetivo**: confirmar Nest 12 con TS 6.0 y builder SWC, en ESM o CJS (decidir cuál), dentro de un workspace pnpm que consume un paquete TS local (`workspace:*`) sin build previo. Resolver también cómo se registran rutas dinámicas por resource (módulo dinámico vs. un solo controlador con `:resource`).
- **Entregable**: `docs/spikes/S2-nest.md` con recomendación de configuración (tsconfig, nest-cli.json, module system).

### S3 · Spike Next 16 + Refine + paquete UI (Opus, research, worktree)
- **Objetivo**: confirmar Refine 5 (`core`, `nextjs-router` app router, `react-hook-form`, `react-table`) en Next 16.5 / React 19.3. Confirmar que un paquete UI interno (compilado con tsdown, con `"use client"` preservado) con clases Tailwind se estiliza en la app vía `@source`. Y que los tokens de shadcn del host aplican a los componentes del paquete.
- **Entregable**: `docs/spikes/S3-next-refine.md` con configuración recomendada (build del paquete, exports, `transpilePackages` vs. paquete precompilado).

### Resultado de los spikes (2026-12-03) — decisiones vinculantes para WP0.1+
Detalle en [`docs/spikes/`](spikes/). Resumen:
- **ESM en todo el monorepo** (Nest 12 es ESM-only). TypeScript 6.0.x, `experimentalDecorators` + `emitDecoratorMetadata` en `packages/nest` y `apps/example-api`.
- **Paquetes compilados con tsdown 0.23**. Convención única de `exports` para los tres paquetes:
  `{ "@fila-ts/source": "./src/index.ts", "development": "./src/index.ts" (solo core y react), "types": "./dist/index.d.ts", "default": "./dist/index.js" }`.
  - `tsc` usa `customConditions: ["@fila-ts/source"]` y vitest `ssr.resolve.conditions`, así que typecheck y tests no dependen de `dist/`.
  - Next en dev resuelve `development` → fuente con HMR (Turbopack transpila el workspace; sin `transpilePackages`). Node siempre usa `dist/`.
  - `publishConfig.exports` elimina las condiciones de fuente al publicar.
  - tsdown: `platform: neutral` (core, react), `node` + `fixedExtension: false` (nest), **`unbundle: true` en react** (si no, se pierde `"use client"`).
  - tsdown no hace typecheck, así que cada paquete tiene `tsc --noEmit`.
  - En watch se usa `--no-clean`.
- **Nest**: un controlador generado por resource en `FilaModule.forRoot/forRootAsync` (`ConfigurableModuleBuilder.setExtras`). La validación usa la nativa de Nest 12 (`StandardSchemaValidationPipe`) con `exceptionFactory` → 422 `{ statusCode, message, errors }`. Builder SWC; dev con `nest build --watch` + `node --watch`. vitest 5 sin `unplugin-swc`.
- **Prisma 7**: el runtime no expone metadata suficiente → **generador Prisma propio** (`@prisma/generator-helper`) que emite `metadata.ts` (modelos, campos, relaciones, enums, uniques y mapa constraint→campos). La librería tipa contra `PrismaClientLike`/`PrismaDelegateLike` propios, nunca contra el cliente del host. El compiler coerciona valores según el tipo del campo (Int, fechas ISO, `mode: insensitive` solo en String). Errores: P2002→422 con campo, P2025→404, P2003→409; nunca se reenvía el mensaje de Prisma. No usar `prisma init`; los scripts corren `migrate` + `generate`.
- **Next 16.5 + Refine 5**: un catch-all `app/admin/[[...slug]]` sirve todos los resources si las rutas de Refine se declaran como paths completos. `<Refine>` va dentro de `<Suspense>` (por `cacheComponents`), y `FilaPanel` lo incluye. Usar `useId` (Next mantiene rutas ocultas montadas) y ejecutar `next typegen` antes de `tsc`.
- **UI**: primitivos con **Base UI** (default de shadcn 4.24). El paquete exporta `styles.css` con `@source`; el host añade `@import "@fila-ts/react/styles.css"`. Todo lo que tenga contexto global (react, next, refine, react-query, react-table, rhf, next-themes, sonner, zod) es **peer**. Las variantes `cva` van en archivos aparte (HMR). shadcn 4.24 usa el paquete `cn`.
- **pnpm 12**: `allowBuilds` para `@swc/core`, `prisma`, `@prisma/engines` y similares. Denegar el permiso `skills` de tsdown. Biome fijado a 2.6.9 (2.6.10 es demasiado reciente para la política de pnpm), con `unsafeParameterDecoratorsEnabled` y `useImportType` desactivado en código Nest.
- Pins: `@tanstack/react-table` 8.21.x, `prisma`/`@prisma/client`/`@prisma/adapter-pg` 7.10.x, `typescript` ~6.0.3.

#### Desviación WP0.1 (2026-12-03)
Ajustes respecto a los spikes al montar el scaffold real. Todo verificado (`pnpm turbo build typecheck lint test`, e2e, `pnpm dev`):
- **Imports relativos con `.ts`/`.tsx` dentro de `packages/*`** (no `.js`). Turbopack, al compilar un paquete del workspace desde la fuente (condición `development`), **no resuelve `./x.js` → `./x.ts`** (`Module not found: Can't resolve './ui/button.js'`); `experimental.extensionAlias` es solo para webpack y obligaría al host a configurarlo. Con `.ts`, cualquier bundler lo resuelve. `tsconfig.base.json` activa `rewriteRelativeImportExtensions` (tsc acepta los `.ts`; nunca emitimos con tsc) y tsdown reescribe los specifiers a `.js` tanto en JS como en `.d.ts`. `apps/example-web/tsconfig.json` añade `allowImportingTsExtensions` (es `noEmit`). La app Nest sigue con `.js`, que es lo que entiende SWC.
- **Cliente Prisma con `importFileExtension = "js"`** (además de `moduleFormat = "esm"`): el cliente generado en `src/generated/prisma` usa specifiers `.js` y lo compila SWC como el resto de `src/`, sin `allowImportingTsExtensions`. El seed se ejecuta con `tsx` (mapea `.js` → `.ts`).
- **Sin `dotenv`**: `prisma.config.ts` y `vitest.config.e2e.ts` usan `process.loadEnvFile()`; la API arranca con `node --env-file-if-exists=.env`. `prisma.config.ts` fija `PRISMA_HIDE_UPDATE_MESSAGE=1` (el aviso de upgrade a 8.0 RC).
- **Turbo**: tarea `generate` (`prisma generate`) de la que dependen `build`, `typecheck`, `test` y `dev`, porque el cliente está en `.gitignore`. `dev` depende de `^build` para que `dist/` exista antes de que arranque `node --watch`. `@fila-ts/react` no tiene script `dev` (Next usa la fuente). Configs de vitest por paquete en vez de un "vitest workspace".
- **e2e separado**: `pnpm e2e` (`test:e2e`); un `globalSetup` aplica `prisma migrate deploy` contra `TEST_DATABASE_URL` (`fila_test`) antes de la suite. `pnpm test` solo corre unit tests y no necesita BD.
- **Postgres**: `docker-compose.yml` en la raíz (proyecto `fila-ts`, puerto 54320); `fila_test` se crea con un script en `docker/postgres/init/`.
- **pnpm `minimumReleaseAge`**: `shadcn@4.24.0` y `lucide-react@1.87.0` salieron hoy y pnpm los bloquea. Como con Biome, se fijan `shadcn@4.23.1` (solo aporta `shadcn/tailwind.css`) y `lucide-react@1.86.0` en la app; el `shadcn init` se hizo con el CLI 4.24.0 (`base-nova`). `allowBuilds` final: `@swc/core`, `prisma`, `@prisma/engines`, `esbuild` (tsx).
- **Biome 2.6.9**: `files.includes` limitado a código (`js/ts/tsx/json/css`), porque Biome 2.6 también formatea Markdown y reescribía `docs/`. `biome migrate` cambia `rules.recommended` por `rules.preset: "recommended"`. `noExplicitAny` como error.
- `next dev` crea `apps/example-web/AGENTS.md` y lo vuelve a crear si se borra: se commitea.
- `pnpm db:reset` (`prisma migrate reset --force && prisma generate && prisma db seed`) **no se pudo verificar**: Prisma 7.10 bloquea `migrate reset` cuando detecta que lo invoca un agente (Claude Code) sin consentimiento explícito del usuario. Lo debe probar el usuario. `db:seed` sí es idempotente y determinista (mismo hash de todas las tablas en ejecuciones repetidas).
- Al arrancar `pnpm dev`, la API arranca dos veces seguidas (el `nest build --watch` inicial reescribe `dist/` y `node --watch` reinicia una vez). Es inocuo; después, un reinicio por cambio.

#### Desviación WP0.2 (2026-12-03)
Decisiones y ajustes del CRUD de customers a mano. Verificado con `pnpm turbo build typecheck lint test --force`, `pnpm e2e` (32 tests de API + 11 de Playwright) y el flujo completo en el navegador contra `fila_dev`.
- **Protocolo**:
  - `DELETE /:id` → **200 con el registro borrado** (no 204), porque Refine espera `{ data }` en `deleteOne` y sirve para el toast.
  - `POST /bulk/delete { ids }` → 200 `{ count }` (máximo 100 ids).
  - La búsqueda global viaja en Refine como filtro sobre el pseudo-campo **`q`** (la convención de Refine), así se sincroniza en la URL y resetea la página como cualquier filtro. El data provider lo saca de `filters` y lo envía como `search=`.
- **Validación**: un body inválido → 422 `{ statusCode, message, errors }`. Un query o un param de ruta inválidos → **400** con el mismo formato, porque es una petición mal formada y no un error de formulario. Es una subclase de `StandardSchemaValidationPipe` que cambia el status según `metadata.type`. Los errores que no son de un campo van en `errors._form`.
- **Whitelist**: los operadores dependen del tipo del campo. String: `eq ne contains startswith endswith in nin null nnull`, siempre `mode: insensitive`. Fecha: `eq ne gte lte between null nnull`, y una fecha sin hora cubre el día UTC completo. `null`/`nnull` solo en campos nullable. Límites: 3 sorts, 50 filtros, 3 niveles de `and`/`or`, 100 valores en `in`. Todo lo demás → 400 con un mensaje que lista lo permitido.
- **P2002**: el mapa constraint → campos (`Customer_email_key → email`) está **escrito a mano** en el filtro de excepciones (en F1 lo genera el generador de S1). `PrismaClientValidationError` → 500 genérico.
- **Phone vacío**: el form envía `''`, que el schema normaliza a `null`. El schema zod está duplicado en la web, y un test de la API compara las dos copias para detectar si se desincronizan.
- **Activity/`cacheComponents`** (amplía S3 §6): `useResourceParams()` de Refine lee el pathname **actual**, así que cada instancia oculta del catch-all se re-renderizaba como la página visible. El form oculto conservaba los cambios descartados y había vistas duplicadas en el DOM. Solución:
  - el catch-all elige la vista con **sus propios `params`**, leídos en un hijo bajo `<Suspense>` (si se leen fuera, `next dev` avisa "URL data outside of `<Suspense>`");
  - el form hace `reset()` al ocultarse (cleanup del effect).
  
  `FilaPage` (WP1.3) debe hacer lo mismo y no usar `useResourceParams()` para elegir la vista.
- **Aviso de cambios sin guardar**: `@refinedev/nextjs-router/app` no trae `UnsavedChangesNotifier` y el App Router no tiene API para bloquear la navegación. Lo sustituye un componente propio: `beforeunload` + interceptar clics en `<a>` internos mientras `warnWhen` esté activo, y resetearlo al cambiar de pathname. El botón atrás del navegador **no** se intercepta.
- **Playwright**:
  - usa el Chrome instalado (`channel: 'chrome'`);
  - `webServer` arranca su propia API (:4100, `fila_test`) y un **build de producción** de la web en `.next-e2e`. El `distDir` se configura con `NEXT_DIST_DIR` para no pisar un `next dev` en marcha, y la URL de la API queda incrustada en ese build;
  - un `globalSetup` migra y siembra `fila_test` (`db:prepare:e2e`);
  - en turbo, `example-web#test:e2e` depende de `example-api#test:e2e` para que las dos suites no usen `fila_test` a la vez;
  - como corre en producción, el e2e **no ve los avisos de `next dev`**: hay que probar también en dev.
- **UI**:
  - primitivos shadcn generados con el CLI 4.23.1 (`base-nova`) en `components/ui`, con el lint de Biome desactivado en esa carpeta (código vendorizado);
  - `react-day-picker` 10.0.2 y `date-fns` 4.4.0 para el calendar;
  - la DataTable de refine-ui está portada a Base UI en `components/admin/data-table`;
  - el estado de la tabla va en la URL con `syncWithLocation` de Refine (`currentPage`, `pageSize`, `sorters[]`, `filters[]`), no con el formato de la API.
- `apps/example-web` tiene ahora `test` (vitest, data provider) y `test:e2e` (Playwright).

#### Desviación WP1.4 (2026-12-04)
Primitivos, shell y tema en `@fila-ts/react`; demo en `/ui-kit`. Verificado con `pnpm turbo build typecheck lint test --force`, `pnpm e2e` (ver la nota de BD), 52 tests del paquete y Playwright headless sobre `/ui-kit` en `next dev` (light/dark × escritorio/móvil, sin errores ni avisos de consola ni de hidratación).
- **Origen de los primitivos**: los JSON ya resueltos del registry `https://ui.shadcn.com/r/styles/base-nova/<item>.json` (shadcn 4.24), no el CLI. Los `IconPlaceholder` se sustituyen por lucide. Son código propio del paquete, así que Biome los lintea; se corrigieron los avisos, y las excepciones intencionadas llevan `biome-ignore` con su motivo.
- **Cambios respecto a `shadcn add`**:
  - `cva` en `*-variants.ts`;
  - contexto, constantes y `useSidebar` en `sidebar-context.ts`, y `useComboboxAnchor` en `combobox-anchor.ts`;
  - los slots del calendar están elevados al módulo (antes se remontaban en cada render) y el day button lee el `locale` de `useDayPicker()`;
  - el `Sidebar` de escritorio es un `<aside>` (landmark) y `SidebarInset` acepta `render`;
  - la cookie es `fila_sidebar_state` (no choca con un sidebar de shadcn del host);
  - `BreadcrumbPage` sin `role="link"`;
  - los botones trigger/clear del combobox tienen nombre accesible;
  - extras: `collapsible`, `card`, `button-group`, `DatePicker` y `DateRangePicker`.
- **Dependencias**: `@base-ui/react` pasa a peer `^1.9.0` (I9). `lucide-react` (`^1.86.0`) y `react-day-picker` (`^10.0.2`) son **dependencias normales** y no peers: no tienen contexto global, y las clases del calendar dependen del markup de la major 10 de rdp, así que el rango lo controla el paquete. Se usan rangos `^` para que el host deduplique.
- **Shell sin Refine**: `AdminShell` recibe por props `navigation`, `currentPath`, `breadcrumbs`, `user` y `linkComponent` (por defecto `<a>`; Next `Link` es compatible). El item activo es el `href` más largo que sea prefijo del path, así `/admin` no queda activo en `/admin/orders`. En modo icono los grupos plegables quedan abiertos, porque su etiqueta está oculta. El header queda fuera del `<main>` y hay skip link.
- **Tests DOM**: jsdom por archivo (docblock `// @vitest-environment jsdom`) en vez de global, para no cambiar el entorno de los tests node de WP1.3. `vitest.config.ts` añade `resolve.conditions` (entorno cliente) y `test/setup.ts`, que es un no-op en node y en jsdom añade polyfills de `matchMedia`, `ResizeObserver`… Con user-event se usa `pointerEventsCheck: 0`, porque Base UI pone `pointer-events: none` durante la apertura.
- **a11y**: axe sin violaciones en los tests (shell y formulario). En navegador quedan:
  - contraste en light por la paleta *neutral* por defecto de shadcn (muted-on-muted 4.34:1, tintes destructive 4.0:1), que es decisión del host y está documentada en el README;
  - `label-content-name-mismatch` en los días del calendar (aria-label de react-day-picker) y en el avatar del user menu (iniciales visibles frente al nombre en el aria-label).
- **e2e y BD de la lane**: `pnpm e2e` con `TEST_DATABASE_URL=…/fila_test_wp14` **no arranca tal cual**, porque los guards de `apps/example-api/test/{health,customers}.e2e-spec.ts` y `playwright-seed.ts` exigen exactamente `/fila_test`. Se verificó ampliando el regex **temporalmente y en local** a `fila_test(_wp14)?` (32/32 de API y 11/11 de Playwright), y se revirtió sin commitear. Propuesta para el orquestador: aceptar `fila_test(_\w+)?` en esos guards.
- **No añadido**: un spec de Playwright para `/ui-kit` en `apps/example-web/e2e`, porque esa ruta queda fuera de la lane. La comprobación fue un script ad hoc. Propuesta: añadir `e2e/ui-kit.spec.ts` con consola limpia, cambio de tema, sheet móvil y tokens.
- **Revisión WP1.4** (`docs/reviews/wp1.4.md`, en `review/wp1.4`). Arreglado antes del merge:
  - **B1**: `SidebarProvider` solo es controlado si recibe `open`. Con `onOpenChange` sin `sidebarOpen` el sidebar no colapsaba (el código de shadcn lo trataba como controlado). Lleva un comentario `// fila-ts:` y dos tests que miran `data-state`.
  - **I2**: `cn-font-heading` → `font-heading` en Dialog, Sheet, Card, AlertDialog y Empty, para que el `--font-heading` del host llegue a los títulos.
  - **I5**: al hacer merge con WP1.3, `@base-ui/react` queda como peer y el README y los exports de `index.ts` se combinan.
- **Pendiente de la revisión, asignado**:
  - **I1 → WP1.3b (panel + shell)**: leer la cookie `fila_sidebar_state` en el servidor (compatible con `cacheComponents`) y pasarla como `defaultSidebarOpen`; documentarlo.
  - **I3 → WP1.3b**: generar la navegación desde los resources y un registro de iconos para la clave `navigation.icon` de core.
  - **I4 → WP1.3b**: que las páginas puedan fijar breadcrumbs y acciones del header (p. ej. el label del record), con un contexto que el layout del panel pueda leer.
  - **I6 → WP1.5/WP1.6**: `DatePicker`/`DateRangePicker` deben trabajar en días UTC (como core), no en medianoche local; formatear igual en servidor y cliente.
  - **I7**: guardar la salida del registry de shadcn como base para futuras actualizaciones y marcar con `// fila-ts:` cada cambio.
  - **I8 → WP1.5/WP1.6**: tests del sheet móvil, `Ctrl/⌘+B`, la cookie, el dropdown en modo iconos, el `dist/` y la hidratación del shell completo.
  - Nits N1–N12: ver la revisión.

#### Desviación WP1.3b (2026-12-04)
`PanelLayout` (sobre `AdminShell`) es el layout por defecto de `FilaPanel`; API en [`packages/react/README.md`](../packages/react/README.md) ("Panel layout"). Resuelve I1, I3 e I4 de la revisión WP1.4. Verificado con `pnpm turbo build typecheck lint test --force`, `pnpm e2e` (32 de API + 21 de Playwright, 4 nuevos en `e2e/panel-shell.spec.ts`) sobre `fila_test_wp13b`, y en `next dev` (consola y log del servidor limpios; móvil y dark).
- **Cookie del sidebar (I1)**: Server Component `FilaSidebarState` que recibe el `cookies` de Next por prop (el paquete no importa `next/headers`, que rompería el barrel en cliente) y lo lee **dentro de su propio `<Suspense>`** (requisito de `cacheComponents`). Pasa el estado a `FilaPanel` por un contexto cliente; el prop `defaultSidebarOpen` gana. El host añade dos líneas en el layout del panel (import + wrapper), sin tocar su wrapper cliente. No cuesta prerender: el panel ya estaba bajo el `<Suspense>` de `FilaPanel`. Descartado: leer la cookie en cliente tras hidratar (un frame de parpadeo).
  - `FILA_SIDEBAR_COOKIE` repite el nombre de `SIDEBAR_COOKIE_NAME`, porque `ui/sidebar-context.ts` es `'use client'` y un Server Component recibiría una client reference. Un test comprueba que coinciden.
- **Navegación (I3)**: helper puro `navigationFromResources` en `layout/`. Orden: `sort` ascendente, sin `sort` al final, empate por label; grupos por `shell.navigationGroups` y después por orden de aparición; los recursos sin grupo van primero, sin etiqueta, tras "Dashboard". El label es `pluralLabel`, porque core no tiene `navigation.label`. Registro `defaultNavigationIcons` (35 iconos lucide por nombre kebab) + prop `icons`, que se mezcla encima. Una clave desconocida o ausente usa un icono genérico (`LayoutListIcon`, para que el modo icono no tenga huecos); la desconocida avisa una vez por clave fuera de producción.
- **Cabecera desde la página (I4)**: store externo (`useSyncExternalStore`) en `FilaPanel`. Cada `FilaView` registra su página con **su propia ruta** (`FilaPageScope`), y la vista publica `useFilaPageHeader({ recordTitle, breadcrumbs, actions })`.
  - Todo va en `useLayoutEffect` con cleanup: Activity desmonta los efectos de una página oculta, así que no puede pisar a la visible, y al volver se registra de nuevo (back/forward). Gana la última página registrada.
  - Varias publicaciones de una página se mezclan campo a campo. Los valores se comparan (breadcrumbs por label/href) para no notificar si no cambian.
  - Antes del primer registro (SSR, hidratación) el layout deriva los breadcrumbs del pathname. Así el primer paint ya los tiene y no hay mismatch. Es el único uso del pathname actual, y solo en el layout, que es único y visible.
  - Breadcrumbs por defecto estilo Filament: list `Customers`, create `Customers / Create`, show `Customers / Ada Lovelace`, edit `Customers / Ada Lovelace / Edit`; home sin breadcrumbs.
  - `actions` se pinta en el layout, **fuera del subárbol de la página** (sin su contexto). Un portal lo evitaría, pero no está claro que Activity oculte los nodos portados.
- **Auth**: el user menu solo existe con `authProvider` (`useGetIdentity` + `useLogout`; el mapeo es `shell.identityToUser`, por defecto `defaultIdentityToUser`). La demo `/panel` no tiene `authProvider`: el menú se prueba en unit tests y en el e2e se comprueba que no aparece.
- **Links**: por defecto `PanelLink` (cumple `ShellLinkProps`, ref incluido; test con el link del router). La demo pasa `next/link` por `linkComponent`.
- **Placeholders**: show/edit publican `recordTitle`. El título de edit pasa a ser "Edit Ada Lovelace" (se actualizó `e2e/panel.spec.ts`), y los placeholders usan el `PageHeader` de `layout/`.
- **Tests de `FilaPanel` en jsdom**: `vi.mock('@refinedev/nextjs-router/app')` con un router mínimo (pathname configurable), porque el de Next necesita el app router montado.
- **e2e y puertos de la lane**: `playwright.config.ts` tiene fijos 4100/3100. Para correr en 4560/3560 se cambiaron **temporalmente y en local**, sin commitear. La primera vez hubo que construir example-api (`src/generated/prisma`) antes de `db:prepare:e2e`. Propuesta para el orquestador: leer `E2E_API_PORT`/`E2E_WEB_PORT` del entorno.
- **Comprobación manual en `next dev`**: sin errores de consola, avisos de hidratación ni avisos de Next. El único error es el 404 esperado de products. El test de `panel.spec.ts` "one request" falla en dev por el doble GET de StrictMode (U1 de WP1.3: solo en dev); en producción pasa.
- **Para WP1.5/WP1.6**: registrar las vistas en `panel/default-views.ts`. Una vista de record llama, en cada render, a `useFilaPageHeader({ recordTitle: recordTitleOf(resource, result) })`; para cambiar los breadcrumbs, `breadcrumbs`; y para acciones de la barra superior, `<FilaPageHeaderActions>` (portal dentro del subárbol de la página). Las acciones propias de la página (Filament `getHeaderActions()`) siguen yendo en el `PageHeader` de la vista.
- **Revisión WP1.3b** (`docs/reviews/wp1.3b.md`, arreglado antes de mergear en `wp/1.3b-review-fixes`):
  - **B1/B2**: `routeFromPathname` (módulo propio con tests SSR y unit) nunca resuelve `not-found` para rutas desconocidas bajo `basePath`, evitando breadcrumbs falsos en rutas custom o SSR; `NavItem.exact` mantiene "Dashboard" activo solo en coincidencia exacta.
  - **I1**: `FilaPageScope` exportado (con `route?` opcional) y ref-counting en el store para que varias llamadas `useFilaPageHeader` sin scope en una página custom se fusionen en vez de pisarse.
  - **I2 (actualiza la decisión de `actions` arriba)**: las acciones de cabecera pasan a renderizarse mediante portal dentro del subárbol de la página (`<FilaPageHeaderActions>` → `<FilaPageHeaderActionsSlot />`), conservando `useFilaRoute()`, `FormProvider`, límites de error/`<Suspense>` y ocultado automático con React 19 `<Activity mode="hidden">` (verificado con tests en React 19.3.1 + `<StrictMode>`). `FilaPageHeader` en el store queda solo para datos planos (`recordTitle`, `breadcrumbs`).
  - **I3/N7**: `navigationFromResources` normaliza `sort` no finito (`NaN`/`Infinity`), usa `localeCompare` determinista (`locale`, por defecto `'en'`) + desempate por `resource.name`, ignora `group` solo con espacios y prefija la clave de grupos etiquetados (`$group:…`) para no chocar con `$main`.
  - **N2/N3/N4**: constantes del sidebar en `ui/sidebar-constants.ts` sin `'use client'` (elimina la duplicación de `FILA_SIDEBAR_COOKIE`); `BarChart3Icon` → `ChartColumnIcon`; `recordTitleOf` y `defaultIdentityToUser` rechazan strings en blanco y números no finitos.
  - **I4/N1/N6**: documentado en `packages/react/README.md` (`accessControlProvider` todavía no filtra la nav hasta WP2.1; pasar `fallback` a `FilaSidebarState` en PPR; `getIdentity` requerido para el menú de usuario).
  - **I5**: añadidos tests unitarios de `defaultIdentityToUser`, `<StrictMode>` + `<Suspense>` oculto en `<Activity>`, opciones de `shell` y `axe-core` en `PanelLayout`, y aserciones Playwright de SSR breadcrumbs, cookie hostil y 404 sin `aria-current`.

#### Desviación WP1.4c (2026-12-04)
Endurecimiento de `packages/react/src/{ui,theme}` (I6, I7, I8 y nits de la revisión WP1.4). Verificado con `pnpm turbo build typecheck lint test --force` (25/25), `pnpm e2e` sobre `fila_test_wp14c` (API 32/32, nest 47/47, Playwright 17/17) y `/ui-kit` en `next dev` :3580 con el servidor en `TZ=Asia/Tokyo` y Chrome emulando `America/Managua` y `Asia/Tokyo` (sin errores ni avisos de consola ni de hidratación; el día pulsado es el valor y la etiqueta).
- **I6: fechas como días UTC (cambio incompatible)**. `DatePicker`/`DateRangePicker` usan `DateOnly` (`'YYYY-MM-DD'`, el modelo de `protocolDate()`) y `DateOnlyRange` (`{ from, to? }`), no `Date`/`DateRange`. Vacío = `null` (antes `undefined`). Etiqueta con `Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })`, memoizada, y locale por defecto **`en-US` fijo** (no el del runtime, que puede diferir entre servidor y navegador). `minDate`/`maxDate` por defecto y acotados a `MIN_DATE`/`MAX_DATE`; solo los límites explícitos limitan la navegación (0001–9999 haría un desplegable de 10 000 años). Helpers server-safe en `ui/date-only.ts`: `isDateOnly`, `fromDateOnly`, `toDateOnly`, `dateOnlyToUtc`, `createDateOnlyFormatter`. Tests en `America/Managua` y `Asia/Tokyo` (cambiando `process.env.TZ` en runtime y comprobando el offset), más SSR en una TZ + hidratación en otra. Un test equivalente sobre el código anterior falla en los tres casos (Managua muestra "Dec 3" para `2026-12-04`; Tokyo guarda `2026-12-09` al pulsar el 10; mismatch de hidratación). `/admin` (WP0.2) no usa los pickers; `/ui-kit` se actualizó.
- **N12**: el trigger acepta `ref` y `onBlur` (react-hook-form) y `DatePicker` acepta `name` (input oculto con `YYYY-MM-DD`).
- **I7: baseline del registry**. `packages/react/registry-baseline/` (fuera de `files`, no exportado): los 35 items `base-nova` en JSON y `manifest.json` (shadcn 4.24.1, 2026-12-04, item → módulos). Una descarga nueva coincide con el baseline, y `registry:local` muestra solo las ediciones ya documentadas, así que es el origen de WP1.4. `scripts/registry.mjs`: `registry:diff` (upstream: baseline → descarga nueva; exit 1 si cambió), `registry:local [item]` (baseline reescrito como `shadcn add` + Biome → `src/ui`) y `registry:update`. README: "Updating the primitives". Toda edición local lleva `// fila-ts:`. No excluí `src/ui` del lint de Biome (el `biome.json` raíz está fuera de la lane): el normalizador del script quita ese ruido. Un test falla si un primitivo no tiene item en el baseline o si aparece un marcador `cn-*` fuera de la allowlist (`cn-menu-*`, `cn-calendar-*`, `cn-toast`); por eso `cn-rtl-flip` pasa a `rtl:rotate-180`, como hace el CLI.
- **I8: tests**. Sheet móvil (diálogo con nombre, foco dentro, Escape y navegación lo cierran, el foco vuelve), `Ctrl/⌘+B` (alterna, `preventDefault`, listener retirado al desmontar), escritura de la cookie `fila_sidebar_state`, dropdown en modo iconos, teclado del combobox, hidratación de `SidebarMenuSkeleton`, y `built-output.test.ts`, que compila con tsdown en un directorio temporal (sin carrera con `turbo build`) y comprueba `"use client"` módulo a módulo y que un host que consume solo `dist/` obtiene por `@source` las mismas reglas de Tailwind que desde `src/`. Comprobé con mutaciones que fallan (sin `@source "./dist"`, tsdown en modo bundle, sin retirar el listener, sin cookie, `Math.random`). Añade `tailwindcss`, `@tailwindcss/node` y `@tailwindcss/oxide` 4.3.5 como devDependencies.
  - **No cubierto aquí**: la hidratación del shell completo y el dropdown de `AdminNav` (están en `layout/`, de WP1.3b). El dropdown en modo iconos se prueba con los primitivos, con el mismo patrón que `AdminNav`.
- **Nits**: N1 (el atajo se ignora en input/textarea/select/contenteditable y si `defaultPrevented`), N2 (props `mobileTitle`/`mobileDescription` en `Sidebar`, `label` en `SidebarTrigger`/`SidebarRail`, `triggerLabel`/`clearLabel` en `ComboboxInput`; falta que `AdminShellLabels` los pase, en WP1.3b) y N10 (ancho desde `useId`). **N11 no**: son `dependencies`, fuera de la lane.
- **Entorno**: Docker Desktop estaba parado y lo arranqué. Los puertos de Playwright están fijos en `playwright.config.ts` (3100/4100), así que `pnpm e2e` no usa los de la lane (3580/4580); estaban libres. Propuesta: que acepten `E2E_WEB_PORT`/`E2E_API_PORT`.
- **Para WP1.5/WP1.6**: el filtro `dateRange` y el campo `date` usan `DateOnly`/`DateOnlyRange` tal cual: el valor ya es lo que espera el protocolo (`between [from, to]`, días UTC enteros). Para leer del servidor, `isDateOnly(v) ? v : null`; nunca `new Date(v)` ni `toISOString()`.

### WP0.1 · Scaffold del monorepo (subtarea Opus en worktree, tras S1–S3; la revisa el orquestador)
- Raíz: pnpm workspace, Turborepo, `tsconfig.base.json` (TS 6, strict), Biome, vitest workspace, `packageManager`/`engines`, scripts `dev/build/typecheck/lint/test/e2e`.
- `packages/core`, `packages/nest`, `packages/react` vacíos pero compilando, con exports y build según los spikes.
- `apps/example-api`: Nest 12, Prisma 7, `docker-compose.yml` con Postgres 17 (BD `fila_dev` y `fila_test`). Schema: `User`, `Customer`, `Product`, `Order`, `OrderItem` (con enum de status). Seed realista con ~200 registros por tabla.
- `apps/example-web`: Next 16 (App Router), Tailwind 4, `shadcn init`, Refine core configurado, ruta `/admin`.
- **Aceptación**: `pnpm i && docker compose up -d && pnpm db:migrate && pnpm db:seed && pnpm dev` levanta API y web; `pnpm turbo build typecheck lint test` está en verde.

### WP0.2 · CRUD de customers a mano (Opus, worktree)
- Sin abstracciones. Un controlador Nest `customers` (list con search, sort y paginación, get, create, update, delete), validación zod y errores en formato Refine. En Next: página de lista con la DataTable de `refine-ui` y formularios create/edit con `@refinedev/react-hook-form`.
- **Aceptación**: flujo completo en el navegador; un email duplicado devuelve 422 y el error aparece bajo el campo; un test e2e de Playwright cubre list → create → edit → delete.
- **Por qué**: valida el stack real y deja un *golden path* que la Fase 1 generaliza. Se borra en WP1.7.

**Gate F0**: revisión (subtarea Opus nueva). Se actualiza PLAN.md con lo aprendido en los spikes.

## 6. Fase 1 — MVP "middle ground"

### Condiciones del gate F0 (2026-12-04) — obligatorias en Fase 1
Gate F0 **pasado con condiciones**; detalle en [`docs/reviews/F0-gate.md`](reviews/F0-gate.md). N5, N6 y N8 ya se corrigieron en `main`. El resto se resuelve en los contratos y paquetes genéricos, no parcheando el CRUD de WP0.2, que WP1.7 elimina:
- **WP1.0** debe cumplir las recomendaciones 1–10 de la revisión (§5):
  - semántica literal de `contains`/`startswith`/`endswith` (escape de `%`, `_` y `\`);
  - `ne`/`nin` con NULL decidido y documentado;
  - schemas de valor sin `\u0000` y con fechas en rango seguro para Postgres;
  - límites exportados como constantes;
  - error `{ statusCode, message, errors?, code? }` con `_form` reservado;
  - codec de id por resource, sin `z.coerce`;
  - `nullable` por campo en la whitelist;
  - pseudo-campo de búsqueda reservado;
  - `getUser` obligatorio, que falla cerrado (401);
  - `scope` aplicado a todas las operaciones;
  - `zod` como **peer** del core.
- **WP1.1**: la tabla de ataques de la recomendación 6 (incluye I1–I4 y N2).
- **WP1.2**: el filtro de errores normaliza *todas* las `HttpException` bajo el prefijo admin (N3); los mensajes de P2003 son genéricos.
- **WP1.3**:
  - sin reintentos en 4xx;
  - `credentials` y cabeceras configurables;
  - `getMany` (por `in` sobre el id) y `custom`;
  - modos de paginación según el contrato (N7);
  - `_form` y errores sin campo visibles (I7);
  - investigar el doble GET en dev (U1).
- **WP1.4**: `@base-ui/react` pasa a **peer** de `@fila-ts/react` (I9).
- **WP1.5**: estado de error en la tabla (no "sin resultados", I6); la selección se resetea al cambiar la query (I5).
- **WP1.6**: estado "no encontrado" en edit (N1); `_form` visible (I7).
- **Antes de publicar** (Fase 3): un `prepublishOnly` que exija pnpm (U2).

### WP1.0 · Contratos de `@fila-ts/core` (subtarea Opus xhigh en worktree; la revisa una subtarea Opus nueva antes de abrir las lanes)
La pieza más importante: todo lo demás depende de ella.
- **Protocolo de query**:
  - tipos `Filter` (subset de `CrudFilters` de Refine: `eq ne lt gt lte gte in nin contains ncontains startswith endswith between null nnull`, más `and`/`or`), `Sort`, `Pagination` y `ListQuery`;
  - schemas zod y `serializeListQuery`/`parseListQuery` (round-trip testeado);
  - formato de error `{ statusCode, message, errors }`.
- **Resource v0** (objeto plano, todavía sin DSL fluida): `defineResource(name, { schema, recordTitle, table: { columns, filters, defaultSort, searchable }, form: { fields }, relations })`. Tipos de columna (`text`, `badge`, `boolean`, `date`, `relation`), de filtro (`select`, `ternary`, `dateRange`) y de campo (`text`, `textarea`, `number`, `select`, `toggle`, `date`, `belongsTo`).
- **Derivación**: de un resource se obtiene la *whitelist* (campos filtrables, ordenables y buscables, operadores por tipo, relaciones permitidas) que usarán servidor y cliente.
- **Server v0**: tipo `defineResourceServer(resource, { model, scope?, hooks? })`.
- **Aceptación**: tests de tipos (`expectTypeOf`) y de runtime; inferencia correcta del tipo de registro desde el zod schema; cero dependencias salvo zod.
- Revisión (subtarea Opus nueva) antes de abrir las lanes.

#### Decisiones y desviaciones WP1.0 (2026-12-04)
Especificación normativa: [`docs/protocol.md`](protocol.md); API pública: [`packages/core/README.md`](../packages/core/README.md). Verificado con `pnpm turbo build typecheck lint test --force` y `pnpm e2e`.
- **Paquetes**:
  - `zod` es peer de `@fila-ts/core` (`^4.6.0`, dev fijado a 4.6.7); core no tiene otras dependencias.
  - Nuevo paquete privado **`apps/example-resources`** (`@fila-ts/example-resources`) con `customers`, `products` y `orders`. Sigue las convenciones de `packages/*` (imports `.ts`, tsdown, condiciones `@fila-ts/source`/`development`), porque Next lo compila desde la fuente. Sus tests derivan cada whitelist con metadata leída de `apps/example-api/prisma/schema.prisma` mediante un lector mínimo **solo de test**, que WP1.1 sustituye por la salida del generador. Su `turbo.json` añade ese archivo a los `inputs` de `test`.
  - Las dos apps dependen de él y lo importan en un test: example-api comprueba que el `customers` compartido valida igual que el schema de WP0.2; example-web, que las queries que envía hoy su data provider pasan `parseListQuery` con la whitelist derivada.
  - Contratos de servidor **solo de tipos** en `packages/nest/src/contracts.ts`, sin exportar todavía. WP1.2 sustituye con ellos el `FilaModuleOptions` provisional. Están verificados contra el cliente Prisma 7.10 real, tanto el plano como el de `$extends` (asignabilidad a `PrismaClientLike`/`PrismaDelegateLike` y los `@ts-expect-error` de scope, hooks y `getUser`), con un archivo temporal que no se commitea.
- **Resource v0**:
  - `schema` es el record JSON que devuelve la API, y sus claves son el `select`: nada más sale de la BD.
  - `input` es el payload de create y `update` se deriva con `deriveUpdateSchema(input)`: todas las claves opcionales y **sin defaults**. `.partial()` de zod conserva los `.default()` y un PATCH `{}` reseteaba campos. Si `input` tiene refinements a nivel de objeto, hay que declarar `update` explícitamente (zod no puede hacer `partial` de un objeto refinado).
  - Columnas `text badge boolean date datetime number money`. La columna "relation" de PLAN es cualquier columna con `field: 'relation.campo'`.
  - Filtros `select ternary dateRange text`. Fields `text email textarea number select toggle date belongsTo`.
  - Las referencias a campos se comprueban en tipos (`NoInfer`, paths `relation.campo` como template literals) y, al definir, en runtime.
- **Whitelist**:
  - Declarar un filtro hace el campo filtrable con *todos* los operadores de su tipo: el tipo de filtro es UI, no seguridad.
  - `id` siempre es filtrable (`getMany`).
  - Los tipos los da zod (más `decimalString()` mediante un registry), y la metadata decide nulabilidad, tipo numérico y valores de enum.
  - Un path a través de una relación opcional es nullable.
  - Sin metadata la derivación vale para el cliente; el servidor siempre la pasa.
- **Protocolo**:
  - Operadores negativos (`ne`, `nin`, `ncontains`) incluyen `NULL`.
  - `eq`/`ne` de strings también se escapan (Prisma compila el `equals` insensible como `ILIKE`); `in`/`nin` no.
  - Los valores de filtro aceptan sus formas string canónicas, por el round-trip por la URL de Refine.
  - Un id de ruta mal formado → 404.
  - Pseudo-campo de búsqueda `$search` (sustituye a `q`), y la búsqueda parte en términos (AND de ORs), como Filament.
  - Parámetros vacíos = ausentes; repetidos o desconocidos → 400.
  - Sort duplicado → 400; el servidor añade siempre `id` como desempate.
- **Paginación (N7)**: no hay modo "sin paginar". Los modos `off`/`client` de Refine piden `perPage=MAX_PER_PAGE` y fallan de forma visible si `total` es mayor.
- **Options**: `GET /:resource/options/:relation?search=|ids=` (por relación, no por campo). `ids` resuelve etiquetas para el form de edición y para los filtros que vienen de la URL. Aplica el scope del destino.
- **Servidor**:
  - `getUser` es obligatorio y falla cerrado (401), sin modo público.
  - `scope` es un `where` que se combina con AND en todas las operaciones. En create/update se comprueba también el registro escrito (403), y las FK se validan contra el scope del destino (422).
  - `metadata` y `resources` son *extras* estáticos del módulo.
- **Descartado**:
  - DSL fluida ya (Fase 3).
  - Derivar `update` con `.partial()` (resetea defaults).
  - `z.coerce` para ids.
  - `q` como pseudo-campo (puede chocar con un campo real).
  - Un modo "todos los registros" (rompe los límites).
  - Leer la metadata del cliente Prisma en runtime (S1: no es suficiente).
  - Que `getUser` sea opcional.
  - Parsear `schema.prisma` en producción: el lector es solo de test.

#### Revisión WP1.0 (2026-12-04) — listo con condiciones
Detalle en [`docs/reviews/WP1.0.md`](reviews/WP1.0.md). **Toda lane DEBE leer §7 (recomendaciones por pregunta abierta) y §9 (qué debe respetar cada lane).**
- **Resuelto en `main` antes de abrir las lanes**:
  - B1: `defaultSort` hace el campo ordenable.
  - B2: `deriveUpdateSchema` rechaza defaults anidados y `defineResource` exige que `update.parse({})` dé `{}` (`updateSchemaResets`).
  - I2: `id` nunca en `update`; solo en `input` si es una PK natural sin default.
  - I4: los filtros `decimal` se normalizan a **string canónico** con `protocolDecimal()`, y el compiler los pasa tal cual a Prisma.
  - I6: las lecturas por relación aplican **solo el scope del padre** (protocol.md §11.2).
- **Asignado a lanes** (obligatorio en sus briefs):
  - **WP1.2**: I3 (`ctx.tx` en los hooks, con `afterSave`/`afterDelete` dentro de la transacción) y el tipado del usuario/cliente (§7.3, `FilaRegister`).
  - **WP1.2**: I5. `parseOptionsQuery`/`serializeOptionsQuery` en core, `ids` sin conflicto con `,` y límite de `ids` = `MAX_IN_VALUES`. Va en un commit de core que WP1.6 consume.
  - **Antes de WP1.7** (preferiblemente en WP1.2): I1. `belongsTo` tipado por el schema del destino para relaciones cíclicas.
  - Nits: cuando se toque el archivo.

#### Desviación WP1.3 (2026-12-04)
Data provider, `FilaPanel` y routing en `@fila-ts/react`; API pública en [`packages/react/README.md`](../packages/react/README.md) ("Data provider / Panel"). Verificado con `pnpm turbo build typecheck lint test --force`, `pnpm e2e` (32 tests de API + 17 de Playwright, 6 de ellos de `/panel`) y en `next dev`.
- **U1 (doble GET en dev), resuelto**: Refine 5 pasa la señal de React Query como `meta.signal` (hace spread del contexto), no como `meta.queryContext.signal`, que es lo que declara su tipo `MetaQuery`. Refine lee la señal, así que React Query trata la query como cancelable: en el doble montaje de StrictMode la "cancela" y vuelve a pedirla, pero la primera petición seguía viva. Ahora el provider pasa la señal a `fetch` y la primera petición se aborta (`net::ERR_ABORTED`, solo en dev). En producción hay una sola petición (lo comprueba el e2e). El `QueryClient` no era la causa: hay uno solo por panel.
- **`QueryClient`**: `FilaPanel` crea una instancia (`createFilaQueryClient`, sin reintentos en 4xx) en `useState` y se la pasa a Refine. Los tipos de Refine resuelven los `.d.ts` CJS de react-query y el paquete los ESM (TS ve dos clases `QueryClient`), así que hay un cast interno. En runtime el bundler carga una sola clase y Refine usa la instancia (verificado en el navegador).
- **`next/link`**: el paquete no lo importa. Con `moduleResolution: nodenext`, `next` (sin `exports`) no resuelve `next/link` sin extensión. Los enlaces usan el `Link` de Refine (`PanelLink`), que delega en el router provider de Next.
- **`@fila-ts/core` es peer** de `@fila-ts/react` (y dev dependency): los resources del host y el paquete deben compartir instancia (registry de zod de `decimalString`, `instanceof`).
- **Not found**: una ruta desconocida o un id mal formado (según el codec del resource, sin llamar a la API) renderiza la vista `notFound` dentro del panel con HTTP 200. No se usa `notFound()` de Next porque los resources solo existen en el cliente.
- **Errores del provider**: los cuerpos que no son del protocolo (HTML de un proxy) se convierten en un mensaje genérico por status. Los errores de cliente llevan `statusCode: 0` y un `code` propio (`network`, `invalid_response`, `too_many_records`, `invalid_request`). Un operador de filtro fuera del protocolo se rechaza sin enviar la petición.
- **`custom`**: solo admite URLs relativas a `apiUrl` o absolutas dentro de él, porque las cabeceras pueden llevar credenciales. Los arrays del `query` se unen con `,` (`?ids=1,2,3`, §10.4); `relationOptionsParams` pasará a usar el `serializeOptionsQuery` de core cuando WP1.2 lo añada (I5).
- **Guards de los e2e**: `playwright-seed.ts` y los `*.e2e-spec.ts` de example-api aceptan también `fila_test_<sufijo>`, porque las lanes en paralelo usan cada una su copia (`fila_test_wp13`). Siguen rechazando cualquier otra BD. Está fuera de las rutas de la lane, pero sin ese cambio `pnpm e2e` no puede correr contra la BD asignada.
- **Demo**: `apps/example-web/src/app/panel` (`FilaPanel basePath="/panel"` + `exampleResources`). products/orders no tienen API hasta WP1.2: su lista muestra un estado de error (404), no una tabla vacía.
- **Para WP1.5/1.6**: registrar las vistas en `packages/react/src/panel/default-views.ts`. Las vistas reciben `{ resource }` o `{ resource, id }` (id ya parseado); deben pasar `resource.name` e `id` explícitos a los hooks de Refine (`useTable`, `useForm`), nunca `useResourceParams()`. Hooks disponibles: `useFilaPanel`, `useFilaResource`, `useFilaUrls`, `useFilaRoute`; errores con `getFormErrors`/`isFilaHttpError`; options con `fetchRelationOptions`/`relationOptionsParams`.
- **Revisión WP1.3** (`docs/reviews/wp1.3.md`, en `review/wp1.3`). Arreglado antes del merge:
  - **B1**: el provider ya no lee `meta.headers`. Refine 5 rellena `meta` con el query string de la página, así que `?headers[authorization]=…` en un enlace fijaba las cabeceras de la API. Las cabeceras por llamada solo llegan por `options.headers` o por `custom({ headers })` desde código.
  - **I1**: `resolveCustomUrl` comprueba la URL ya resuelta (mismo origen y path bajo el de `apiUrl` tras normalizar `.`/`..`/`%2e`, sin `\`). Antes, con `apiUrl` `''` o `'/'` dejaba pasar `//otro-host`, y con cualquier `apiUrl` dejaba salir con `../`.
- **Pendiente de la revisión, asignado a las siguientes lanes**:
  - **I2 → WP1.5**: `ResourceTable` debe acotar su `pageSize` a `MAX_PER_PAGE`. Hoy `?pageSize=500` muestra 100 de 200 filas sin paginación.
  - **I3 → WP1.3c (resuelto)**: acotado en el cliente (ver "Desviación WP1.3c").
  - **I4 → WP1.3c (resuelto)**: `relationOptionsParams({ ids: [] })` devuelve `null` y `search` se acota en code points sin NUL (ver "Desviación WP1.3c").
  - **I5 → WP1.3c (MSW hecho) / WP1.5–WP1.6 (Refine montado)**: tests con MSW en WP1.3c; los tests con `<Refine>` montado contra la API real quedan para WP1.5/WP1.6.
  - Nits N1–N12: N1–N6, N7 (doc) y N9 resueltos en WP1.3c; N8, N10, N11 y N12 fuera de `src/data/**`.

#### Desviación WP1.3c (2026-12-04)
Endurecimiento del data provider en `@fila-ts/react` (`src/data/**`): resuelve I3, I4, parte de I5 (MSW) y los nits de datos de la revisión WP1.3.
- **I3 (acotado en cliente y avisos dev)**:
  - `toSort` elimina campos inválidos, campos no ordenables (cuando se pasan `resources`), duplicados y sorters por encima de `MAX_SORTERS` (los primeros ganan).
  - `toListQuery` / `boundSearch` quitan `\u0000` de `$search`, truncan por **code points Unicode** (`MAX_STRING_LENGTH`, alineado con `protocolString()` en Zod 4) en vez de unidades UTF-16, y omiten `$search` si el resource no tiene `table.search`.
  - `toFilters` descarta condiciones sin `field` string no vacío (en raíz y dentro de grupos `and`/`or`) y `$search` anidado dentro de grupos lógicos; los operadores fuera del protocolo siguen lanzando `invalid_request`.
  - `validateQueries` pasa a ser `true` por defecto cuando `NODE_ENV === 'development'` (y `false` en test/prod salvo que se active), deduplicando cada aviso con `console.warn` **una sola vez** por clave y provider.
  - Test estilo propiedad (`list-query.property.test.ts`): generador determinista con semilla propia (Mulberry32, sin nuevas dependencias) de 250 combinaciones aleatorias de `getList` sobre 3 resources (con relaciones, `splitSearchTerms: false` y sin búsqueda), verificando que toda URL generada pasa `parseListQuery`.
- **I4 (`relationOptionsParams`)**:
  - `relationOptionsParams({ ids: [] })` devuelve `null` (`RelationOptionsParams | null`) en vez de `{ query: { ids: '' } }`, obligando en tipos a no disparar la petición. En Refine 5, `useCustom` lee `config.query` y `queryOptions.enabled` (no `query`/`enabled` en raíz), así que WP1.6 debe pasar `url: params?.url ?? ''`, `config: params ? { query: params.query } : undefined` y `queryOptions: { enabled: params !== null }` (documentado en `packages/react/README.md` y comprobado en tipos con `UseCustomProps`).
  - `search` quita `\u0000` y se recorta a `MAX_STRING_LENGTH` code points (compartido con `boundSearch`). `fetchRelationOptions` sigue devolviendo `[]` sin llamadas y rechaza `ids` + `search` incluso cuando `ids` es `[]`.
- **I5 (tests MSW)**:
  - Se añade `msw@3.0.8` como `devDependency` de `@fila-ts/react` (`data-provider.msw.test.ts`, `onUnhandledFrame: 'error'`), probando todos los métodos (`getList`, `getOne`, `getMany`, `create`, `update`, `deleteOne`, `deleteMany`, `custom`, `relationOptions` y mapeo de errores/red/abort) a través del `fetch` global real (`Request`/`Response`). Se mantienen los tests existentes con `fetch` falso.
  - **Queda para WP1.5/WP1.6**: los tests con `<Refine>` / `FilaPanel` montado contra la API real (invalidación de caché, `useMeta`, `meta.signal` en React Query, forms y tablas completos).
- **Nits de `src/data/**` resueltos**: N1 (`headers()` que lanza se envuelve en `FilaHttpError`, preservando `FilaHttpError` y `AbortError`), N2 (concurrencia máxima de `getMany` = `GET_MANY_MAX_CONCURRENCY = 4`), N3 (rechazar segmentos `''`, `.`, `..` en URLs del provider y de `relationOptionsParams`), N4 (rechazar `GET`/`HEAD` con body como `invalid_request` antes de `fetch`), N5 (fallo de lectura de cuerpo en 2xx → `network` reintentable; en non-2xx conserva el status HTTP), N6 (canonizar ids en `getMany` con `resource.id.filterSchema`, p. ej. UUID en mayúsculas), N7 (documentado en JSDoc y README), N9 (`deleteMany` devuelve `{ data, count }`, tipado en `FilaDeleteManyResponse`).
- **Propuesta para `@fila-ts/core`** (no tocado en esta lane): que `stringId()` rechace `.` y `..` directamente en core (WP1.3 review N3).

#### Desviación WP1.1 (2026-12-04)
Generador de metadata + query compiler en `@fila-ts/nest` (README del paquete). Verificado con `pnpm turbo build typecheck lint test --force`, `pnpm test:e2e` de `packages/nest` (47 tests contra Postgres) y `pnpm e2e` sobre `fila_test_wp11`.
- **El compiler necesita la metadata**: `createListQueryCompiler(whitelist, metadata)` y `compileListQuery(parsed, whitelist, { metadata, scope? })` (el brief decía `options?`). Verificado contra Postgres: Prisma **rechaza** `null` en columnas requeridas y `is: null` en relaciones requeridas, y `NOT` sobre una relación (LEFT JOIN) pierde los NULL por la lógica trivalente. `WhitelistField.nullable` mezcla "relación opcional" y "atributo nullable", así que el compiler los separa con la metadata y emite solo las ramas NULL que existen. Se crea una vez por resource y valida whitelist ↔ metadata al arrancar.
- **Salida del compiler**: `{ findMany: { where, orderBy, skip, take, select }, count: { where } }`. `getMany` no necesita nada propio (lista con `id in`).
- **`MAX_DATE`**: el fin del día `9999-12-31` (año 10000) no cabe en ISO; `lte`/`between`/`eq` hasta ese día usan `≤ 9999-12-31T23:59:59.999Z` y `gt` usa `> …999Z`.
- **Serialización**: `@db.Date` → `YYYY-MM-DD` (lo que espera un `z.iso.date()` del record); protocol.md §2 solo dice "DateTime → ISO". Propuesta: precisarlo en §2.
- **Generador**: bin `fila-prisma-generator` = `bin/fila-prisma-generator.js` (commiteado, para que pnpm enlace el bin antes del build) que carga `dist/prisma-generator.js`. `example-api#generate` depende de `@fila-ts/nest#build` (`apps/example-api/turbo.json`). Nombres de constraint: `map:` o la convención de Prisma para Postgres (truncado a 63 bytes, verificado con `migrate diff`); el DMMF **no** expone `@relation(map:)`, así que esas FKs salen con su nombre por defecto (solo afecta a P2003, que es un 409 genérico).
- **Lector de `schema.prisma`**: se mantiene (su uso está en `resources.test.ts`, fuera de las rutas de la lane) y `apps/example-resources/src/test/generated-metadata.test.ts` comprueba que la salida del generador es estructuralmente igual y que las 3 whitelists derivan sin issues. `example-resources#test` depende de `example-api#generate`. Propuesta: que `resources.test.ts` use la salida del generador y borrar el lector.
- **Integración**: suite en `packages/nest` (`test:e2e`, config en `src/query/integration/`), con el schema del ejemplo + `extra.prisma` (relación opcional, relación requerida con atributo nullable, `@db.Date`, BigInt, Float, Decimal(30,10), enum/boolean nullables) en su propio schema de Postgres `fila_nest_it` de `TEST_DATABASE_URL`; el cliente y la metadata se generan con la fuente del generador (Node type stripping). `packages/nest` tiene `@fila-ts/example-resources`, `prisma`, `@prisma/client`, `@prisma/adapter-pg` y `pg` como devDependencies.
- **e2e de las apps con una BD de lane**: los guards `/\/fila_test(\?|$)/` de `apps/example-api/test/*` rechazan `fila_test_wp11`; para verificar se relajaron solo en local durante la ejecución (sin commitear). Propuesta: aceptar `fila_test_*` en esos guards.
- **Revisión WP1.1** (`docs/reviews/wp1.1.md`, en `review/wp1.1`). Arreglado antes del merge:
  - **B1**: el scope ya no puede abrirse. `assertWhere` (exportado) rechaza `undefined` a cualquier profundidad, Promises, instancias de clase, funciones y claves símbolo; `list()` lo aplica al `scope` y `andWhere()` a cada fragmento. Antes, `{ tenantId: user.tenantId }` sin tenant devolvía todas las filas.
  - **I2**: `checkString` usa el mismo `protocolString` que `parseListQuery` (cuenta code points), así 128 emoji ya no pasan el parser para luego dar 500 en el compiler.
- **Decisiones de contrato** (de la revisión): el compiler recibe `metadata` (aceptado); `optional` en `WhitelistRelation` (rechazado por ahora: sería una segunda fuente de verdad); `@db.Date` como `YYYY-MM-DD` (aceptado; falta añadirlo a protocol.md §2); el lector de `schema.prisma` de tests se queda hasta WP1.2/WP1.7.
- **Pendiente de la revisión, asignado a WP1.2**:
  - **I1**: helper `uniqueWhere(scope, id)` → `{ id, AND: [scope] }` para `update`/`delete` (Prisma rechaza `andWhere` ahí y daría 500); P2025 → 404 fuera del scope.
  - **I3**: rechazar al arrancar los campos `String @db.Uuid`/`@db.Time` con operadores de texto (hoy dan 500 en runtime), mirando `nativeType`.
  - **I4**: validar `select` contra la metadata aunque la whitelist se derive sin ella.
  - **I5**: mapear P2000, P2007, P2011 y P2020 a 422 `_form`, y P2034 a 409.
  - **I6**: ampliar la integración: `@map`/`@@map`/`@@unique(map:)`, scope relacional con un grupo `or`, ids uuid y string.
  - **I7**: `compileOptionsQuery` para `options/:relation` y errores de arranque con un formato único (`ResourceDefinitionError`).
  - Nits: ver la revisión.

#### Desviación WP1.2 (2026-12-04)
`FilaModule` en `@fila-ts/nest`; API en [`packages/nest/README.md`](../packages/nest/README.md) ("FilaModule"). La lane se movió de máquina a mitad: el código y los tests son de la primera, el README, esta nota y la verificación final de la segunda. Verificado con `pnpm turbo build typecheck lint test --force` (25 tareas; core 462, nest 268, react 127, example-api 73, example-resources 26, example-web 11 tests), la integración de `packages/nest` (66 tests contra Postgres), los e2e de example-api (100, de ellos 32 de customers) y Playwright (17/17), todo sobre `fila_test_wp12` y los puertos 3570/4570.
- **Opciones** (el brief decía `forRoot({ prisma, resources, metadata, getUser?, basePath? })`): `path` en lugar de `basePath` (por defecto `'admin'`, `''` = raíz del prefijo global); `getUser` **obligatorio** (como ya decía protocol §11.1); además `forRootAsync`, `isGlobal` y `transaction` (`{ maxWait?, timeout? }`). Con `ConfigurableModuleBuilder`, `resources`/`metadata`/`path`/`isGlobal` son *extras* estáticos (también en `forRootAsync`) porque los controladores y las whitelists se construyen al definir el módulo; `prisma`/`getUser`/`transaction` pueden venir de la factory. protocol §11.4 actualizado.
- **`getUser`**: `null`/`undefined` → 401 antes de parsear o tocar la BD. Si **lanza**, el error se propaga (una `HttpException` conserva su status; lo demás es 500), no se convierte en 401. Lo comprueba `FilaGuard`, que también da 415 a un cuerpo que no es JSON.
- **Un controlador generado por resource** (spike S2 §6, opción b): `<Pascal>FilaController`, con la metadata `FILA_RESOURCE`. `defineResourceServer(r, { controller: false })` registra un resource sin rutas que sigue siendo destino de `belongsTo` (su scope filtra options y FKs). Todo destino de `belongsTo` debe estar registrado y ser el mismo objeto que apunta la relación, o no arranca.
- **Arranque**: `forRoot`/`forRootAsync` lanzan un único `ResourceDefinitionError` con todos los problemas (módulo, cada resource, relaciones, whitelist ↔ metadata del compiler y del serializer). Lo que depende de la factory (delegates de `prisma`, `$transaction`, `getUser`) se comprueba en `onModuleInit`, con el mismo error.
- **Validación**: `FilaValidationPipe` extiende el `StandardSchemaValidationPipe` de Nest 12 (sin `nestjs-zod`): cuerpo → 422 por campo (NUL → 422 en su path); query/params → 400. En los controladores generados solo valida cuerpos: el id de ruta se parsea con el codec (mal formado → **404**, protocol §8) y el query lo validan `parseListQuery`/`parseOptionsQuery` (400 `invalid_query`). El 400 `bad_request` queda para JSON mal formado y pipes en controladores a mano.
- **Filtro de errores**: `FilaExceptionFilter` en cada controlador generado y, opcional, global (`APP_FILTER` con `useExisting`) para rutas desconocidas, JSON mal formado y 413 bajo el prefijo admin; el resto de la app sigue con el manejo por defecto de Nest. Como el prefijo global no es inyectable, reconoce el prefijo con una regex sobre la ruta. `QueryCompileError`, Prisma desconocido y errores inesperados → 500 genérico, solo al log.
- **FKs**: antes de escribir, cada clave de un `belongsTo` del cuerpo se busca dentro del scope del **destino** en la misma transacción → 422 en la clave (`customerId: ['The selected customer does not exist']`). Por eso P2003 en create/update solo ocurre en una carrera; el 409 de P2003 es el de borrar un registro en uso (delete y bulk, todo o nada).
- **Escrituras**: una transacción interactiva por escritura; create/update escriben con `select: { id }` y releen el registro dentro del scope (fuera → rollback y 403 `forbidden`); update/delete usan `uniqueWhere` (fuera del scope → P2025 → 404). `list` hace `findMany` + `count` en una transacción `RepeatableRead` (revisión WP1.1 N1).
- **Hooks**: además de `beforeCreate`/`beforeUpdate`/`afterSave` del brief están `beforeDelete`/`afterDelete` (contratos WP1.0). Todos dentro de la transacción con `tx` en el contexto; lanzar revierte todo, también lo escrito con `tx`. Los `before*` de escritura deben devolver un objeto (si no, 500). El bulk delete carga los registros y ejecuta los hooks por registro solo si el resource tiene hooks de delete.
- **Options** (c0a8b7a, protocol §10.4): `?ids=` es **un parámetro por id** (la coma no separa; ids `string` pueden contenerla), hasta `MAX_IN_VALUES` (100) y sin el tope `MAX_OPTIONS` (que solo aplica a la búsqueda); forma canónica del codec (`01` → 400 en `ids.<n>`). Errores → 400 `invalid_query`; relación desconocida → 404; título vacío → label `#<id>`. `parseOptionsQuery`/`serializeOptionsQuery` en core.
- **Errores de Prisma** (revisión WP1.1 I5): P2000/P2007/P2011/P2020 → 422 `validation` en `_form` con mensaje genérico (el adapter no da la columna); P2034 → 409.
- **Revisiones anteriores cerradas aquí**: WP1.1 I1 (`uniqueWhere`), I3 (`String @db.Uuid/@db.Inet` filtrado o buscado y `DateTime @db.Time` filtrado fallan al arrancar), I4 (`select` contra la metadata), I5, I6 (fixture Workshop/Gadget/Country: `@map`, `@@map`, `@@unique(map:)`, ids uuid y string natural, scope relacional con `or`), I7 (`compileOptionsQuery` + `ResourceDefinitionError` único); WP1.0 I1 (`belongsTo<typeof schema>((): AnyResource => …)` para relaciones cíclicas, tipo `SchemaTarget`) e I5 (query de options compartido).
- **`FilaRegister`**: el host tipa una vez `user` y `tx` por module augmentation (`apps/example-api/src/fila/fila.config.ts`).
- **example-api**: products y orders salen de `FilaModule`; `customers` sigue con su controlador de WP0.2 en `/api/admin/customers` y se registra con `controller: false` porque es destino de orders. Filtros globales: `FilaExceptionFilter` y después `PrismaExceptionFilter` (gana para los errores de Prisma del controlador a mano). El demo usa `getUser: () => DEMO_USER` (panel abierto a propósito). `/api/health` devuelve `fila.path`.
- **Verificación en lane**: `apps/example-web/playwright.config.ts` fija 3100/4100; se usó un `playwright.lane.config.ts` local (sin commitear) que cambia los puertos. Turbo no filtra nada que importe: las URLs de BD se leen de `apps/example-api/.env` y los `webServer` de Playwright pasan su `env` directamente.
- **Para WP1.5**: endpoints y cuerpos en el README. Los 400 del list traen `errors` por parámetro/path (`sort`, `filters.0.field`, `perPage`). Bulk delete → 200 `{ count }`; los ids fuera del scope o inexistentes no cuentan (el `count` puede ser menor que la selección) y un registro en uso → 409 sin borrar ninguno.
- **Para WP1.6**: **`relationOptionsParams` de `@fila-ts/react` está roto contra este servidor**: une los ids con coma (`?ids=1,2`, 400 en `ids.0` con más de un id) y los trocea por `MAX_OPTIONS`; además `custom()` del data provider convierte los arrays del query en `a,b`. Debe usar `serializeOptionsQuery` de core (y `custom` aceptar parámetros repetidos o un `URLSearchParams`); junto con la I4 de la revisión WP1.3. Errores que el form debe pintar: 422 por path del campo, la FK bajo la clave foránea (`customerId`), no bajo el nombre de la relación; `unique` bajo cada campo del constraint; `_form` para cuerpos que no son objeto y errores de datos de la BD; 403 `forbidden` si la escritura saca el registro del scope. `PATCH` es parcial (`resource.update`).
- **Para WP1.7**: pasar `customers` a `FilaModule` = quitar `controller: false` y borrar `CustomersModule`, `PrismaExceptionFilter` y `SchemaValidationPipe` globales si ya no los usa nadie; adaptar `customers.e2e-spec.ts` (32 tests) a lo que diga el controlador generado (el test de scope ya demuestra que sin `controller: false` se genera). Sustituir `DEMO_USER` por autenticación real cuando exista.
- **Propuesta fuera de las rutas**: que `apps/example-web/playwright.config.ts` lea los puertos de variables (`E2E_WEB_PORT`/`E2E_API_PORT`) para que las lanes no necesiten un config local.

#### Desviación WP1.5 (2026-12-05)
`ResourceTable` en `@fila-ts/react` (`src/table/**`), registrado como vista `list` por defecto; API en [`packages/react/README.md`](../packages/react/README.md) ("ResourceTable"). Verificado con `pnpm turbo build typecheck lint test --force` (25 tareas; react 320 tests, 21 nuevos), la integración de `packages/nest` (68) y los e2e de example-api (110) sobre `fila_test_wp15`, Playwright 32/32 (11 nuevos en `e2e/resource-table.spec.ts`) en 4610/3610, y en `next dev` (consola sin errores ni avisos de hidratación, light/dark, 390 px).
- **Estado en URL con el formato del protocolo, no el de Refine**: `?page&perPage&sort&search&filters` (§4), sin valores por defecto, validado parte a parte con `parseListQuery` y la whitelist del cliente (lo inválido vuelve a su default en vez de un 400; `perPage` se acota a `MAX_PER_PAGE`, **I2**; los filtros que no produce ningún filtro declarado se descartan) y reescrito a su forma canónica. `useTable` va con `syncWithLocation: false` porque el router de Next de Refine serializa con `encode: false` (un `&` o `#` en la búsqueda rompe la URL) y navega en cada cambio. Se escribe con `history.replaceState` (integrado en el router de Next: sin ida al servidor ni remount; el foco del buscador se mantiene) y solo si el pathname es el de la lista; los demás parámetros se conservan. Una URL nueva que no escribió la tabla (link del sidebar, navegación) se aplica al estado; se ignora la que el router aún reporta pero ya no es la del navegador (tecleo rápido).
- **`meta` de Refine**: `useMeta` mete todos los parámetros de la página en `meta`, que forma parte de la query key; la tabla pasa `meta` con sus parámetros a `undefined`. El e2e comprueba una sola petición por cambio.
- **Filtros**: `null`/`nnull` llevan un `value: true` ficticio porque `setFilters` de Refine descarta condiciones sin valor (el protocolo ignora el valor, §5.2). `dateRange` usa `DateOnlyRange` tal cual (`{ from }` = extremo abierto); desde la URL solo acepta días (`isDateOnly`), nunca instantes ni rangos al revés. Las opciones de `select` con `relation` se piden con `custom` + `serializeOptionsQuery` de core (un `ids` por id), no con `relationOptionsParams`/`fetchRelationOptions` de `src/data`, que siguen uniendo ids con coma (pendiente de WP1.6, nota de WP1.2).
- **Selección (I5)**: ligada a la clave del query; cualquier cambio de página, tamaño, orden, búsqueda o filtros la descarta (volver a la página anterior no la recupera). También tras borrar.
- **Errores (I6)**: `ErrorState` con el mensaje de la API y "Try again", distinto de "No … yet" (sin registros) y "No … found" (sin coincidencias, con "Reset filters"). 409 en delete y bulk → toast "in use" (bulk: "Nothing was deleted"); el `count` del bulk se muestra y puede ser menor que la selección.
- **Botón "New …" en el `PageHeader` de la vista, no en `<FilaPageHeaderActions>`**: es una acción propia de la página (Filament `getHeaderActions()`), como dice la nota de WP1.3b; la barra superior queda libre. Una vista que quiera la barra puede usar `header` o `<FilaPageHeaderActions>`.
- **Colores de badge**: gray/primary/danger usan los tokens del host; info/success/warning no tienen token en shadcn y usan tintes de Tailwind (contraste AA en ambos temas, axe sin violaciones en Playwright light/dark).
- **`panel.spec.ts`**: actualizado a la nueva lista (texto de paginación, "Next page", la petición inicial ya no lleva `sort` porque el orden por defecto lo aplica el servidor, y products/orders pueden estar vacíos en `fila_test`).
- **e2e**: el spec crea sus propios products/customers/orders por la API con un token por ejecución y los borra al final (el seed de Playwright no toca products). Lee el puerto de la API de `E2E_API_PORT` (por defecto 4100). Corre en `timezoneId: 'UTC'` para que "hoy" del calendario sea el día UTC de los registros nuevos.
- **Propuestas fuera de las rutas**: (1) `relationOptionsParams`/`fetchRelationOptions` y `custom` deben usar `serializeOptionsQuery` (ids repetidos), como ya pidió WP1.2; la tabla ya no depende de ello. (2) `playwright.config.ts` debería leer `E2E_API_PORT`/`E2E_WEB_PORT` (el spec nuevo ya lee el primero). (3) `next dev`/`next build` con `NEXT_DIST_DIR` distinto reescriben `apps/example-web/tsconfig.json` (`include` de `<dist>/types`): convendría incluir un patrón `.next*/types/**/*.ts` para que las lanes no lo ensucien.
- **Para WP1.7/Fase 2**: relation managers pueden reutilizar `useResourceTable` + `ColumnCell`; las acciones custom (WP2.2) entran en la columna `$actions` y en `BulkActionsBar`.

#### Desviación WP1.6 (2026-12-05)
`ResourceForm` (`ResourceCreateView`/`ResourceEditView` en `defaultViews`) y alineación del cliente de `options/:relation` en `@fila-ts/react`; API en [`packages/react/README.md`](../packages/react/README.md) ("ResourceForm" y "Data provider / Panel"). Verificado con `pnpm turbo build typecheck lint test --force`, e2e de `@fila-ts/nest` (68/68), e2e de `@fila-ts/example-api` (110/110), Playwright (25/25, incluidos 4 nuevos en `e2e/resource-form.spec.ts`) sobre `fila_test_wp16` (Postgres nativo `:5432`, puertos 4620/3620), y `next dev` (desktop/móvil × light/dark, sin errores de consola ni avisos de hidratación ni desbordamiento horizontal).
- **Cliente de `options/:relation` y `custom()` (WP1.2 + WP1.3c I1 + N4)**:
  - `toSearchParams` emite parámetros repetidos para arrays (`?ids=1&ids=2`, `?tags=a&tags=b`) y copia `URLSearchParams` tal cual; `custom()` concatena con `&` si `url` ya trae query.
  - `relationOptionsParams` usa `serializeOptionsQuery` de core, sube el tope por petición de `MAX_OPTIONS` a `MAX_IN_VALUES` (100), rechaza ids vacíos (`''`), y acota `search` a `MAX_SEARCH_TERMS` mediante `boundSearch(search, splitTerms)` (por defecto `true`; `BelongsToFieldControl` pasa `target.table.splitSearchTerms`). Devuelve un objeto plano `{ search } | { ids: string[] }` (en lugar de `URLSearchParams`) para que TanStack Query calcule `queryKey` distintos en `useCustom`.
  - `fetchRelationOptions` trocea por `MAX_IN_VALUES` manteniendo orden y deduplicando.
  - Test de contrato HTTP vivo (`packages/react/src/data/fila-module.contract.test.ts`): levanta un `FilaModule.forRoot` real en Express (con delegate en memoria, sin Postgres) y comprueba `ids` repetidos, comas en `stringId`, troceo `> MAX_IN_VALUES`, `splitSearchTerms` `true`/`false` con 10 términos, `URLSearchParams` en `custom()`, `PATCH` parcial, 404, 422 FK/unique y 403 `forbidden`. Nota técnica: importa `@fila-ts/nest` dinámicamente para que `tsc` de `packages/react` (sin `experimentalDecorators`) no compile los decoradores de parámetros del fuente de `@fila-ts/nest` vía `@fila-ts/source`.
- **`ResourceForm` (`packages/react/src/form/**`)**:
  - `@hookform/resolvers` añadido como peer (`^7.0.0`) y devDependency (`7.0.10`) de `@fila-ts/react`.
  - Validación con `zodResolver(resource.input)` en `create` y `zodResolver(resource.update)` en `edit`; el `PATCH` de `edit` envía solo las claves sucias presentes en `resource.update` (`pickDirtyPatch`). Campos no actualizables (p. ej. PK natural `id`) quedan deshabilitados en `edit`.
  - Campos `number` con `decimalString()` (`describeZodField` → `numberKind: 'decimal'`) usan `<Input type="text" inputMode="decimal">` y conservan la cadena sin redondeo float (p. ej. `products.price`, `orders.total`); `int`/`float` usan `type="number"`.
  - Etiqueta por defecto de `belongsTo`: deriva de `fieldLabel(field.relation)` (`"Customer"`) en vez del nombre de la FK (`customerId` → `"Customer id"`). `BelongsToFieldControl` desactiva el filtrado cliente de Base UI (`filter={null}`) cuando `searchable` está activo para que búsquedas por campos que no son el label (p. ej. `email`) se muestren tal cual; resuelve etiquetas iniciales con `?ids=` (y usa la relación embebida del record como vista previa inmediata).
  - Errores del servidor: `disableServerSideValidation: true` en Refine `useForm` (que descartaba claves ausentes en `_variables`, como `_form` o constraints compuestos) y mapeo explícito con `getFormErrors(error, fieldNames)` → errores de campo/FK/unique bajo cada campo y `_form`/campos ocultos/403 `forbidden` en banner `role="alert"` (gate F0 I7).
  - Hidratación en `edit` y `<Activity>`: `reset(recordToFormValues(resource, record))` se ejecuta en microtask tras `useForm` (que usa `setValue` sin actualizar `defaultValues`), dejando `isDirty`/`dirtyFields` limpios; al desmontar u ocultarse con `<Activity>`, resetea descartes.
  - Aviso de cambios sin guardar (`useUnsavedChangesGuard`): integrado en `ResourceForm` (`beforeunload` + clic en `<a>` internos en fase capture, sincronizado con `useWarnAboutChange`), se mantiene activo si el envío falla (Refine lo apagaba antes de validar) y se limpia al desmontar/ocultar.
  - Edit 404 → estado dedicado `"<Resource> not found"` sin reintentos (gate F0 N1); cabecera con `useFilaPageHeader({ recordTitle })` y acción "View" en `<FilaPageHeaderActions>`.
- **Propuestas fuera de las rutas**:
  - En `@fila-ts/core`: considerar mensajes más amigables para campos `belongsTo` vacíos (hoy `intId().schema` muestra `"Expected a positive integer id (1–2147483647)..."` al enviar un `belongsTo` requerido sin seleccionar).
  - Para tests de contrato entre paquetes que importan `@fila-ts/nest`: activar `experimentalDecorators` en un tsconfig de tests o mover tests multi-paquete a un workspace de integración si se quieren imports estáticos de `@fila-ts/nest`.
  - Mantener la propuesta de WP1.2/WP1.3b: leer `E2E_API_PORT`/`E2E_WEB_PORT` en `apps/example-web/playwright.config.ts`.

#### Desviación WP1.7 (2026-12-06)
Integración que cierra la Fase 1. Guía de uso: [`docs/usage.md`](usage.md); patrones para la DSL: PLAN §6. Verificado con `pnpm turbo build typecheck lint test --force` **3 veces** (27/27 cada vez; core 466, nest 290, react 368, example-resources 25, contract-tests 3, example-api 1), `pnpm e2e` completo sobre `fila_test_wp17` (Postgres nativo :5432) en 4680/3680 (`@fila-ts/nest` 68/68, `@fila-ts/example-api` 111/111, Playwright 31/31) y `next dev` en :3680 contra `fila_dev_wp17` (light/dark, 1536 px y 390 px, sin errores de consola ni avisos de Next, sin scroll horizontal).
- **API**: `customers` pasa a `FilaModule` (sin `controller: false`); `fila.config.ts` registra `exampleResources` tal cual (ningún resource necesita `defineResourceServer`). Borrados `CustomersModule`, `PrismaExceptionFilter`, `SchemaValidationPipe` (y `APP_PIPE`), `src/common` y `example-resources.spec.ts` (comparaba con el schema de WP0.2). El único filtro global es `FilaExceptionFilter`.
- **`customers.e2e-spec.ts`** adaptado al controlador generado (29 tests): errores con `code` (`invalid_query`, `validation`, `unique`, `not_found`, `conflict`), mensajes del parser de core, **id mal formado → 404** (antes 400) y la whitelist del resource (filtra `id email phone createdAt`; `name` ya no es filtrable, solo buscable/ordenable). El test de `fila.e2e-spec.ts` que fijaba el controlador a mano ahora comprueba el generado.
- **Web**: `/admin` **es** el panel (`FilaPanel basePath="/admin"`); `/panel` desaparece. Borrados la UI manual (`app/admin` de WP0.2, `components/{admin,ui}`, `hooks`, `lib/*`, `resources/customers`), `components.json`, `vitest.config.ts` y el script `test` (no quedan unit tests en la app), y las dependencias sin uso (`class-variance-authority`, `cn`, `date-fns`, `react-day-picker`, `vitest`). `Toaster` → `FilaToaster`. Se quita el override de Biome de `components/ui`.
- **Playwright**: los specs usan `/admin`; `customers.spec.ts` (WP0.2, URL en formato Refine) se borra y lo sustituye `admin-smoke.spec.ts`: customers, products, orders y users por el panel genérico (listar, crear, buscar, editar, borrar), con un token por ejecución. `panel-shell`/`panel` cubren también la navegación "Settings → Users".
- **`users` (4º resource)**: **51 líneas en `users.ts` + 2 en `index.ts`** (42 antes de los mensajes `required` de la review I2), sin código de API ni archivos de ruta → objetivo ≤ 60 cumplido. **Sin migración** (desvío del brief): el modelo `User` existe desde WP0.1 con seed; una columna inventada solo para ejercitar `migrate dev --create-only` habría sido ruido. El procedimiento queda documentado en `docs/usage.md`. e2e propio en `apps/example-api/test/users.e2e-spec.ts`.
- **Lector de `schema.prisma` de test (revisión WP1.1)**: borrado. `resources.test.ts` lee la salida de `fila-prisma-generator` (import dinámico) y absorbe las comprobaciones de `generated-metadata.test.ts` (también borrado).
- **`date-picker.test.tsx` intermitente**: no era el cambio de `process.env.TZ`, sino `expect(queryByRole('grid')).toBeNull()` justo tras el clic, mientras Base UI desmonta el popup tras su transición. Reproducido 2/24 con 8 ejecuciones en paralelo; con `vi.waitFor`, 40/40.
- **Cambio de contrato en core (solo mensajes)**: los `schema` de `intId`/`uuidId`/`stringId` dan `Required` para `undefined`/`null` (un `belongsTo` vacío) y el mensaje de formato para el resto (revisión WP1.6 N10). Documentado en protocol §8. Tipos y semántica sin cambios.
- **N9 de la revisión WP1.4 (barrel en RSC), medido**: build de producción con dos páginas temporales (no commiteadas): una vacía y otra que solo importa `PageHeader` de `@fila-ts/react` en un Server Component. **Mismo JS cliente** (8 scripts, 602 KiB / 185 KiB gzip, todo runtime de Next/React + sonner del `FilaToaster` del layout raíz). Turbopack solo envía las client references usadas: no hacen falta subpaths ni `optimizePackageImports`.
- **Entorno**: a mitad de la lane el Postgres nativo de DBngin dejó de escuchar; se volvió a arrancar con su `pg_ctl` y el mismo data dir (OrbStack tampoco estaba en marcha). `next build`/`next dev` con otro `distDir` reescriben `apps/example-web/tsconfig.json`; se revirtió cada vez.
- **Pendiente (no barato o fuera de alcance)**:
  - Revisión WP1.2 **N2** (P2002 de otro modelo dentro de un hook reporta un campo ajeno): requiere pasar modelo/input a `prismaErrorToFilaError`.
  - Revisión WP1.5: N2 (cotas en `readTableQuery`), N3 (labels i18n), N4 (frame con `page > pages`), N7 (`datetime` en SSR y `locale` inválido), resto de N6.
  - Tests de `@fila-ts/react` con timeouts justos: con 6 ejecuciones simultáneas fallan `resource-form.test.tsx` (2) y `page-header.test.tsx` (1) por el timeout de 5 s; con turbo normal pasan (3/3). Valorar `testTimeout` mayor para los tests montados en `<Refine>`.
  - `biome check .` en la raíz falla por el formato de `tsconfig.base.json` (preexistente; `pnpm lint` va por paquete y no lo ve).
  - `DEMO_USER` sigue siendo el usuario del ejemplo (sin auth real); `CLAUDE.md` aún menciona `/panel` en el estado.

### Lanes en paralelo (worktrees desde `main` con WP1.0)

| WP | Modelo | Rutas | Contenido | Aceptación |
|---|---|---|---|---|
| **1.1 Query compiler** | Opus | `packages/nest/src/query/**` | `compileListQuery(query, whitelist) → { where, orderBy, skip, take }` para Prisma. Rechaza campos, operadores y relaciones fuera de la whitelist. Búsqueda multi-campo case-insensitive. | Tests unitarios puros (tabla de casos y ataques: campo no permitido, relación profunda, operador inválido, `perPage` excesivo). Tests de integración contra `fila_test`. |
| **1.3 Data provider + Panel** | Opus | `packages/react/src/{data,panel,routing}/**` | `dataProvider(apiUrl, fetcher?)` del protocolo; `<FilaPanel resources={…}>` que configura Refine (resources, router, notifications); catch-all `/admin/[[...slug]]` que resuelve resource y página. | Tests con MSW para cada método del provider; la navegación entre list/create/edit funciona en `example-web` con un resource stub. |
| **1.4 UI shell + tokens** | Opus | `packages/react/src/{ui,layout,theme}/**` | Primitivos shadcn internos (button, input, select, dialog, dropdown, table, sidebar, sonner, field, combobox, …) con tokens del host; layout: sidebar generado desde resources, topbar, breadcrumbs, user menu, dark mode, toasts. Referencias: `refine-ui`, `shadcn-admin`. | Se ve correcto en light y dark; responsive; tema del host aplicado (cambiar `--primary` en la app se refleja). |

En cadena:

| WP | Modelo | Depende de | Contenido | Aceptación |
|---|---|---|---|---|
| **1.2 FilaModule** | Opus | 1.1 | `FilaModule.forRoot({ prisma, resources, getUser })`. Controlador genérico con los endpoints de PLAN §4 (sin actions ni search todavía), `ZodValidationPipe` propio, filtro de errores, hooks `beforeCreate/beforeUpdate/afterSave`, `scope`, endpoint `options/:relation` para belongsTo (docs/protocol.md §10.4, §11). | e2e (supertest) contra `fila_test` para customers, products y orders, incluida la validación 422 y la whitelist 400. |
| **1.3b Panel + shell** | Opus | 1.3, 1.4 | `AdminShell` como layout por defecto de `FilaPanel`: navegación generada desde los resources y registro de iconos para `navigation.icon` (revisión WP1.4 I3); leer la cookie `fila_sidebar_state` en el servidor compatible con `cacheComponents` (I1); contexto para que cada página fije breadcrumbs (label del record) y acciones del header (I4); usuario y sign-out desde el `authProvider`. Rutas: `packages/react/src/{panel,layout}/**` y `apps/example-web/src/app/panel/**`. | `/panel` muestra el shell con la navegación de los tres resources, el estado del sidebar sobrevive a un reload sin parpadeo, y el breadcrumb de edit muestra el label del record; Playwright. |
| **1.5 ResourceTable** | Opus | 1.3, 1.4 | Tabla desde la definición: renderers de columnas, búsqueda con debounce, sort, paginación, filtros select/ternary/dateRange (UX de `refine-ui`/`tablecn`), estado en URL, row actions (edit/delete con confirmación), selección y bulk delete, empty y loading states. | Funciona con `products` en example-web; Playwright: buscar, ordenar, filtrar, paginar, bulk delete. |
| **1.6 ResourceForm** | Opus | 1.3, 1.4 | Formulario desde la definición: zod resolver, fields listados, `belongsTo` con combobox buscable contra `options/:relation` (etiquetas con `?ids=`), errores del servidor mapeados al campo, aviso de cambios sin guardar, create/edit pages. | Create/edit de `orders` (con belongsTo customer) funciona; los errores del servidor aparecen en su campo. |
| **1.7 Integración** | Opus | todas | Definir `customers`, `products` y `orders` con el toolkit; borrar el CRUD manual de WP0.2; Playwright smoke de los tres; README de uso. Medir cuántas líneas cuesta un 4º resource (`users`). | `users` añadido en ≤ 60 líneas y sin archivos de ruta; build, test y e2e en verde. |

**Gate F1**:
- revisión cruzada de cada lane antes de mergear;
- revisión global final (subtarea Opus nueva) sobre `main`, centrada en seguridad de la whitelist y la validación;
- actualizar PLAN.md: qué patrones se repiten y qué debería volverse DSL.

#### Gate F1 (2026-12-06) — pasado
Dos revisiones globales independientes sobre `main` @0f7e221, una por familia de modelos ([`F1-gate-claude.md`](reviews/F1-gate-claude.md), [`F1-gate-gemini.md`](reviews/F1-gate-gemini.md)). Veredicto de ambas: **pasa con condiciones**, sin bloqueantes; ~130 ataques HTTP sin saltarse la whitelist ni el `scope`. Condiciones cerradas antes de abrir la Fase 2 (secciones "Correcciones" de cada informe):
- FK escrita sin `belongsTo` declarado y nulabilidad zod ≠ BD hacen fallar el arranque; `FilaGuard` falla cerrado ante cualquier valor falsy de `getUser`.
- 401 antes que 404 bajo el prefijo admin (controlador de fallback) y antes del body parser con `FilaAuthMiddleware` (opt-in, instalado en el ejemplo); P2002 solo nombra campos escribibles del resource (cierra WP1.2 N2); `FormField.disabled` documentado como solo visual, con aviso en desarrollo.
- La tabla no genera peticiones que el servidor rechace (tope `MAX_IN_VALUES` y `MAX_FILTERS_PARAM_LENGTH`); un 422 solo con `_form` no dice "fix the highlighted fields".
- Abiertos, no bloqueantes: U2 (`prepublishOnly`, Fase 3), `exclude` del prefijo global, nits de WP1.5/WP1.7 listados en sus informes.

## 7. Fase 2 — Paridad con el núcleo de Filament

Se detalla en briefs al cerrar la Fase 1, porque depende de lo aprendido. Orden y lanes previstos:

1. **WP2.0 Contratos F2** (Opus) — **hecho** (rama `wp/2.0-contracts`, decisiones abajo): tipos de actions (header/row/bulk, modal con form, confirmación, handler en servidor, notificación de resultado), de policies (`viewAny/view/create/update/delete/…` + abilities en `_me`), schema layouts (section, grid, tabs, fieldset, wizard), contexto de reactividad (`get`, `set`, `operation`, `record`), relation managers, global search y soft deletes.
2. Lanes paralelas tras WP2.0 (cada una cubre servidor y UI de su feature):
   - **2.1 Policies** (Opus): enforcement en Nest (403) + `_me` + ocultar y deshabilitar en la UI.
   - **2.2 Actions** (Opus): endpoint de actions + modales + notificaciones; DeleteAction, BulkDelete y custom.
   - **2.3 Infolist + View page + layouts** (Opus).
   - **2.4 Reactividad de forms** (orquestador, por la complejidad de tipos e inferencia).
3. Después:
   - **2.5 Relation managers** (hasMany como tabla dentro de view/edit, reutilizando ResourceTable y actions);
   - **2.6 Global search + soft deletes**;
   - **2.7 File upload** (adapter de storage; local en el ejemplo);
   - **2.8 Filtros avanzados** (query builder estilo tablecn).

**Gate F2**: un resource real de cada tipo funciona en example-web; la revisión cruzada confirma que ninguna policy se puede saltar desde el cliente.

#### Decisiones y desviaciones WP2.0 (2026-12-06; actualizado tras revisión WP2.0)
Especificación normativa: [`docs/protocol.md`](protocol.md) §12–§18 (y §2, §3, §7); API pública: [`packages/core/README.md`](../packages/core/README.md); revisión y correcciones: [`docs/reviews/wp2.0.md`](reviews/wp2.0.md). Rama `wp/2.0-contracts` + `wp/2.0-review-fixes`. Solo contratos: tipos, schemas zod y helpers de derivación con tests de tipos y de runtime; ningún endpoint ni componente nuevo. Verificado con `pnpm turbo build typecheck lint test --force` y `pnpm e2e`.
- **Policies** (`packages/core/src/policy/abilities.ts`):
  - **Solo en el servidor** (`defineResourceServer(resource, { policy })`), no en el resource compartido como sugería el DSL ilustrativo de CLAUDE.md: una policy puede necesitar datos del servidor y el código de autorización no debe viajar al bundle (PLAN §6). El cliente recibe *abilities*: `GET /_me` (del resource) y `$abilities` en cada registro (de fila, con `visible` de las actions ya aplicado).
  - Métodos de Filament/Laravel (`viewAny … forceDeleteAny`), `before` (`Gate::before`), `actions.<nombre>` y `fields.<campo>`. La policy de campos (quién escribe `role`) no existe en Filament; aquí hace falta porque `disabled` no protege nada (Gate F1 I5).
  - **Fail closed con `policy` (Decisión 1 / I1)**: si el resource define `policy` y falta la regla de una operación built-in o de una action (`action.*`), **deniega** (salvo `before: () => true`). Sin `policy` en el resource, permite — o deniega con `strictPolicies: true` en `FilaModuleOptions` (para exigir policy en todos los resources). `policy.fields` sigue **opt-in**: un campo sin regla es siempre escribible (incluso con `strictPolicies: true` o sin `policy`); `policy.before` solo intercepta los `field.*` listados en `policy.fields`. Solo `=== true` permite; una regla que lanza aborta. Primero el scope (404) y luego la policy (403): la policy nunca revela filas fuera del scope. Las abilities nunca filtran datos.
  - **`policy.actions` discriminada por `kind` (B2)**: `header` → `(user) => boolean`; `row` → `(user, record) => boolean`; `bulk` → `(user) => boolean` o `{ any(user), record(user, record) }` (puerta en `_me`/endpoint + filtro por registro, sin `record?.` engañoso). Tanto `evaluateResourceAbilities` (en `headerActions`) como `evaluateRecordAbilities` evalúan primero las abilities built-in y pasan `can` a `isActionVisible` sin deadlock ni doble evaluación.
  - **`options/:relation` (Decisión 3 / I3)**: exige acceso al padre (`viewAny || create`; `update` no, porque el endpoint no lleva registro: re-check R-I3) **y** `viewAny` del resource destino. Para recursos solo-lookup (seleccionables desde un padre sin aparecer en el menú), usar `navigation: { hidden: true }`, `viewAny: () => true` (+ `scope`) y `view`/`create`/`update`/`delete`: `() => false` (también abre `GET /:resource` del destino por API, acotado por `scope`; ability `lookup` en Fase 3, re-check R-N1).
  - **`$abilities` en listas (Decisión 4 / I7)**: activado por defecto en listas con `listRecordAbilities?: boolean` en `ResourceServerOptions` para desactivarlo por resource. Las respuestas de un registro (`get`, `create`, `update` y `record` de row `action`) siempre llevan `$abilities` + `fields`. Si una fila de lista llega sin `$abilities`, la UI usa fallback optimista (`abilityChecker(resourceAbilities, undefined, { fallbackRecordAbilities: true })` + `isActionVisible` + `appliesTo`) y el servidor sigue siendo la autoridad (403).
- **Actions** (`resource/actions.ts`, `protocol/actions.ts`):
  - **Una sola ruta** `POST /:resource/actions/:action`; el cuerpo (`{}` · `{ id }` · `{ ids }` + `data`, validado con `actionEnvelopeSchema(kind, codec, { hasForm })` + `findNulPath`) dice a qué registros se aplica. PLAN §4 preveía dos rutas (`/bulk/:action`, `/:id/actions/:action`).
  - Se declaran con un **builder** `actions: ({ action }) => ({ … })` (firma única con `NoInfer` para inferencia literal en `fillForm`/`fields` y control en compilación de `form`↔`fields`, I4/N8): con un objeto literal TypeScript no puede tipar `record` en las closures (probado). Por la misma razón `table.actions`/`bulkActions`/`headerActions` solo listan **built-ins**; las custom van detrás, en orden de declaración.
  - `delete` y el bulk delete siguen en sus endpoints CRUD (sin cambio de protocolo), descritos como built-ins (`resolveActions`); `restore`/`forceDelete` van por la ruta de actions.
  - `visible` de una action **se impone** en el servidor (falla cerrado). En bulk, los registros denegados u ocultos se saltan (`skipped`) y el handler corre una vez, en una transacción, con el resto.
  - Notificaciones en texto plano; `redirect` solo a páginas del panel (con `id` endurecido sin `/`, `?`, `#`, `\`, control chars ni `.`/`..`; sin open redirects). El handler devuelve `{ notification?, redirect? }`; en row actions el servidor siempre relee el registro por el scope (o devuelve `record: undefined` si fue borrado o salió del scope).
  - **Sin `belongsTo` en formularios de action en Fase 2 (Decisión 2)**: cualquier id referencial en `action.form` lo valida el handler contra su scope usando `tx` (protocol.md §13.1). `action.form` no puede usar `passthrough`/`catchall` ni declarar `_form`.
- **Layouts y forms** (`resource/schema.ts`):
  - `form.fields` (plano, v0) **o** `form.schema` (section, grid, fieldset, tabs, wizard), nunca los dos. `Resource.form` expone ambos (`fields` = hojas en orden), así que el código de Fase 1 sigue igual. El wizard solo como único nodo raíz. `checkSchemaLayout` valida `columns`, `columnSpan` y breakpoints; `walkSchema`/`flattenSchema` toleran nodos mal formados sin lanzar `TypeError`.
  - Las closures se tipan en la **definición** (`get('status')`, `record?.customer?.name`, `default` por campo); el `Resource` resuelto las guarda con `AnyValues`, porque con el tipo exacto un resource dejaba de ser asignable a `AnyResource` (varianza).
- **Reactividad** (`resource/form-rules.ts`): `FormContext { operation, get, record, can }`; `set` solo en `afterStateUpdated` (solo cliente). `applyFormRules` es el único motor de reglas en cliente y servidor (B1): evalúa a **punto fijo acotado** descartando y revirtiendo en `effectiveValues` cualquier campo no escribible falsificado antes de evaluar dependientes; incorpora los `.default()`/`.prefault()` de `schema` en `create`/`action`; y valida `options` dinámicas contra `effectiveValues` aunque la clave se omita en `PATCH`. Las closures fallan cerrado. **Gate F1 I5 se respeta**: hasta WP2.4 esas props siguen siendo solo visuales y se mantiene el aviso en desarrollo de `disabled`. Consecuencia documentada: un campo que puede ocultarse DEBE ser opcional en `input`.
- **Infolist** (`resource/infolist.ts`): las entradas son columnas sin `sortable`/`alignment` (mismos renderers y validación `checkColumn` en `deriveWhitelist`, N4); por defecto, una por columna; solo presentación; sus paths de relación se añaden al `select`.
- **Relation managers** (`resource/relation-managers.ts`): ruta propia `GET /:resource/:id/relations/:relation`, porque la condición sobre el padre no se puede quitar desde el cliente y la FK no tiene que ser filtrable en el destino. `hasMany(() => target, { inverse })`; en ciclos, se anota el thunk (`(): AnyResource => …`), como `belongsTo`. Exige identidad (`===`) del padre y registro por identidad del destino en `FilaModule` (I8); con destino `controller: false`, el manager es de solo lectura. Admite padres en la papelera (como `GET /:id`).
- **Búsqueda global y soft deletes**: `globalSearch` exige `recordTitle`, excluye `controller: false` y trunca `title`/`details` a `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` (1 020); `softDeletes` exige la columna en el `schema` y fuera de `input`/`update`; `trashed` solo en resources con soft deletes (`getMany` pide `trashed=with` solo si existe `softDeletes`); `GET /:id` y `GET /:id/relations/:relation` ven la papelera; las escrituras sobre la papelera son 404; `POST /bulk/delete` conserva `operation: 'bulkDelete'`.
- **Whitelist**: la parte de Fase 2 vive en `resource/derive-f2.ts`, con un solo punto de llamada en `deriveWhitelist`. Las claves nuevas de `ResourceWhitelist` son opcionales: las whitelists de Fase 1 no cambian.
- **Servidor**: contratos de tipos en `packages/nest/src/contracts.ts` (`PrismaDelegateLike.updateMany`, `policy`, `actions` con el contexto del handler tipado por `kind`, `listRecordAbilities`, hooks `beforeRestore`/`afterRestore`, operaciones nuevas, `strictPolicies`, `describeUser`). Guardas de arranque hasta que cada lane las implemente: `defineResourceServer` rechaza `actions` (WP2.2) (`policy` y `strictPolicies` ya no: WP2.1); `buildRegistry` rechaza `softDeletes` (WP2.6) y exige registro por identidad de los destinos de `relationManagers`.
- **React**: único cambio, `resolveSelectOptions` ignora `options` calculadas hasta WP2.4 (fix de compilación).
- **Descartado**:
  - Policies en el resource compartido.
  - Rutas separadas para actions de fila y bulk.
  - Actions como objeto literal (sin tipos en las closures) y `belongsTo` en forms de actions (Fase 2).
  - Referenciar actions custom en las listas de la tabla.
  - Tratar `visible` de un campo o de una action como solo visual una vez implementado.
  - Filtrar datos con abilities.
  - HTML en notificaciones, SVG en `avatarUrl` y URLs en redirects.

#### Decisiones y desviaciones WP2.1 (2026-12-06)
Rama `wp/2.1-policies`. Normativo: [`docs/protocol.md`](protocol.md) §12 (nuevo §12.6). Sin cambios en los contratos de `@fila-ts/core`.
- **Servidor** (`packages/nest/src/policy/policy.ts` + `FilaResourceService`): `checkAbility` por operación con el orden 401 → 404 → 403 → 422; los cuerpos de `create`/`update`/`bulkDelete` se validan en el servicio (`validateBody` reutiliza `FilaValidationPipe`) tras la policy; `update`/`delete` evalúan la regla sobre el registro leído en la transacción; el bulk delete con `policy` (o hooks) lee en `RepeatableRead` y borra solo lo permitido. `$abilities` en list/get/create/update (no en el `DELETE`, que §12.4 no lista). `GET /_me` en `module/me.controller.ts`.
- **`policy.fields` ya se impone en WP2.1** (desviación pequeña): las claves denegadas se quitan del cuerpo antes de validar (`dropDeniedFields`), para que una policy de campos declarada no quede sin efecto hasta WP2.4. **WP2.4** debe sustituir esa llamada por `applyFormRules(..., { canWriteField })` en el mismo punto de `resource.service.ts`.
- **Validación de la policy al arrancar** (`checkPolicy` en `buildRegistry`): reglas, actions y campos desconocidos o mal formados son `ResourceDefinitionError` (evita que un `deleteany` deniegue en silencio). Una policy debe ser un objeto plano con reglas propias.
- **`describeUser`**: solo se envían `id`, `name`, `email`, `avatarUrl`; un valor que no cumple `meUserSchema` es un 500 (nunca se envía).
- **Archivos fuera de la lista de 2.1** (nadie más los toca en la Ola A): `packages/nest/src/fila.module.ts` (registra `FilaMeController` antes del fallback), comentarios de `packages/nest/src/contracts.ts` y una línea de `packages/core/README.md`; tests existentes de `apps/example-api/test/**` (`$abilities` en las respuestas, `role` en `DemoUser`) y de `apps/example-web/e2e/**` (`admin-smoke`: el order editado pasa a `processing` porque un `shipped` ya no se puede borrar; `panel.spec`: no cuenta el `GET _me` de la sesión como petición de la página).
- **UI optimista mientras no sabe**: `useAbilities()` permite todo mientras `_me` carga o si no se puede cargar (error, data provider sin `custom`, `FilaPanel abilities={false}`); el servidor sigue siendo la autoridad. Motivo: SSR sin abilities, tests de otras lanes que montan `FilaPanel` sin mock de `_me`, y coherencia con el fallback optimista de §12.4. `_me` sin reintentos (`retry: false`). Nota para 2.3/2.4: sus tests de `FilaPanel` con MSW imprimen un aviso por el `GET _me` sin handler (inofensivo; pueden añadir un handler).
- **Guarda de edit sin petición extra**: lee el `$abilities.update` del `getOne` que cargó la página en la caché de Refine (`['data', provider, resource, 'one', id, …]`); depende de ese formato de clave (cubierto por un test con el `ResourceEditView` real).
- **Ejemplo**: rol sintético `admin | viewer` por cabecera `x-fila-demo-role` o cookie `fila_demo_role` (`apps/example-api/src/fila/demo-user.ts`, sin migración); `example-web` usa `credentials: 'include'` para enviar la cookie a la API. Policies en `apps/example-api/src/fila/policies.ts`: `viewer` solo lectura y sin `users`; `orders.delete` denegado con `shipped`/`delivered` (también para `admin`).

### Lanes de Fase 2 (briefs; tras WP2.0 + review fixes)
Reglas comunes:
- Cada lane parte de `main` con sus dependencias ya integradas, en su worktree.
- Cada lane lee `docs/protocol.md` §12–§18 (sus secciones son normativas) y la sección de arriba.
- Cada lane usa su propia BD `fila_test_wp2N` y sus propios puertos: API 47N0 y web 37N0, por ejemplo 4710/3710 para 2.1.
- Ningún contrato de core se cambia sin anotarlo como desviación (salvo WP2.7 para el campo `file`).
- Cada lane recibe revisión cruzada antes del merge.

**Frontera pipe / guard / policy / form-rules (resuelve choque 2.1 ↔ 2.4, B3)**:
- Orden normativo en `POST`, `PATCH` y `POST /bulk/delete`: `FilaAuthMiddleware`/`FilaGuard` (**401**) → ruta/`id`/`scope` (**404**) → policy (**403**) → `applyFormRules` + validación de schema (**422**).
- Para cumplirlo sin solapar `controller.factory.ts` entre lanes, **WP2.1** retira `@Body(new FilaValidationPipe(...))` de `create`/`update`/`bulkDelete` en `controller.factory.ts` y valida el body dentro de `FilaResourceService` (`validateBody`) **después** de evaluar la policy. Así **WP2.4** solo inserta `applyFormRules` justo antes de `validateBody` en `resource.service.ts`, sin tocar `controller.factory.ts` (propiedad de WP2.2 en Ola B).

**Olas y propiedad exclusiva de archivos (sin colisiones en paralelo; B3)**:
- **Ola A** (3 lanes en paralelo, desde `main` con WP2.0): **2.1**, **2.3** y **2.8**.
  - `packages/react/src/panel/default-views.ts` → solo **2.3**; `packages/react/src/routing/**` → solo **2.1** (re-check R-I4).
  - `apps/example-resources/src/orders.ts` → solo **2.3**; `products.ts` → solo **2.8**; **2.1** no edita `example-resources` ni `table/` ni `form/`.
- **Ola B** (2 lanes en paralelo, cuando **2.1 y 2.3** estén en `main`): **2.2** y **2.4**.
  - Relevo de la revisión de WP2.3 a **2.4** (dueña de `form/**`): I3 de `docs/reviews/wp2.3.md` (un campo con valor inválido que luego se oculta bloquea Create sin error visible: descartar los errores de campos no visibles) y nits de wizard/`keepMounted`. A **2.2**: botón View en la tabla y N5 de WP2.1 (guarda de `show` con `view: false`).
  - Relevo de la revisión de WP2.8 a **2.2** (dueña de `table/**`): nits N1–N6 y N8 de `docs/reviews/wp2.8.md` (N1: un árbol de la URL parcialmente inválido se reescribe y cambia de significado; mantener o descartar cada entrada de primer nivel completa; N2–N4 a11y del constructor; N5 huecos de tests; N6 commit diferido con estado viejo).
  - `packages/nest/src/module/{controller.factory.ts,registry.ts,define-resource-server.ts}` y `packages/nest/src/actions/**` → solo **2.2**; `packages/nest/src/module/resource.service.ts` → solo **2.4**.
  - `packages/react/src/panel/default-views.ts` → solo **2.2** (wrapper de cabecera de edit); `packages/react/src/form/**` → solo **2.4** (re-check R-I4).
  - `packages/react/src/{actions,table,infolist}/**` y `apps/example-resources/src/orders.ts` → solo **2.2**; `packages/react/src/form/**` y `apps/example-resources/src/products.ts` → solo **2.4**.
- **Ola C** (secuencial, cuando **2.2 y 2.4** estén en `main`): **2.5** (toca `relations/**`, `controller.factory.ts`, `table/`, `form/` prefill, `infolist/` montaje y `customers.ts`).
- **Ola D** (secuencial, cuando **2.5** esté en `main`): **2.6** (toca `search/**`, `query/**`, `resource.service.ts`, `actions/**`, `relations/**` trashed, `registry.ts`, `react/{search,layout,data,table}/**` y migración Prisma #1: `Customer.deletedAt`).
- **Ola E** (secuencial, cuando **2.6** esté en `main`): **2.7** (toca `packages/core/src/resource/**`, `packages/nest/src/storage/**`, `packages/react/src/form/**` y migración Prisma #2: `User.avatar`).

| WP | Ola | Modelo | Depende de | Rutas propias (exclusivas en su ola) | Contenido | Aceptación |
|---|---|---|---|---|---|---|
| **2.1 Policies** | A | Opus | WP2.0 | `packages/nest/src/policy/**`, `packages/nest/src/module/{define-resource-server.ts,controller.factory.ts,resource.service.ts,me.controller.ts,registry.ts}`, `packages/react/src/panel/**` (**excepto** `default-views.ts`), `packages/react/src/routing/**` (re-check R-I4), `packages/react/src/layout/**` (solo nav), `packages/react/src/data/**`, `packages/{nest,react}/src/index.ts` (barrels; las demás lanes de la ola añaden exports y el conflicto se resuelve al integrar), `apps/example-api/src/**`, `apps/contract-tests/src/**`, `apps/example-web/**` no-test que necesite para cambiar de rol en Playwright | Quitar rechazos de `policy` y `strictPolicies`. Mover validación de `create`/`update`/`bulkDelete` de `controller.factory.ts` a `FilaResourceService` tras policy (orden 401→404→403→422). Evaluar con `checkAbility` según §12.2 (`options/:relation`: padre `viewAny \|\| create` + destino `viewAny`; fail closed con policy; `policy.fields` opt-in). `GET /_me` (`describeUser`, `strictPolicies`, header `visible`). `$abilities` en list/get/create/update respetando `listRecordAbilities` (`fields` siempre en 1 registro). UI: contexto de abilities (`useAbilities`, `abilityChecker`), filtrar navegación por `viewAny`, bloquear rutas create/edit en `routing/` (`FilaPage`/`fila-view.tsx`) si falta ability (los botones de tabla/fila los cablea 2.2 con `resolveActions`). Ejemplo (sobre `schema.prisma` actual): rol `viewer` solo lectura (rol sintético del usuario demo por cabecera/cookie, sin migración: `enum Role` solo tiene `admin | editor`; re-check R-N2) y `orders.delete` prohibido si `status === 'delivered'` o `'shipped'`. | e2e (supertest) de 403/404 por operación (incluido `viewer` con body inválido → 403, `options/:relation` con destino `viewAny: false` → 403, bulk parcial, `listRecordAbilities: false`). Contrato de `_me` validado con `meResponseSchema` en `apps/contract-tests`. Playwright: `viewer` no ve recursos sin `viewAny` en la nav, no puede abrir create/edit, y una escritura forzada da 403. |
| **2.3 Infolist + View + layouts** | A | Opus | WP2.0 | `packages/react/src/{infolist,schema}/**` (sin `routing/`: la ruta `show` ya existe; re-check R-I4), `packages/react/src/panel/default-views.ts`, `packages/react/src/form/**`, `apps/example-resources/src/orders.ts` | Renderer de `SchemaNode` (section, grid con `columns`/`columnSpan` responsive, fieldset, tabs, wizard con pasos y validación por paso) reutilizado por form, infolist y luego modal de actions. Página View con `resource.infolist`, renderers de columna reutilizados, `copyable`, `link`; registrada en `default-views.ts`. Nota N6: `defaultTableActions` no añade `'view'` automáticamente (preserva tests de Fase 1); `orders.ts` añade `'view'` a `table.actions` (o enlaza desde la fila). Las closures (`visible`, `disabled`…) se evalúan con `resolveFormState` en cliente (mismo punto fijo que el servidor, re-check R-I2), pero no se imponen en servidor: eso es 2.4. Ejemplo: `orders.ts` con `form.schema` en secciones/tabs e `infolist`. | Tests de componentes de cada nodo. Playwright: view de un order (con `copyable` y `link` a customer); form en tabs que guarda campos de una tab no activa; wizard que no avanza con un paso inválido. |
| **2.8 Filtros avanzados** | A | Opus | WP2.0 | `packages/react/src/table/**` (solo `query-builder*` y su montaje en toolbar), `apps/example-resources/src/products.ts` | Constructor de filtros estilo tablecn sobre `table.queryBuilder` (campo, operador por tipo de `whitelist.fields`, valor, grupos `and`/`or` hasta `MAX_FILTER_DEPTH`), estado en la URL, respetando los límites (Gate F1 Gemini I4). Sin cambios en servidor: el protocolo ya admite el árbol. Ejemplo: `table.queryBuilder` en `products.ts` (`price`, `stock`, `active`, `createdAt`). | Tests de componentes (por cada operador de §5.5, toda condición construida pasa `parseListQuery`). Playwright: filtro anidado `and`/`or` sobre `products`. |
| **2.2 Actions** | B | Opus | 2.1, 2.3 | `packages/nest/src/actions/**`, `packages/nest/src/module/{define-resource-server.ts,controller.factory.ts,registry.ts}`, `packages/react/src/{actions,table}/**`, `packages/react/src/panel/page-header*`, `packages/react/src/panel/default-views.ts` (en Ola B), `packages/react/src/infolist/**` (solo cabecera), `apps/example-resources/src/orders.ts`, `apps/example-api/src/**` | Quitar rechazo de `actions`. `FilaActionsService` + ruta `POST actions/:action` (§13.2–§13.4: `actionEnvelopeSchema(..., { hasForm })`, `findNulPath`, transacción, policy por `kind` con `{ any, record }` en bulk, `visible` impuesto, `applyFormRules` con `schema: action.form` y errores `data.*`, re-lectura de `record` con `$abilities` + `fields` o `undefined` si out-of-scope). Handlers obligatorios al arrancar. UI: `resolveActions` en lista/fila/bulk/cabecera de view y edit con abilities de 2.1 (cabecera de edit mediante un wrapper registrado en `panel/default-views.ts` con `topBarActions`, sin editar `form/**`, que es de 2.4; el refresco tras una row action en edit pasa por la caché de Refine; re-check R-I4) (y fallback optimista sin `$abilities`), confirmación, modal con form (layouts de 2.3), notificación, `redirect` (validando `id.codec`) y `splitActionErrors`. Migrar los botones de create/edit/delete de WP1.5 a `resolveActions` sin romper su comportamiento. Ejemplo (sobre `schema.prisma` actual, sin migraciones): `orders.markDelivered` (fila, form `{ notes? }` → `status: 'delivered'`), header `exportSummary` (sin form) y bulk `cancel` (form `{ reason }` → `status: 'cancelled'` + anota en `notes`). | e2e: 404 action desconocida, 422 `data.*` y non-empty `data` sin form, 403 por policy y por `visible`, bulk con `skipped`, row action out-of-scope (`record: undefined`). Playwright: ejecutar las tres actions de `orders`, ver notificación y errores del modal, y confirmar que `viewer` no ve botones de escritura/actions denegadas. |
| **2.4 Reactividad de forms** | B | Opus xhigh (orquestador si hace falta) | 2.1, 2.3 | `packages/nest/src/module/resource.service.ts` (solo camino de validación create/update), `packages/core/src/resource/define-resource.ts` (solo aviso `disabled`/`visible`), `packages/react/src/form/**`, `apps/example-resources/src/products.ts` | Servidor: insertar `applyFormRules` justo antes de `validateBody` en `create`/`update` (§14.2: `schema: resource.input` en create, `{ ...record, ...body }` en update, policy `field.*` de 2.1, punto fijo, errores unidos en un 422). Quitar `warnDisabledWritable` de `defineResource` y avisar en dev si un campo con `visible` dinámico es obligatorio en `input`; actualizar nota Gate F1 I5. Cliente: `resolveFormState` en vivo (`watch`; mismo punto fijo que el servidor, re-check R-I2), `default`, `afterStateUpdated` con `set`, `options` dinámicas en `resolveSelectOptions`, deshabilitado por `$abilities.fields` / `_me.fields`. Ejemplo reactivo en `products.ts`. | Tests de ataque e2e: falsificar campo oculto/deshabilitado/denegado no lo escribe ni desbloquea dependientes; `required` condicional y `options` dinámicas no se saltan omitiendo claves en `PATCH` ni con `.default()` en `POST`; valor fuera de `options` → 422. Playwright: campo aparece/desaparece y opciones cambian según otro campo. |
| **2.5 Relation managers** | C | Opus | 2.1, 2.2, 2.3, 2.4 | `packages/nest/src/relations/**`, `packages/nest/src/module/controller.factory.ts`, `packages/react/src/relation-managers/**`, `packages/react/src/table/**` (`listPath`, `readOnly`), `packages/react/src/form/**` (prefill `?<foreignKey>=<id>`), `packages/react/src/infolist/**` (montar managers en View/Edit), `apps/example-resources/src/customers.ts` | `FilaRelationsService` + `GET /:resource/:id/relations/:relation` (§16: scope y `view` del padre, `viewAny` del destino, condición FK no eliminable, query del destino; registro por identidad del destino ya verificado en `registry.ts`). UI: tabla del destino reutilizando `ResourceTable` con `listPath` alternativo y modo solo lectura si `readOnlyOnView` o destino `controller: false`, montada en View/Edit según `pages`; "crear" abre create del destino con `?<foreignKey>=<id>` prellenado. Ejemplo: `customers` → `orders`. | e2e: padre fuera del scope → 404, sin `view` → 403, destino sin `viewAny` → 403, filtros sobre FK no amplían resultado, destino `controller: false` solo lectura. Playwright: listar, buscar y paginar orders de un customer y crear uno desde ahí. |
| **2.6 Búsqueda global + soft deletes** | D | Opus | 2.5 | `packages/nest/src/search/**`, `packages/nest/src/query/**`, `packages/nest/src/module/{resource.service.ts,registry.ts}`, `packages/nest/src/actions/**`, `packages/nest/src/relations/**`, `packages/react/src/{search,layout,data,table}/**`, `apps/example-api/prisma/**` (migración #1: `Customer.deletedAt`), `apps/example-resources/src/customers.ts`, `apps/example-api/src/**` | Quitar rechazo de `softDeletes` en `registry.ts`. `GET /_search` (§17: excluye `controller: false`, trunca `title`/`details` a `MAX_GLOBAL_SEARCH_DETAIL_LENGTH`). Soft deletes (§18): `trashed` en query compiler, soft delete (`operation: 'delete'`/`'bulkDelete'`), `restore`/`forceDelete` por `FilaActionsService` con hooks (`beforeRestore`/`afterRestore`, `P2002` → 422), 404 en escrituras sobre papelera, `GET /:id` y `GET /:id/relations/:relation` admiten padre en papelera, `options` y FK con papelera. UI: buscador global (cmd+K en topbar `layout/`), `getMany` con `trashed=with` solo si `resource.softDeletes` (`data/`), filtro de papelera + built-ins `restore`/`forceDelete` en `table/`. Migración Prisma `deletedAt DateTime?` en `Customer`. | e2e de cada regla de §17 y §18 (scope, `viewAny`, `controller: false`, límites, truncado, papelera en `get`/`relations`/`options`/FK, `restore`/`forceDelete`). Playwright: buscar un customer con cmd+K, borrarlo, verlo en la papelera y restaurarlo. |
| **2.7 File upload** | E | Opus | 2.6 | `packages/core/src/resource/**` (nuevo campo `file`, primer commit anotado como desviación), `packages/nest/src/storage/**`, `packages/nest/src/module/controller.factory.ts`, `packages/react/src/form/**` (campo `file`), `apps/example-api/prisma/**` (migración #2: `User.avatar`), `apps/example-resources/src/users.ts`, `apps/example-api/src/**` | Contrato que la lane fija: campo `{ type: 'file', name, accept, maxSize, multiple? }` cuyo valor es la clave guardada (string). `POST /:resource/uploads/:field` (multipart, `getUser` y policy antes del parser, límites de tamaño y tipo por campo) → `{ key, name, size, type }`. Adapter `FilaStorage { put, url, delete }` con implementación local en el ejemplo. Claves no adivinables; solo se acepta una clave subida por ese usuario a ese campo. Migración Prisma explícita `avatar String?` en `User` (actualmente no existe en `schema.prisma`). | e2e: tamaño y tipo rechazados, subida sin usuario 401, sin permiso 403, clave ajena rechazada. Playwright: subir un avatar a `users`. |

#### Decisiones WP2.3 (2026-12-06)
Rama `wp/2.3-infolist-layouts`. Sin cambios en contratos de `@fila-ts/core`.
- **Renderer único** `SchemaRenderer` (`packages/react/src/schema/`) para form, infolist y, en 2.2, el modal de actions. Recibe `isNodeVisible(node, leaves)` en lugar de un contexto de closures: en forms, `formNodeVisibility(states)` muestra un nodo (section, grid, fieldset, tabs, tab, step) si algún campo de dentro es visible según `resolveFormState`, que ya pliega el `visible` de cada contenedor en el punto fijo; así el cliente no reimplementa la lógica de reversión de core ni evalúa closures de contenedor con valores sin resolver. En infolists, `closureNodeVisibility(context, isEntryVisible)` evalúa las closures con `InfolistContext`. Un nodo sin hojas visibles no se pinta.
- **Tabs y pasos montados** (`keepMounted`): los campos de tabs y pasos inactivos siguen registrados, se validan y se envían (§14.1). Un error de cliente o un 422 selecciona la tab, abre la sección o vuelve al paso del primer campo con error, y las tabs y pasos muestran el número de errores.
- **Wizard**: en `create`, "Next" (y Enter, por envío implícito: "Next" es `type="submit"` y el form solo avanza si el `submitter` es "Next") valida el paso con el resolver de zod + `required` de `resolveFormState`; el botón de envío solo aparece en el último paso. En `edit`, `ResourceForm` lo trata como `skippable` y muestra Save en todos los pasos (el registro ya es completo; patrón de Filament para wizards en páginas de edición). Es un default de render (`SchemaWizardConfig.skippable`/`submitOnEveryStep`), no un cambio de contrato.
- **Closures en cliente**: `visible`, `disabled`, `required` y `options` salen de `resolveFormState` (con `schema: resource.input` en create y `record` en edit); `required` dinámico bloquea el envío solo en el navegador. Un campo oculto conserva su valor en el estado del form y se envía: el servidor lo descartará en WP2.4. `ResourceForm` acepta `can`/`canWriteField` como props (sin ellos, `can()` es `false`); cablearlos con las abilities de 2.1 queda para 2.2/2.4.
- **View**: `ResourceView` es la vista `show` por defecto (`panel/default-views.ts`), con Edit en la cabecera (las abilities y `resolveActions(resource, 'view')` llegan con 2.1/2.2). Entradas con los renderers de `ColumnCell`; `copyable` copia el valor formateado; `link` enlaza a la view del destino si su resource está en el panel.
- **Ejemplo `orders`**: el único resource de la lane, así que lleva el wizard de la aceptación (paso *Order*: reference, customer, total; paso *Details*: tabs *Status* y *Notes*) y un `infolist` en secciones (`copyable` en reference, `link` en `customer.name`, sección `aside`, sección `collapsed`). `table.actions` declara `['view', 'edit', 'delete']`; la tabla aún pinta solo Edit/Delete (2.2 la migra a `resolveActions`), y la columna título ya enlaza a la view. No se añade `customer.email` al infolist para no ampliar el `select` de la lista (tocaría tests de `nest`). `admin-smoke` y `resource-form` de Playwright se adaptan al wizard.

#### Decisiones y desviaciones WP2.2 (2026-12-06)
Rama `wp/2.2-actions`. Normativo: [`docs/protocol.md`](protocol.md) §13. Sin cambios en los contratos de `@fila-ts/core`.
- **Servidor** (`packages/nest/src/actions/actions.service.ts`): `FilaActionsService.run` con el orden 401 → 404 (acción desconocida, built-in o clave del prototipo) → 422 del sobre (`actionEnvelopeSchema` con `hasForm`, NUL) → transacción (`RepeatableRead` en row y bulk; header sin nivel de aislamiento) → scope 404 → policy 403 → `visible` 403 (o `skipped` en bulk) → form 422 `data.*` (`applyFormRules` + `action.form`, errores de reglas primero) → handler → re-lectura con `$abilities` (+ `fields`) o sin `record` si salió del scope. Un bulk sin registros permitidos responde `{ count: 0, skipped }` sin llamar al handler. El resultado del handler solo admite `notification` y `redirect` (validados; `redirect` a un resource con controller y un `id` válido para su codec); otra cosa es un 500.
- **Helpers duplicados**: scope, transacción y delegate se copian en `actions.service.ts` porque los de `resource.service.ts` son privados y ese archivo es de WP2.4 en la Ola B. Unificarlos al integrar (o en WP2.6, que toca ambos).
- **Handlers obligatorios al arrancar** (`checkActionHandlers` en `buildRegistry`), también con `controller: false`: falta de handler, handler que no es función y handler sin acción son `ResourceDefinitionError`.
- **Archivos fuera de la lista de 2.2**: `packages/nest/src/fila.module.ts` (provider y export de `FilaActionsService`), barrels `packages/{nest,react}/src/index.ts`, `packages/nest/src/policy/policy.test.ts` y `contracts.test.ts`/`fila.module.test.ts` (handlers y ruta nueva), tests existentes de `apps/example-api/test/**` (servers con `orderActions`; `$abilities.actions` en `_me` y en las respuestas), `apps/example-web/e2e/query-builder.spec.ts` (nombres nuevos de grupos, N2), y en `infolist/resource-view.tsx` además de la cabecera el estado 403 ("Not allowed", sin reintentar) para la guarda de `show` con `view: false` (WP2.1 N5).
- **UI**: los botones salen de `resolveActions` con las abilities de 2.1 y el fallback optimista de §12.4 (`packages/react/src/actions/action-access.ts`). La tabla migra create/view/edit/delete a `resolveActions` y oculta la columna de selección si el rol no tiene ninguna acción bulk. La cabecera de edit es `ResourceEditPage` en `panel/default-views.ts` (prop `headerActions` de `ResourceForm`, sin editar `form/**`) y lee el registro de la caché de Refine (`use-cached-record.ts`, depende del formato de clave `['data', provider, resource, 'one', id]`, como la guarda de edit de 2.1). El modal de una acción con form pinta `fields` con `SchemaRenderer`/`FormFieldRenderer` sobre un resource virtual cuyo `input` es `action.form`, sin tocar `form/**`. Tras una acción: `invalidate(['resourceAll'])`, notificación con `sonner` en texto plano (directo, sin el `notificationProvider` de Refine) y `redirect` validado con el codec del destino.
- **Relevo de WP2.8**: N1 (todo o nada por entrada de primer nivel en `sanitizeQueryBuilderNode`), N2 (cada condición es un grupo "Condition N" con nombres fijos), N3 (`aria-describedby`/`aria-invalid` en todos los editores; foco tras añadir y quitar), N4 (radios en relación con `eq`/`ne`), N5 (tests de límites combinados, campo filtrable fuera de `queryBuilder`, comprobación de `parseListQuery` y vuelta a la página 1) y N6 (`commitDraft` por ref en el temporizador). N7 ya estaba resuelto (timeout de 20 s desde WP2.3); N8: `QueryBuilder` sigue sin exportarse del barrel.

#### Decisiones y desviaciones WP2.5 (2026-12-07)
Rama `wp/2.5-relation-managers`. Normativo: [`docs/protocol.md`](protocol.md) §16. Sin cambios en los contratos de `@fila-ts/core`.
- **Servidor** (`packages/nest/src/relations/relations.service.ts` + `GET :id/relations/:relation` en `controller.factory.ts`): `FilaRelationsService.list` sigue el orden §16: manager en `whitelist.relationManagers` y parseo de `:id` (404) → padre dentro de su `scope` con `operation: 'get'` (404) → policy `view` del padre (403) → policy `viewAny` del destino (403, antes del query) → `parseListQuery` contra la whitelist del destino (400) → `scope` del destino (`operation: 'relation'`) combinado con AND con `{ [foreignKey]: parentId }` (no eliminable por ningún filtro cliente) → `findMany` + `count` en transacción `RepeatableRead`. Los registros llevan `$abilities` del destino (salvo `listRecordAbilities: false`); si el destino tiene `controller: false`, devuelve `$abilities` todo en `false` (solo lectura).
- **UI y `listPath`**: `createFilaDataProvider.getList` acepta una ruta alternativa mediante el símbolo interno `FILA_LIST_PATH` (`listPathMeta(path)`), nunca mediante un string plano en `meta` (evita inyección desde la query string que Refine mezcla en `meta`), validada con `resolveCustomUrl` y sin query/hash. Al pasar por `useTable` con el `resource` destino, las mutaciones y actions sobre el destino invalidan automáticamente las listas de relation managers. Con `listPath` activo, `useResourceTable` desactiva la sincronización con la URL (`syncWithUrl: false`) para aislar el estado del manager de la página padre.
- **Solo lectura y `controller: false`**: `ResourceTable` añade `listPath`, `syncWithUrl`, `readOnly`, `disableRecordLinks`, `createHref` y `tableLabel`. En View con `readOnlyOnView: true` (por defecto) se ocultan create, header/bulk/row actions de escritura y selección, manteniendo los enlaces de View del destino. Si el destino tiene `controller: false` (ausente en `FilaPanel.resources` o en un `_me` cargado) se aplican `readOnly` y `disableRecordLinks` en View y Edit (sin enlaces ni acciones). Si `_me` deniega `viewAny` del destino, el manager se omite (sin disparar 403); durante `abilities.status === 'loading'` espera a `_me`.
- **Prefill de create (`?<foreignKey>=<id>`)**: `readCreatePrefill` lee únicamente campos `belongsTo` del resource y los parsea con el codec `id.parse` del destino (ignorando valores inválidos o claves ajenas); `ResourceForm` lo aplica en `create` solo cuando `pathname` coincide con la ruta de create (seguro bajo `<Activity>`).
- **Archivos fuera de la lista de 2.5**: `packages/nest/src/{fila.module.ts,index.ts,fila.module.test.ts}` (registro/export de `FilaRelationsService` y ruta en test); `packages/react/src/{data/data-provider.ts,index.ts}` (`FILA_LIST_PATH`/`listPathMeta`, indexado de destinos de `relationManagers` y barrel); `packages/react/src/actions/action-buttons.tsx` (`createHref?` en `ResourceListActions`); `packages/react/src/{actions/use-cached-record.ts,routing/route-access.tsx}` (filtrar `queryCache.subscribe` a eventos `updated`/`removed` de la clave `one` correspondiente: evita el aviso de React 19 `setState` durante el render al montar `ResourceTable` dentro de Edit); `apps/example-resources/src/{orders.ts,resources.test.ts}` (`customerId: intId().schema` rompe la TDZ del ciclo ESM `customers ↔ orders`, y aserción de whitelist); `apps/example-api/test/{fila-auth-order,fila-form-rules,fila-policy-rules}.e2e-spec.ts` (adaptados a la comprobación de identidad de `relationManagers.orders` en `registry.ts`), más las suites nuevas `apps/example-api/test/fila-relations.e2e-spec.ts` y `apps/example-web/e2e/relation-managers.spec.ts`.

#### Decisiones y desviaciones WP2.6 (2026-12-07)
Rama `wp/2.6-search-soft-deletes`. Normativo: [`docs/protocol.md`](protocol.md) §17 y §18. Sin cambios en los contratos de `@fila-ts/core`. Migración Prisma #1: `20261207175646_customer_deleted_at` (`Customer.deletedAt DateTime?`).
- **Búsqueda global (`GET /_search`, §17)**: `FilaSearchService` + `createSearchController` (registrado antes de los controladores de resources y del fallback, bajo `FilaGuard` y `FilaExceptionFilter`). Recorre los resources en el mismo orden de navegación que `navigationFromResources`, excluye `controller: false`, evalúa `viewAny`, aplica `scope` con `operation: 'search'`, excluye papelera si `softDeletes`, compila `compiler.globalSearch` (respetando `splitSearchTerms` y `limit`, ordenado por `recordTitle` asc + `id` asc), omite grupos vacíos y detalles `null`, usa `#<id>` si el título está vacío y trunca `title` y `details` a `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` respetando pares sustitutos UTF-16.
- **Soft deletes (§18)**: retirado el rechazo de `softDeletes` en `registry.ts` y añadidos hooks `beforeRestore`/`afterRestore`. El compiler soporta `trashed=without|with|only` en listas y valida `softDeletes`/`globalSearch` contra la metadata al arrancar. `DELETE /:id` y `POST /bulk/delete` marcan `deletedAt` (`operation: 'delete'`/`'bulkDelete'`) solo sobre activos (`404` si ya está en papelera); `PATCH`, `DELETE` y acciones custom sobre registros en papelera devuelven `404` (y una acción custom que manda el registro a papelera devuelve `record: undefined`). `GET /:id` y `GET /:id/relations/:relation` aceptan registros/padres en papelera. `options/:relation` excluye papelera por defecto/`?search=` y la incluye en `?ids=`; escribir una FK a un destino en papelera da `422`. `restore` y `forceDelete` corren en `FilaActionsService` (fila y bulk en `RepeatableRead`, abilities `restore`/`restoreAny`/`forceDelete`/`forceDeleteAny`, hooks `beforeRestore`/`afterRestore` con `operation: 'restore'` y `beforeDelete`/`afterDelete` con `operation: 'forceDelete'`, `P2002` → `422`, `P2003` → `409`).
- **UI**: `<GlobalSearch />` (Cmd+K / Ctrl+K, debounce, navegación por teclado y salto a View) montado en el topbar (`AdminHeader`/`AdminShell`/`PanelLayout`). `createFilaDataProvider.getMany` añade `trashed=with` solo si `resource.softDeletes` está definido. `ResourceTable` expone el filtro de papelera (`Trash`: `Without trashed` / `With trashed` / `Only trashed`, sincronizado en `?trashed=`), estilo atenuado (`data-trashed="true"`) y las acciones built-in `restore`/`forceDelete` en fila, selección bulk (filtrando por `appliesTo`) y cabecera de View.
- **Ejemplo**: `Customer.deletedAt` en Prisma, `customers` con `softDeletes: true` y `globalSearch: { details: ['email', 'phone'] }`, y reglas `restore`/`restoreAny`/`forceDelete`/`forceDeleteAny` para `admin` en `apps/example-api/src/fila/policies.ts`.
- **Archivos fuera de la lista de 2.6**: `packages/nest/src/{fila.module.ts,index.ts,fila.module.test.ts}` (registro/export de `FilaSearchService`/`createSearchController` y aserciones de tests); `packages/react/src/{index.ts,panel/panel-layout.tsx,actions/action-buttons.tsx,actions/use-action-runner.ts}` (exports del barrel, montaje de `<GlobalSearch />` en `PanelLayout`, botones/iconos built-in `restore`/`forceDelete` en `RecordPageActions`/`ActionButton`, y mensajes de error 422 por campo en `actionErrorMessage`); `apps/example-resources/src/resources.test.ts` (aserciones actualizadas de `customers`); `apps/example-api/test/{customers,fila-policies}.e2e-spec.ts` + nuevas suites `fila-global-search.e2e-spec.ts` y `fila-soft-deletes.e2e-spec.ts`; `apps/example-web/e2e/resource-table.spec.ts` + nueva suite `search-soft-deletes.spec.ts`.

#### Decisiones y desviaciones WP2.7 (2026-12-07)
Rama `wp/2.7-file-upload`. Migración Prisma #2: `20261207183625_user_avatar` (`User.avatar String?`).
- **Desviación de contrato en `packages/core/src/resource/**`** (primer commit `be7a74a`, previsto en la tabla de §7):
  - Nuevo tipo de campo de formulario `FileField`: `{ type: 'file', name, accept, maxSize, multiple? }` cuyo valor es la clave opaca guardada (`string`, o `string[]` con `multiple: true`).
  - Validación en `defineResource` (`accept` no vacío con patrones MIME `type/subtype` o `type/*` sin `*/*`; `maxSize` entero positivo en bytes; `multiple` booleano) y en `deriveWhitelist` (input `string` para simple, `z.array(z.string())` para `multiple`). Excluido de `ActionField` / `checkActions` (las actions no tienen endpoint de subida en Fase 2).
  - Helpers y schemas de contrato en `packages/core/src/resource/file-upload.ts`: `uploadPath`, `uploadResponseSchema` (`{ key, name, size, type }`), `uploadUrlResponseSchema` (`{ url }`), `isValidMimePattern`, `normalizeMimeType`, `matchesMimeType`, `findFileField`, `findFileFields`, `MAX_UPLOAD_FILENAME_LENGTH`.
- **Servidor (`packages/nest/src/storage/**`)**:
  - Adapter `FilaStorage { put, url, delete }` en `FilaModuleOptions.storage` (obligatorio en `onModuleInit` si algún resource declara un campo `file`), junto con `getUserId?` y `uploadTtlMs?` (por defecto 1 h).
  - `POST /:resource/uploads/:field` (multipart, sin interceptor multer): orden 401 (`getUser`) → 404 (campo `file` / registro `?id=` en scope) → 403 (`create` o `update` con `?id=`, más `field.<campo>`) → **solo después** parseo streaming en `multipart.ts` con límite de bytes por campo (`413 payload_too_large`), validación de `Content-Type: multipart/form-data` (`415`), MIME contra `accept` y firmas binarias (magic bytes PNG/JPEG/GIF/WebP/AVIF/PDF → `422`). Devuelve `{ key, name, size, type }` (201).
  - `GET /:resource/uploads/:field?key=<key>` → `{ url }` (vía `storage.url(key)`), autorizado solo para el dueño de una subida pendiente de ese `(resource, field)` o para un usuario con `scope` + `view` sobre el registro que almacena esa clave.
  - Claves opacas no adivinables (256 bits CSPRNG `base64url`). En `POST`/`PATCH`, `FilaResourceService` reserva cada clave nueva (exigiendo coincidencia de usuario, resource, campo y `recordId` si se subió con `?id=`; `422` si es ajena o desconocida), revierte la reserva si la transacción falla (permite reintentar tras un 422 de formulario), consume el ticket tras el commit y borra en mejor esfuerzo las claves reemplazadas o de registros eliminados de forma permanente.
- **Cliente (`packages/react/src/form/file-field.tsx`)**: `FileFieldControl` integrado en `FormFieldRenderer`/`ResourceForm` con prevalidación de tamaño/tipo, subida multipart mediante `createFilaDataProvider` (que ahora envía `FormData` sin forzar `application/json`), vista previa inmediata (object URL) y persistida (`GET /:resource/uploads/:field?key=`), y eliminación.
- **Ejemplo**: `LocalFilaStorage` en `.uploads/` (git-ignored) + `UploadsController` (`GET /api/uploads/:key` con `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` y `Cross-Origin-Resource-Policy: cross-origin`), `avatar` en `users` y pruebas e2e de API y Playwright.
- **Archivos fuera de la lista de 2.7**: `.gitignore` (`.uploads/`); `packages/core/src/index.ts` (exports del barrel); `packages/nest/src/{contracts.ts,fila.module.ts,index.ts,fila.module.test.ts,module/constants.ts,module/fila.guard.ts,module/resource.service.ts}` (`FilaModuleOptions.{storage,getUserId,uploadTtlMs}`, registro/exports de `FilaUploadService`, metadato `FILA_MULTIPART` para que `FilaGuard` no exija JSON en rutas multipart, aserción de rutas y ciclo reservar/commit/limpiar claves en `FilaResourceService`); `packages/react/src/{data/data-provider.ts,index.ts}` (soporte `FormData` en `request()` y exports del barrel); `apps/example-api/test/{users,fila-uploads}.e2e-spec.ts` y `apps/example-web/e2e/file-upload.spec.ts`.

### Cierre de Fase 2 para el primer consumidor (Prime D2D), 2026-12-07

Instrucción de Enrique (2026-12-07): terminar fila-ts para cubrir todos los casos de uso del admin de D2D (evaluación en `prime-d2d/docs/research/fila-ts-evaluation.md`). Subtareas Opus (high) en worktrees, máximo 3 a la vez desde el 2026-12-07 (antes 5; se agotó el límite de uso de la cuenta); cada commit con autor y committer `enriquemunozdev <enriquemunozdev@gmail.com>`, sin trailers; merge solo a `main` local (el push lo hace el orquestador de D2D). BDs propias por lane (`fila_dev_<lane>`/`fila_test_<lane>` en DBngin :5432) y puertos e2e propios.

| Ola | Lane | Rama | BD / puertos e2e | Estado |
|---|---|---|---|---|
| 1 | **WP2.9** campos: inputs virtuales write-only, `type: 'password'`, scope de options por relación (protocolo §19) | `wp/2.9-fields` | `wp29` / 4821, 3821 | implementada (`1c3d6ec`, 6 commits; `virtual: [...]` + `context.virtual`, `type: 'password'`, `relations.<belongsTo>.scope`; migración `user_password_hash`); revisión (`review/wp2.9-fields`, `e4280d0`): listo con condiciones; 1 Serious (S1: submit nativo GET antes de hidratar pone el password en la URL), 4 Minor (hash malformado acepta cualquier password, password en la caché de mutaciones, `confirm.name` sobre una columna, scrypt bajo OWASP), 7 Nit; fixes en la misma lane (`011312c`) → **mergeada** (`d8adb16`; conflictos con WP2.12 resueltos: el resolver compartido recibe el plan de passwords) |
| 1 | **WP2.10** export CSV en streaming + tope de página configurable (protocolo §20, §7) | `wp/2.10-export` | `wp210` / 4822, 3822 | implementada (`e63f0fb`, 11 commits; `GET`/`HEAD /:resource/export/csv`, ability `export`, tope 422 `export_too_large`, `maxPerPage` ≤ 1000); revisión (`review/wp2.10-export`, `3188479`): listo con condiciones; 2 Serious (S1 keyset sobre enums usa el orden del schema, no el de Postgres; S2 cursor DateTime truncado a ms en columnas de µs), 3 Minor (columnas de relación ignoran la policy del destino, prefijo `'` visible, errores en modo navigate), 9 Nit; fixes en la misma lane (`1856761`: orden de enums leído de Postgres, OFFSET seguro para claves no verificables, fallo explícito si las filas se mueven, columnas de relación exigen `viewAny` del destino, `formulaGuard: false`) → **mergeada** (`43a48be`) |
| 1 | **WP2.11** densidad táctil, layout responsive, embebido en host (capa CSS, tokens `--fila-*`) | `wp/2.11-touch-embed` | `wp211` / 4823, 3823 | **mergeada** (`a2a8b66`; solo UI, sin revisión propia: entra en el Gate F2) |
| 1 | Revisión diferida WP2.2 actions → `docs/reviews/wp2.2.md` + tests `it.fails` | `review/wp2.2-actions` | `rv22` / 4824, 3824 | **mergeada** (`4706550`): listo con condiciones; 2 Serious (S1 header actions ignoran el scope, S2 row action devuelve el record sin `view`), 6 Minor, 10 Nit; tests `it.fails`/`test.fail` → lane F |
| 1 | Revisión diferida WP2.4 forms reactivos → `docs/reviews/wp2.4.md` + tests `it.fails` | `review/wp2.4-form-rules` | `rv24` / 4825, 3825 | **mergeada** (`7e24363`): listo con condiciones; 3 Serious (F1 fixed point pierde valores, F2 claves fuera de `update` desbloquean campos, F3 modal valida campos ocultos), 2 Minor, 3 Nit; tests `it.fails` → los voltea la lane F |
| 2 | **WP2.12** (lane F) fixes de las revisiones WP2.2 y WP2.4 | `wp/2.12-review-fixes` | `wp212` / 4826, 3826 | implementada (`6c0c60d`, 9 commits): todos los Serious de ambas revisiones + Minors baratos; abiertos M4 `ctx.update()`, N3, N5, N6, N7, N9, N10; re-check: **merge** (sin Blocker/Serious nuevos; Minor R2 bloqueo en cliente con ciclos de reglas, R3/R4 promesas de §14.2 demasiado fuertes) → **mergeada** (`4fb6978`, `bc3ae32`) |
| 2 | Revisión diferida WP2.5 + WP2.6 → `docs/reviews/wp2.5.md`, `wp2.6.md` | `review/wp2.5-2.6` | `rv256` / 4830, 3830 | **mergeada** (`17834c4`): WP2.5 listo (3 Minor); WP2.6 listo con condiciones (S1: force delete deja los ficheros descargables; 6 Minor) → fixes en WP2.14 (S1) y WP2.15 (resto) |
| 2 | Revisión diferida WP2.7 → `docs/reviews/wp2.7.md` | `review/wp2.7-upload` | `rv27` / 4831, 3831 | **mergeada** (`a8eabaa`): listo con condiciones; 5 Serious (huérfanos sin limpieza, desalojo global, tipo declarado por el cliente → SVG con script, ficheros públicos sin documentar, sin docs), 6 Minor → fixes en WP2.14 |
| 2 | **WP2.13** (lane G) visibilidad de campos en lectura por rol (protocolo §21) | `wp/2.13-read-visibility` | `wp213` / 4832, 3832 | en curso |
| 2 | **WP2.14** fixes de WP2.7 + WP2.6 S1 (protocolo §22) | `wp/2.14-upload-fixes` | `wp214` / 4833, 3833 | implementada (`9a72b1c`): tipo por contenido, ficheros privados con URL firmada, límites por usuario sin desalojo, barridos de huérfanos, limpieza tras commit en force/bulk delete, store de pendientes enchufable, `X-Fila-Upload`, parser multipart propio (core: `UPLOAD_REQUEST_HEADER`, `uploadUrlResponseSchema` con `name`/`type`/`size`); re-check en curso (`review/wp2.14-recheck`, `rc214` / 4836, 3836) |
| 2 | **WP2.15** fixes de WP2.5/WP2.6 | `wp/2.15-relations-search-fixes` | `wp215` / 4834, 3834 | **mergeada** (`019f2f6`): `$abilities` según papelera (core: `isTrashedRecord`, `RecordAbilityOptions.trashed`, aditivo, aceptado por el orquestador), `returnTo` validado en relation managers, Cmd+K accesible, búsqueda filtra por `view`, migración de ejemplo `customer_email_unique_active` (índice único parcial); abiertos 2.6 N1/N2 (tras WP2.13), N3 (mínimo de 2 caracteres: decide el Gate F2) |
| 2 | **WP2.16** (lane I) encaje con D2D: análisis de huecos y features generales + ejemplo equivalente | `wp/2.16-consumer-fit` | `wp216` / 4835, 3835 | en curso |
| 2 | Resto: (re-check por otra subtarea) · G: visibilidad de campos en lectura por rol · H: revisiones diferidas 2.5/2.6/2.7 y fixes · I: encaje con D2D (ejemplo equivalente) · J: Gate F2 · K: paquetes `0.1.0` en tarballs, tag local, changelog, smoke test CJS Nest 12 + Next 16 en Node 22.12 y 26 | — | — | pendiente |

#### Desviaciones WP2.9–WP2.11 (2026-12-07)

- **WP2.9**: los campos virtuales son una lista en el resource (`virtual: [...]`), no un segundo schema; `context.virtual` tipado laxo (`Readonly<Record<string, unknown>>`). El scope de options por relación es un `where` de Prisma del servidor validado con `assertWhere`, no filtros del protocolo; los filtros no se restringen por él. `targetScope: 'replace'` descarta el scope del destino (incluida la tenencia): documentado como riesgo. El hash de ejemplo (`scrypt$N$r$p$salt$key`, N=2¹⁷) vive en el ejemplo, no en un paquete.
- **WP2.10**: endpoint `GET`/`HEAD /:resource/export/csv`, opt-in por resource; el tope de filas rechaza por adelantado (422 `export_too_large`) en vez de truncar; `HARD_MAX_PER_PAGE` = 1000 y los ids de bulk siguen al tope de página. WebKit iPad opt-in con `PLAYWRIGHT_WEBKIT=1` en su spec.
- **WP2.11**: sin capa CSS propia con nombre: el CSS va en las capas `theme`/`base`/`utilities` de Tailwind más un guard sin capa `[data-fila-scope] [data-slot] { all: revert-layer }`; los portales se montan dentro de la raíz del panel; tokens renombrados a `--fila-*` (**rompe** el theming por nombres shadcn; tabla de mapeo en `usage.md`); `MOBILE_BREAKPOINT` pasa a 1024 (`lg`); prioridades de columna no hechas (necesitan una opción de columna en core: propuesta); densidad `compact` no hecha. El script `tokens:namespace` excluye los tests.

## 8. Fase 3 — DSL y ecosistema

- **3.1 DSL fluida** (Opus): `text('name').required()` y demás builders sobre el modelo v0, sin romperlo; codemod o migración de los resources de ejemplo.
- **3.2 Widgets** (stats, charts) — **3.3 Import/Export CSV** — **3.4 Multi-tenancy** — **3.5 i18n (es/en)**.
- **3.6 CLI generador**: `fila make:resource Order --generate` desde la metadata de Prisma.
- **3.7 Calidad y release**: CI (GitHub Actions), changesets, publicación npm `@fila-ts/*`, sitio de docs, app de ejemplo como template.

## 9. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Refine se abandona o rompe con Next o React futuros | Acoplamiento aislado en `packages/react/src/{data,panel}`; la API pública no expone tipos de Refine. |
| Prisma 8 cambia APIs | Prisma solo vive en `packages/nest/src/{query,prisma}`; spike de upgrade en la Fase 3. |
| Lanes paralelas en conflicto | Propiedad de rutas, contratos congelados por fase, ≤ 4 lanes y lockfile regenerado al integrar. |
| Sobre-abstracción temprana | La DSL fluida espera a la Fase 3; la Fase 1 usa objetos planos validados por tipos. |
| Seguridad de filtros (inyección de campos o relaciones) | Whitelist derivada del resource, tests de ataque en WP1.1 y revisión de seguridad en el gate F1. |
| Deriva de calidad entre modelos | Revisión cruzada obligatoria, briefs con criterios verificables y comandos de verificación. |

## 10. Cómo arrancar

1. Usuario: completar los prerrequisitos de §4.
2. Orquestador (Opus): commit del estado actual en `main`.
3. Lanzar S1, S2 y S3 en paralelo (Opus, worktree, rol `research`).
4. Con los tres reportes: WP0.1 (orquestador) → WP0.2 (subtarea) → revisión → gate F0.
5. Continuar con la Fase 1 según §6.
