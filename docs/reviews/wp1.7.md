# Revisión WP1.7 · Integración (cierre de Fase 1)

- **Alcance**: `origin/main...origin/wp/1.7-integration` (`6b2b88d..6b5bf5b`, 10 commits, 92 archivos,
  +863 / −6 425): migración de `customers` a `FilaModule` y borrado del CRUD manual de WP0.2 en API
  (`CustomersModule`, `PrismaExceptionFilter`, `SchemaValidationPipe`, `src/common/**`) y web
  (`app/admin` de WP0.2, `components/{admin,ui}`, `lib/**`, `resources/customers`, `/panel` pasa a
  `/admin`), 4º resource `users` (`apps/example-resources/src/users.ts`, 42 líneas + 2 en `index.ts`)
  y migración de `resources.test.ts` a la metadata de `fila-prisma-generator` (borrando el lector
  `prisma-schema.ts`), cambio de contrato en codecs de id de `@fila-ts/core` (`Required` para
  `undefined`/`null`, `protocol.md §8`), arreglo del test intermitente de `DatePicker`, suites
  Playwright sobre `/admin` + `admin-smoke.spec.ts`, guía `docs/usage.md`, análisis de patrones → DSL
  en `docs/PLAN.md §6`, `README.md` y `docs/WORKPLAN.md`.
- **Revisor**: revisor adversarial nuevo de otra familia de modelos (Gemini; implementación hecha por
  Claude). Fecha: 2026-12-06.
- **Veredicto**: **merge tras arreglar I1–I5** (sin bloqueantes **B**). La integración cumple el
  criterio de cierre de Fase 1: `users` cuesta 42 líneas en un archivo + 2 en `index.ts` sin código de
  API ni archivos de ruta; el build, lint, typecheck y toda la batería de tests (unit, integración
  Nest, e2e API y Playwright) pasan en verde; `customers` servido por `FilaModule` mantiene las
  garantías de validación, whitelist, escape `LIKE`, unique 422, FK en uso 409 e ids mal formados 404;
  y `users` no expone ni permite escribir campos sensibles (verificado incluso simulando `passwordHash`
  y `apiToken` en el modelo). Los probes adversariales y la comparación contra WP0.2 sacaron cinco
  hallazgos importantes (**I1–I5**): una regresión UX en `PlaceholderShow` (botón `Edit` activo en 404)
  junto a cobertura E2E perdida de WP0.2 (dark mode, 422 `email`, vaciado de `phone`), cobertura e2e
  muy fina en `users.e2e-spec.ts` + mensajes de campo faltantes en `users.input`, asimetría de
  `filterSchema`/`bulkRequestSchema` y falta de reexport de `ID_REQUIRED_MESSAGE` en `@fila-ts/core`,
  pasos omitidos y advertencias de seguridad faltantes en `docs/usage.md`, y una restricción
  arquitectónica ausente en el análisis DSL de `docs/PLAN.md §6` (no acoplar/filtrar `filaMetadata`
  al bundle cliente).

## 1. Verificación ejecutada

BD aislada `fila_test_wp17rev` en el contenedor Postgres 17 de OrbStack (`pnpm db:up`, `:54320`,
contexto `orbstack`, sin Docker Desktop y sin tocar `fila_dev` ni `fila_test`), puertos dedicados API
`4690` / web `3690`, `E2E_NEXT_DIST_DIR=.next-e2e-wp17rev`, y `.env` local temporal en
`apps/example-api`.

| Qué | Resultado |
|---|---|
| `pnpm i --frozen-lockfile` | ✅ lockfile al día, supply-chain OK |
| `pnpm turbo build typecheck lint test --force` | ✅ 27/27 tareas. Tests: `core` 466, `nest` 290, `react` 368, `example-resources` 25, `contract-tests` 3, `example-api` 1 |
| `E2E_API_PORT=4690 E2E_WEB_PORT=3690 E2E_NEXT_DIST_DIR=.next-e2e-wp17rev pnpm e2e` | ✅ 7/7 tareas: `@fila-ts/nest` 68/68, `@fila-ts/example-api` 111/111, Playwright (`@fila-ts/example-web`) 31/31 |
| Probe temporal en `@fila-ts/core` (codecs de id `int`/`uuid`/`string` en `schema`/`filterSchema`/`bulkRequestSchema`/`parseListQuery`/`deriveUpdateSchema`, barrel exports, y 5º resource `order-items` siguiendo `docs/usage.md`) | ✅ 4/4 ejecutados; detectado **I3** (`filterSchema`/`bulkRequestSchema` y `ID_REQUIRED_MESSAGE` sin reexportar) y confirmada validez del alta de resource en `docs/usage.md` |
| Probe temporal HTTP + Postgres en `apps/example-api` (7 tests: `LIKE` `%`/`_`/`\`, ids mal formados en GET/PATCH/DELETE, bytes NUL, 415 non-JSON, >8 términos, `$search` en filters, bulk coercion, mass-assignment y `PATCH {}` en `users`, `Required` en `orders`, y mock `User` con `passwordHash`/`apiToken` en `FilaModule`) | ✅ 7/7; confirmada defensa en profundidad de `users` y garantías de `customers`; detectado comportamiento de validación body-antes-de-id y huecos de `users.e2e-spec.ts` (**I2**) |
| Probe temporal en Chrome real vía Playwright (`/admin`: `orders/create` con `belongsTo` vacío → `Required`, `customers` duplicado 422 + vaciado de `phone` → `{ phone: null }`, `users` validación cliente + duplicado 422 + `PATCH` parcial conservando `role: 'admin'`, `PlaceholderShow` en 404 y menú de tema oscuro) | Confirmado **I1** (`PlaceholderShow` muestra enlace `Edit` activo en `/admin/customers/999999`), verificados `Required`, `phone → null`, `users` y alternancia a clase `.dark` |

Al terminar se eliminaron los tres archivos de probe temporales, `apps/example-api/.env`,
`apps/example-web/.next-e2e-wp17rev`, los reportes de Playwright y la BD `fila_test_wp17rev`, y se
revirtió la modificación de Next en `apps/example-web/tsconfig.json`.

## 2. Hallazgos

No hay hallazgos bloqueantes (**B**).

### I1 · Regresión UX en `PlaceholderShow` sobre 404 (botón `Edit` activo) y cobertura E2E perdida al borrar `customers.spec.ts`

- **Dónde**: `packages/react/src/panel/placeholder-views.tsx:254-265`,
  `apps/example-web/e2e/admin-smoke.spec.ts:116-159`,
  `apps/example-web/e2e/panel-shell.spec.ts:52-55`.
- **Causa y escenario (verificado en Chrome real)**:
  1. Al retirar `CustomerShow` (WP0.2), `/admin/customers/:id` (y los demás resources) pasan a
     `PlaceholderShow`. En WP0.2, `CustomerShow` devolvía una pantalla de error sin acciones cuando
     `query.isError` era `true`; en `PlaceholderShow:256-260`, el enlace `Edit` del `PageHeader` se
     renderiza **siempre**, sin comprobar `result && !query.isError` (a diferencia de
     `ResourceForm:357`). Al abrir `/admin/customers/999999`, se muestra `"Customer not found"` junto
     a un botón `Edit` clickable que lleva a `/admin/customers/999999/edit` (probe Chrome:
     `PlaceholderShow 404 Edit link count: 1`). *(La falta de botón `Delete`, formato de fechas y
     `Card` frente a `CustomerShow` es delta previsto hasta WP2.3 infolists, pero el `Edit` en 404 es
     un defecto inmediato.)*
  2. Al sustituir `apps/example-web/e2e/customers.spec.ts` (11 tests) por `admin-smoke.spec.ts` (4
     tests de happy path), se perdieron tres garantías E2E en navegador:
     - **Cambio real de tema oscuro**: `customers.spec.ts:255-260` pulsaba el control y verificaba la
       clase `.dark` en `<html>`. Ahora `panel-shell.spec.ts:54` solo comprueba que el botón es visible
       (`toBeVisible()`), y `resource-table.spec.ts:332` emula `colorScheme` sin interactuar con el
       menú.
     - **Validación cliente, 422 `unique` en `email` (`type: 'email'`) y vaciado de campo opcional
       nullable (`phone: '' → null`)** en UI: `resource-form.spec.ts` solo ejercita `products` y
       `orders` (ninguno tiene `type: 'email'` ni texto opcional nullable con regex), y
       `admin-smoke.spec.ts` solo hace el camino feliz de `customers` y `users`.
     - **Filtros `text` (`email`) y `ternary` nullable (`phone`) en `customers`**: la suite restante
       solo prueba `dateRange` en `customers` (los filtros `text` y `ternary` solo se prueban sobre
       `products.sku` y `products.active` no nullable).
- **Arreglo sugerido**:
  - En `packages/react/src/panel/placeholder-views.tsx:256`, renderizar el enlace `Edit` solo cuando
    `!query.isError && Boolean(result)`.
  - En `apps/example-web/e2e/panel-shell.spec.ts`, añadir la interacción con el menú de tema (`Dark`
    → `html.dark` → `Light`).
  - En `admin-smoke.spec.ts` (o `resource-form.spec.ts`), añadir al menos un caso de 422 `unique` sobre
    `email` (en `customers` o `users`) y un caso de vaciado de `phone` en edición confirmando
    `PATCH { phone: null }`.

### I2 · `users.e2e-spec.ts` cubre muy poco para ser el 4º resource nuevo y `users.input` omite mensajes de campo requerido

- **Dónde**: `apps/example-api/test/users.e2e-spec.ts:1-91`,
  `apps/example-resources/src/users.ts:18-22`.
- **Causa y escenario**:
  - `users` es el único resource nuevo de WP1.7 y la referencia de `docs/usage.md`, pero
    `users.e2e-spec.ts` solo tiene 2 tests y no verifica contra Postgres real:
    1. que `PATCH /api/admin/users/:id` con `{}` o solo `{ name }` mantiene `role: 'admin'` en BD (no
       lo resetea al default `'editor'`; hoy solo hay un unit test en `resources.test.ts:215`);
    2. que el envío de campos extra o sensibles (`id`, `passwordHash`, `createdAt`, `updatedAt`) en
       `POST`/`PATCH` se descarta y las respuestas solo contienen las 6 claves de `schema`;
    3. que `PATCH` con email duplicado (distintas mayúsculas) responde 422 `code: 'unique'` bajo
       `errors.email`;
    4. que ids mal formados (`007`, `abc`) responden 404 en `GET`/`PATCH`/`DELETE`, `sort=role` /
       `sort=updatedAt` responden 400, `options/:relation` responde 404 y `POST /bulk/delete` funciona
       y rechaza payloads inválidos.
  - Además, en `apps/example-resources/src/users.ts:19-20`, `name` y `email` usan `z.string()` sin
    `{ error: 'Name is required' }` / `{ error: 'Email is required' }`, por lo que `POST /api/admin/users`
    con `{}` devuelve el texto técnico de Zod (`"Invalid input: expected string, received undefined"`),
    a diferencia de `customers.ts:11,16`, `products.ts:22,27` y `orders.ts:33`.
- **Arreglo sugerido**:
  - Ampliar `apps/example-api/test/users.e2e-spec.ts` con tests para `PATCH {}` sobre un `admin`,
    claves extra ignoradas en `POST`/`PATCH`, `PATCH` duplicado de email, ids mal formados (404),
    whitelist de `sort`/`filters` (400), `options/:relation` (404) y `bulk/delete`.
  - Añadir `{ error: 'Name is required' }` y `{ error: 'Email is required' }` en
    `apps/example-resources/src/users.ts:19-20`.

### I3 · Asimetría en `IdCodec.filterSchema` / `bulkRequestSchema` y `ID_REQUIRED_MESSAGE` sin reexportar en `@fila-ts/core`

- **Dónde**: `packages/core/src/protocol/ids.ts:38-42, 92-102, 128-135, 145-152`,
  `packages/core/src/index.ts:25-34`.
- **Causa y escenario (verificado con probe en `@fila-ts/core`)**:
  1. `uuidId()` (`:102`) y `stringId()` (`:135`) reutilizan `schema` como `filterSchema`, mientras
     `intId()` (`:69-80`) lo envuelve en `z.union([schema, ...], { error: INT_MESSAGE })`:
     - `intId().filterSchema.safeParse(null)` → `"Expected a positive integer id (1–2147483647)…"`,
     - `uuidId().filterSchema.safeParse(null)` → `"Required"`,
     - `stringId().filterSchema.safeParse(null)` → `"Required"`.
     `parseListQuery` hoy no expone esa diferencia porque trata `eq: null` como filtro vacío e
     `in: [null]` como `"Empty values are not allowed in a list"` antes de `filterSchema`, pero
     `IdCodec.filterSchema` es API pública exportada y contradice `docs/protocol.md §8` (*"En un
     cuerpo, un id ausente…"*).
  2. `bulkRequestSchema(codec)` usa `z.array(codec.schema)`, así que `POST /:resource/bulk/delete` con
     `{ ids: [null] }` responde `errors: { "ids.0": ["Required"] }` en los tres codecs en vez del
     mensaje de formato (en una lista de ids, `null` es un elemento inválido, no un campo ausente).
  3. `ID_REQUIRED_MESSAGE` se declara `export const` en `ids.ts:38`, pero **no se reexporta** en
     `packages/core/src/index.ts:25-34` (ni se documenta en `packages/core/README.md`).
- **Arreglo sugerido**:
  - Reexportar `ID_REQUIRED_MESSAGE` en `packages/core/src/index.ts` (o quitarle `export` si se desea
    interno).
  - Construir `filterSchema` en `uuidId()` y `stringId()` con el mensaje de formato fijo (sin
    `typeError`), igualando los tres codecs.
  - En `bulkRequestSchema`, usar el schema con mensaje de formato para los elementos de `ids` (o
    documentar explícitamente el caso `[null]` en `docs/protocol.md §8`).

### I4 · `docs/usage.md`: requisitos omitidos en "One-time setup" y nota de seguridad ausente en el ejemplo `users`

- **Dónde**: `docs/usage.md:41-125, 191-218`.
- **Causa y escenario**:
  - **Añadir un resource sobre el monorepo siguiendo §"Adding a resource" funciona de verdad**
    (verificado con probe creando `order-items` sobre `OrderItem` contra la metadata generada real).
  - En cambio, si un desarrollador sigue §"One-time setup" en un proyecto nuevo, faltan pasos clave:
    1. **API (`:41-91`)**: menciona `app.setGlobalPrefix('api')` pero omite
       `app.enableCors({ origin, credentials: true })` (`apps/example-api/src/configure-app.ts:6`),
       imprescindible cuando web y API corren en distinto origen.
    2. **Web (`:93-124`)**: dice *"Global stylesheet (Tailwind v4): `@import "@fila-ts/react/styles.css";`"*
       sin indicar que el host también debe definir los tokens CSS de shadcn (`--background`,
       `--primary`, `--sidebar`, etc., ver `apps/example-web/src/app/globals.css`), añadir
       `suppressHydrationWarning` en `<html>` para `next-themes`, e instalar las peer dependencies de
       `@fila-ts/react` (solo enlazadas en la línea 9).
    3. **Envolver con `defineResourceServer` (`:214-217`)**: no advierte que en `filaOptions.resources`
       el wrapper **reemplaza** a `users` dentro del array (si se añade junto a `exampleResources`,
       `FilaModule` falla al arrancar por resource duplicado).
    4. **Seguridad de `users` en producción (`:141-218`)**: siendo `users` la receta estrella de la
       guía, conviene añadir una advertencia explícita para apps reales: (a) nunca incluir
       `passwordHash` ni tokens en `schema` ni `input`; (b) restringir la escritura de `role`
       (escalada de privilegios) y el auto-borrado con `defineResourceServer` (o policies en WP2.1) en
       lugar de dejar `role` libremente editable como en la demo.
- **Arreglo sugerido**:
  - Completar §"One-time setup" con CORS (`credentials: true`), requisitos de tokens CSS /
    `suppressHydrationWarning` / peers, aclarar el reemplazo en `resources` para `defineResourceServer`
    y añadir una nota breve de seguridad en la sección `users`.

### I5 · Análisis de patrones → DSL en `docs/PLAN.md §6`: riesgo de acoplamiento y fuga de `filaMetadata` al bundle cliente

- **Dónde**: `docs/PLAN.md:216-239` (puntos 1, 2, 3, 5 y 8).
- **Causa**:
  - La medición por resource (67 / 73 / 98 / 42 líneas) y la decisión de esperar a Fase 3 (5–10
    resources reales) son acertadas, pero cuatro propuestas (**#2** derivar record `schema`, **#3**
    enums, **#5** `max` desde `@db.VarChar(n)`, **#8** `money`/`decimal` desde `nativeType`) plantean
    leer la metadata del generador desde la definición compartida del resource.
  - Hoy `@fila-ts/example-resources` es **isomórfico** y **no** importa `filaMetadata` (que solo vive
    en el servidor y en los tests). Si la DSL de Fase 3 leyera `filaMetadata` en runtime dentro del
    paquete compartido:
    1. invertiría la dirección de dependencias creando un ciclo (`example-api` → `example-resources` →
       `example-api/src/generated/fila`), y
    2. **expondría todo el esquema de BD** (todas las tablas, columnas sensibles omitidas como
       `passwordHash`, constraints y tipos nativos) en el bundle JS del navegador.
  - Además, en el punto **#2** falta dejar explícito que el `select` generado debe seguir siendo
    **estrictamente opt-in por campo declarado** (nunca "todas las columnas del modelo salvo
    excluidas") para no perder la garantía fail-closed ante nuevas columnas en Prisma; y en el punto
    **#1** (un solo builder de campo para schema + input + table + form) conviene notar su tensión con
    los layouts de Fase 2 (sections/tabs/wizards/reactividad en form frente a columnas y orden distinto
    en tabla, razón por la que Filament separa `form()` y `table()`).
- **Arreglo sugerido**:
  - Añadir una nota de restricciones de diseño al pie de la tabla en `docs/PLAN.md §6`: (a) separar
    cualquier artefacto cliente generado (p. ej. solo enums públicos o generación estática por CLI
    `make:resource --generate`, nunca `filaMetadata` en el bundle cliente) y mantener `select` opt-in;
    (b) contrastar la unificación del punto #1 con los layouts de Fase 2 antes de fijar la DSL.

---

### Menores (N)

- **N1 · Dependencias huérfanas `@refinedev/react-hook-form` y `@refinedev/react-table` sin uso en todo el repo**
  (`apps/example-web/package.json:22-23`, `packages/react/package.json:57-58, 75-76`,
  `apps/contract-tests/package.json:24-25`). Ningún archivo `.ts`/`.tsx` del monorepo importa ninguno
  de los dos paquetes tras borrar WP0.2 y el cambio de WP1.6 a `useForm` headless de `@refinedev/core`.
  Conviene retirarlos de `peerDependencies` de `@fila-ts/react` y de las apps (lo que además libera
  el pin heredado de TanStack Table v8 cuando se quiera evaluar v9).
- **N2 · `apps/example-api/test/playwright-seed.ts:46-48` no trunca `"Product"` ni `"User"`**. Si un
  test de `admin-smoke.spec.ts` o `resource-form.spec.ts` falla antes de borrar sus registros, quedan
  filas huérfanas entre ejecuciones en `fila_test` (comentado en `panel.spec.ts:7`). Incluir ambas
  tablas en el `TRUNCATE` (o sembrarlas determinísticamente) hace `fila_test` repetible.
- **N3 · Referencias menores desactualizadas tras eliminar WP0.2 y `/panel`**:
  - `CLAUDE.md:33` aún menciona `demo at /panel` e `In flight: WP1.7` (ya anotado en la desviación de
    WP1.7 para actualizar al mergear);
  - `apps/example-resources/src/customers.ts:5` sigue citando el archivo eliminado
    `apps/example-api/src/customers/customer.schema.ts` (*"so WP1.7 can swap it"*);
  - `packages/react/src/panel/default-views.ts:9-10` habla en futuro de WP1.5/WP1.6;
  - `apps/example-web/src/app/admin/example-panel.tsx:19` menciona solo `group "Shop"` (ahora también
    hay `"Settings"`).
- **N4 · Aserciones relajadas en `apps/example-api/test/customers.e2e-spec.ts:242-247, 291, 319-322`**.
  En P2002 (`POST`/`PATCH`), `errors.email` pasó de `['Has already been taken']` a
  `[expect.any(String)]` y en `PATCH` no comprueba `code: 'unique'`; además, los ids mal formados solo
  se verifican en `GET /:id` y no en `PATCH`/`DELETE` (verificado en probe que con cuerpo válido
  devuelven 404).
- **N5 · `next build` con `E2E_NEXT_DIST_DIR` sigue reescribiendo `apps/example-web/tsconfig.json`**
  (reproducido al ejecutar `pnpm e2e` con `.next-e2e-wp17rev`). La mejora ya anotada en WP1.5/WP1.7
  (`.next*/types/**/*.ts` o restaurar en el runner) evitaría ensuciar el árbol en cada ejecución.
- **N6 · `apps/example-web/e2e/admin-smoke.spec.ts:20` ignora todos los `Failed to load resource`**.
  Al ser una suite de happy path sin 4xx esperados, quitar esa excepción capturaría cualquier 404/500
  silencioso en los cuatro resources.

## 3. Verificación por área solicitada

| Área | Estado | Resumen y evidencia |
|---|---|---|
| **Garantías WP0.2 → WP1.7 (API y Web)** | ⚠️ Con huecos (**I1**, **N4**) | Validación 422 por campo, `_form`, 404 en edit, aviso de cambios sin guardar (incl. Back/Forward), `PATCH` parcial, whitelist 400, 409 en delete/bulk con FK y `scope` (cubierto en `fila-scope.e2e-spec.ts`) se mantienen intactos. En Web, `PlaceholderShow` tiene la regresión del botón `Edit` en 404 y se perdió cobertura E2E de dark mode, 422 `email` y vaciado de `phone` (**I1**). |
| **`customers` en `FilaModule`** | ✅ Sólido | Verificado en `customers.e2e-spec.ts` (29/29; el 30º test de WP0.2 era el rechazo de `ncontains`, hoy operador válido) + probe vivo: whitelist (`name` rechazado en filtro, `id`/`email`/`phone`/`createdAt` permitidos), escape `LIKE` (`%`, `_`, `\`), búsqueda multi-término, NUL → 422/400, 415 non-JSON, JSON roto → 400 `bad_request`, ids mal formados → 404 `not_found`, unique `email` → 422 `unique`, FK en uso → 409 `conflict` sin borrado parcial en bulk. |
| **Seguridad del resource `users`** | ✅ Seguro (mejorar tests/doc: **I2**, **I4**) | En `schema.prisma`, `User` solo tiene `id`, `email`, `name`, `role`, `createdAt`, `updatedAt` (sin hash ni tokens). Probado además con un modelo `User` simulado con `passwordHash` y `apiToken` en `FilaModule`: `select` y `createRecordSerializer` nunca los exponen (list/get/create/update/delete), `input`/`update` los descartan (mass assignment), la whitelist rechaza filtrar/ordenar por ellos (400), y `deriveTargetField` rechaza en arranque cualquier `belongsTo` que apunte `titleAttribute`/`searchable` a columnas fuera de `schema`. Nota esperada de demo: `role` es editable y `DEMO_USER` abre el panel sin auth hasta WP2.1. |
| **Contrato `Required` en `@fila-ts/core`** | ⚠️ Con ajuste (**I3**) | `intId`/`uuidId`/`stringId` reportan `'Required'` para `undefined`/`null` en `schema` (verificado en Chrome `/admin/orders/create` y en API `POST /api/admin/orders`), mantienen el mensaje de formato para tipos incorrectos y preservan `nullable()`/`deriveUpdateSchema`. Pendiente alinear `filterSchema` (`uuid`/`string` vs `int`), `bulkRequestSchema` con `[null]` y exportar `ID_REQUIRED_MESSAGE` en el barrel. |
| **Guía `docs/usage.md`** | ⚠️ Completable (**I4**) | §"Adding a resource" funciona tal cual (verificado con probe `OrderItem`); §"One-time setup" omite CORS (`credentials: true`), tokens CSS / `suppressHydrationWarning` / peers, el reemplazo en `resources` para `defineResourceServer` y advertencias de seguridad para `users`. |
| **Análisis patrones → DSL (`PLAN.md §6`)** | ⚠️ Bueno con matiz (**I5**) | Cuantificación veraz y prudencia correcta al esperar a Fase 3; falta explicitar la frontera servidor/cliente para no importar ni filtrar `filaMetadata` en el bundle de Next, mantener `select` opt-in y considerar la tensión de #1 con los layouts de Fase 2. |

## 4. Qué hacer antes del merge

1. **I1**: ocultar el enlace `Edit` en `PlaceholderShow` cuando `query.isError || !result`, y recuperar
   en Playwright el test de dark mode (click en el menú → `html.dark`) más 422 `email` / vaciado de
   `phone` en formulario.
2. **I2**: ampliar `apps/example-api/test/users.e2e-spec.ts` (mass assignment, `PATCH {}` sobre
   `admin`, `PATCH` duplicado, ids mal formados 404, whitelist `sort`, `bulk/delete`) y añadir
   mensajes `Name is required` / `Email is required` en `apps/example-resources/src/users.ts`.
3. **I3**: reexportar `ID_REQUIRED_MESSAGE` en `packages/core/src/index.ts` (o hacerlo privado) y
   alinear `filterSchema` de `uuidId`/`stringId` (y opcionalmente `bulkRequestSchema`) con `intId`.
4. **I4**: añadir a `docs/usage.md` CORS, tokens/peers/`suppressHydrationWarning`, la nota de
   reemplazo en `resources` para `defineResourceServer` y la advertencia de seguridad sobre `users`.
5. **I5**: añadir a `docs/PLAN.md §6` la restricción de no filtrar `filaMetadata` al cliente, mantener
   `select` estrictamente opt-in y contrastar #1 con los layouts de Fase 2.
6. *(Recomendado en el mismo cierre o Gate F1)*: **N1** (retirar `@refinedev/react-hook-form` y
   `@refinedev/react-table`), **N2** (`TRUNCATE` de `Product`/`User` en `playwright-seed.ts`), **N3**
   (actualizar `CLAUDE.md` y comentarios obsoletos) y **N6** (no silenciar `Failed to load resource` en
   `admin-smoke.spec.ts`).

## 5. Correcciones

Rama `wp/1.7-review-fixes` (sobre `review/wp1.7` @3d771e1). Cada arreglo de código lleva un test que
falla sin él.

| Hallazgo | Commit | Qué se hizo | Test |
|---|---|---|---|
| **I1** | `e44e67a` | `PlaceholderShow` solo muestra `Edit` con registro cargado y sin error. Recuperada la cobertura de WP0.2: tema oscuro (menú → `html.dark` → Light), validación cliente + 422 `unique` en `email` bajo su campo, vaciar `phone` → `PATCH { phone: null }` (con limpieza del registro). | `panel-shell.spec.ts` (404 sin `Edit`, verificado en rojo sin el arreglo; tema), `resource-form.spec.ts` (customers) |
| **I2** | `885583f` | `users`: mensajes `Name is required` / `Email is required` (y `max` con mensaje). `users.e2e-spec.ts` pasa de 2 a 18 tests: `PATCH {}`/parcial conserva `role`, mass-assignment en POST/PATCH, email duplicado en PATCH, ids mal formados 404 en GET/PATCH/DELETE, `sort`/`filters` fuera de la whitelist 400, `options/:relation` 404, `bulk/delete` y payloads inválidos. | `apps/example-api/test/users.e2e-spec.ts` |
| **I3** | `5a523d1` | Regla única: `Required` solo para `undefined`/`null` en `schema` (cuerpo de escritura); `filterSchema` y los elementos de `bulk.ids` (nuevo `IdCodec.itemSchema`) dan el mensaje de formato en los tres codecs. `ID_REQUIRED_MESSAGE` reexportado desde `@fila-ts/core`; `protocol.md §8` y `core/README.md` actualizados. | `ids.test.ts` («only `schema` says "Required"», `{ ids: [null] }`) |
| **I4** | `57e89e5` | `docs/usage.md`: CORS con `credentials`, peers, tokens CSS, `suppressHydrationWarning`, providers, `defineResourceServer` reemplaza la entrada en `resources`, y advertencias de seguridad de `users` (credenciales, escalada de `role`, scope/hooks, `getUser`, policies hasta WP2.1). | — (docs) |
| **I5** | `c238817` | `docs/PLAN.md §6`: frontera servidor/cliente (metadata solo en el servidor, vías para evitar el ciclo y la fuga al bundle), `select` estrictamente opt-in, tensión del punto 1 con los layouts de Fase 2. Líneas de `users` corregidas a 51 (PLAN, WORKPLAN, usage). | — (docs) |
| **N2, N3, N4, N6** | `364e2f5` | `TRUNCATE` de `Product`/`User` en `playwright-seed.ts`; comentarios obsoletos (`customers.ts`, `default-views.ts`, `example-panel.tsx`); `code: 'unique'` en el PATCH duplicado de `customers`; `admin-smoke.spec.ts` ya no ignora `Failed to load resource`. | `admin-smoke.spec.ts`, `customers.e2e-spec.ts` |

**Verificación** (BD `fila_test_wp17fix` en el Postgres nativo de DBngin :5432, API `4700` / web `3700`,
`E2E_NEXT_DIST_DIR=.next-e2e-wp17fix`): `pnpm i --frozen-lockfile` ✅; `pnpm turbo build typecheck lint
test --force` ✅ 27/27; `pnpm e2e` ✅ 7/7: `@fila-ts/nest` 68/68, `@fila-ts/example-api` 127/127, Playwright
34/34. Limpiados el `.env` temporal, el dir de build, los reportes, la BD y el cambio de Next en
`apps/example-web/tsconfig.json`.

**Pendiente (no se ha tocado)**
- **N1**: retirar `@refinedev/react-hook-form` y `@refinedev/react-table` (peers y apps; cambia el
  lockfile). `docs/usage.md` los lista aún como peers de `@fila-ts/react` hasta entonces.
- **N3**: `CLAUDE.md:33` («demo at /panel», «In flight: WP1.7») y `packages/nest/README.md`
  («until WP1.7»): se actualizan al mergear WP1.7.
- **N5**: `next build` con `E2E_NEXT_DIST_DIR` sigue reescribiendo `apps/example-web/tsconfig.json`.
- N4, resto: ids mal formados en `PATCH`/`DELETE` de `customers` (ya cubiertos para `users`).
