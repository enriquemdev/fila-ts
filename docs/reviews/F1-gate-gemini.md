# Revisión global del Gate F1 (Gemini)

> Fecha: 2026-12-06. Revisor: subtarea independiente de revisión (Gemini), solo lectura sobre el código.
> Rama y commit auditado: `origin/main` @ `0f7e221` (Fase 1 completa: WP1.0–WP1.7).
> Referencias normativas: [`docs/protocol.md`](../protocol.md), [`docs/PLAN.md`](../PLAN.md), [`docs/WORKPLAN.md`](../WORKPLAN.md) §6, [`docs/usage.md`](../usage.md) y [`docs/reviews/F0-gate.md`](F0-gate.md).

## 1. Verificación ejecutada

Todas las verificaciones corrieron en un worktree limpio con BD aislada `fila_test_f1g` en el Postgres nativo de DBngin (`:5432`, sin `migrate reset`, sin tocar `fila_dev`/`fila_test`), puertos `E2E_API_PORT=4720` / `E2E_WEB_PORT=3720` y `E2E_NEXT_DIST_DIR=.next-e2e-f1g`. Al finalizar se revirtió el cambio de Next en `apps/example-web/tsconfig.json` y se eliminaron la BD temporal, `.env`, los scripts de probe y los directorios de artefactos.

| Verificación | Resultado |
|---|---|
| `pnpm i --frozen-lockfile` | **OK** (lockfile al día, supply-chain policy OK). |
| `pnpm turbo build typecheck lint test --force` (sin `.env` ni BD) | **OK — 27/27 tareas**: `@fila-ts/core` 470 tests (10 archivos), `@fila-ts/nest` 290 (7), `@fila-ts/react` 368 (32), `@fila-ts/example-resources` 25 (1), `@fila-ts/contract-tests` 3 (1), `@fila-ts/example-api` 1 (1). Total: **1 157 unit tests**. |
| `E2E_API_PORT=4720 E2E_WEB_PORT=3720 E2E_NEXT_DIST_DIR=.next-e2e-f1g pnpm e2e` | **OK — 7/7 tareas**: `@fila-ts/nest` 68/68 integración contra Postgres, `@fila-ts/example-api` 127/127 supertest, `@fila-ts/example-web` 34/34 Playwright en Chrome real. |
| `pnpm pack --dry-run` (`@fila-ts/core`, `@fila-ts/nest`, `@fila-ts/react`) | **OK con nit (N4)**: `@fila-ts/nest` y `@fila-ts/react` excluyen `*.test.*`; `@fila-ts/core` aún empaqueta `src/test/fixtures.ts`. |
| Probes HTTP en vivo contra `apps/example-api` (`:4720`, 20 users / 200 customers / 100 products / 400 orders) | **Ejecutados** (104+ pruebas de whitelist, mass assignment, relaciones anidadas, límites, fechas, NUL, DoS, CORS, cabeceras, serialización). |
| Probes en vivo contra instancia `FilaModule` con `getUser` estricto, `scope`, hooks y `passwordHash` simulado (`:4721`–`:4723`) | **Ejecutados**: verificaron auth fail-closed, orden middleware vs guard, `scope` con `OR`/`nin:[]`, `P2002` entre modelos, ocultamiento de `passwordHash` y coherencia cliente ↔ servidor (`@fila-ts/react` → `parseListQuery`). |

### Qué está bien (verificado en código y en vivo)

- **Whitelist de punta a punta (`core` + `nest`)**: búsquedas por `Map` (inmune a `__proto__`, `constructor`, `toString`), rechazo de campos fuera de la whitelist, relaciones no declaradas, relaciones de 2 saltos, relaciones *to-many*, operadores incompatibles con el tipo o nulabilidad, `$search` dentro de `filters`, claves extra en condiciones/grupos, parámetros desconocidos y parámetros repetidos. Doble defensa en `createListQueryCompiler`.
- **Semántica de valores y límites**: escape literal de `%`, `_` y `\` en `contains`/`startswith`/`endswith`/`eq`/`ne`/`search`; `ne`/`nin`/`ncontains` incluyen `NULL` en campos nullable; `in: []` → 0 filas y `nin: []` → todas; `\u0000` rechazado con 400/422 en query y body (nunca 500); fechas acotadas a `0001-01-01`–`9999-12-31` con offset obligatorio en `datetime` y manejo de `MAX_DATE` sin 500; codecs de id sin `z.coerce` (`007`, `0x2`, `%201%20`, `int32+1` → 404 en ruta; `[true, "1", null]` → 422 en bulk).
- **Mass assignment y escrituras anidadas**: `defineResource` prohíbe schemas passthrough/catchall e `id` en `update` y verifica que `update.parse({})` sea `{}`; `deriveWhitelist` rechaza relaciones, `@updatedAt` y PKs generadas en `input`/`update`. Cuerpos con `id`, `createdAt`, `passwordHash`, `customer: { connect/create/disconnect }` o `items: { create/deleteMany }` son descartados antes de Prisma.
- **Enforcement de `scope` y transacciones**: `scope` se combina con `AND` en `list`/`count`/`getMany`, `get`, `options`, `create`, `update`, `delete` y `bulkDelete`, resiste un `OR` con `nin: []`, valida FKs contra el `scope` del destino (`operation: 'options'`, 422 sin oráculo de existencia), relee el registro escrito dentro de la transacción (rollback + 403 si sale del scope), usa `uniqueWhere` en `update`/`delete` (404 si sale del scope) y falla cerrado con `assertWhere` ante `undefined`, Promises, `Map`, `Set` o instancias de clase.
- **Exposición de datos y errores de Prisma**: `select` estrictamente opt-in (`compileSelect`) + `createRecordSerializer` con `pick` por claves permitidas. Un `passwordHash` devuelto por Prisma nunca sale en `list`, `get`, `create`, `update`, `delete` ni `options`. Los mensajes internos de Prisma nunca llegan al cliente.
- **CORS y frontera de bundle**: `enableCors` usa origen explícito `WEB_ORIGIN` (no refleja `Origin: http://evil.example`) con `credentials: true`. `filaMetadata` no se importa en código de producción de `core`, `react`, `example-resources` ni `example-web`.

---

## 2. Tabla de ataques ejecutados (probes reales)

| # | Categoría | Ataque / Probe ejecutado | Esperado | Obtenido | Estado |
|---|---|---|---|---|---|
| 1 | Whitelist filtros | `GET /customers?filters=[{"field":"name","operator":"eq","value":"Ada"}]` (campo no filtrable) | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 2 | Whitelist filtros | `GET /users?filters=[{"field":"passwordHash","operator":"eq","value":"x"}]` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 3 | Prototype keys | `filters` con `field` = `__proto__`, `constructor`, `toString`, y clave JSON `"__proto__"` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 4 | Relaciones | `filters` en `orders` con `customer.name`, `customer.orders.id`, `items.quantity` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 5 | Operadores | `products.stock contains`, `customers.email lt`, `users.role null`, operador `regex` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 6 | `$search` en filtros | `$search` en raíz de `filters` y anidado en grupo `or` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 7 | Límites `filters` | Profundidad 4, 51 nodos, `filters` de 10 001 chars ASCII, `in` con 101 valores, `in: [""]`, `in: [null]` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 8 | Strings / NUL | `filters` / `search` con 256 chars, 256 emoji, `%00` / `\u0000` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 9 | Fechas | `0000-01-01`, `10000-01-01`, `2026-02-29`, sin offset, `0001-01-01T00:00:00+05:00`, `9999-12-31T23:59:59.999-05:00` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 10 | Fechas borde | `createdAt` `eq`/`lte`/`gt` con `9999-12-31` (`MAX_DATE`) | 200 (sin 500) | 200 | **OK** |
| 11 | Semántica LIKE / NULL | `search=%` (0), `email startswith "_@"` (0), `phone ne "never"` (200/200 incl. NULL), `id in []` (0), `id nin []` (200) | Literal / NULL incluido | Verificado exacto | **OK** |
| 12 | Sort | `customers?sort=phone`, `users?sort=role`, `orders?sort=customer.email`, `name;DROP TABLE`, `--name`, `name,-name`, 4 sorts, `?sort=name&sort=email` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 13 | Params / paginación | `?select=passwordHash`, `?include=items`, `?filters[0][field]=email`, `perPage=0/101/010`, `page=0/100001`, 9 términos en `search` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 14 | `options/:relation` | `orders/options/items`, `options/__proto__`, `users/options/role` | 404 `not_found` | 404 `not_found` | **OK** |
| 15 | `options/:relation` query | `search+ids`, 101 `ids`, `?ids=01`, `?ids=1,2`, 9 términos en `search`, NUL, `?take=999` | 400 `invalid_query` | 400 `invalid_query` | **OK** |
| 16 | Ids de ruta | `GET /customers/{007,0x2,%201%20,2147483648}` | 404 `not_found` | 404 `not_found` | **OK** |
| 17 | Mass assignment + relaciones | `POST`/`PATCH /orders` con `id`, `createdAt`, `customer: { connect/create/disconnect }`, `items: { create/deleteMany }` | Ignorados; estado intacto | 201/200; extra descartado | **OK** |
| 18 | Body NUL / profundidad / tamaño | `\u0000` en valor y en clave `"__proto__"`, objeto con 40 niveles, payload > 100 KB, `text/plain` | 422 / 422 / 413 / 415 | 422 / 422 (N2) / 413 / 415 | **OK** (ver N2) |
| 19 | Bulk delete | 101 ids, `[true, "1", null]`, clave extra | 422 `validation` | 422 `validation` | **OK** |
| 20 | DoS complejidad legal máx. | `orders?page=100000&perPage=100&sort=-customer.name,total,-createdAt&search=8 palabras`; 50 `contains` en `customers` | 200 acotado | 200 en 51 ms / 10 ms | **OK** (ver N5) |
| 21 | Serialización `passwordHash` | Mock Prisma devuelve `passwordHash` y `resetToken` en `User` | Ausentes en `select` y en todas las respuestas | Verificado ausentes | **OK** |
| 22 | Demo `users` (`role`) | `PATCH /api/admin/users/:id { role: "admin" }` en demo abierta | Escalada posible (documentado en `usage.md`) | 200 `role: "admin"` | **Documentado** |
| 23 | CORS y cabeceras | `Origin: http://evil.example` vs `Origin: http://localhost:3720` | ACAO fijo a `WEB_ORIGIN`, sin reflejar | ACAO fijo; `X-Powered-By: Express` presente | **OK** (ver N1) |
| 24 | Auth orden (sin usuario) | `POST /orders` JSON roto (`{broken`) y >100 KB sin auth; `GET /nonexistent-resource` vs `GET /orders` sin auth | 401 `unauthorized` antes de leer cuerpo/ruta (§1, §11.1) | **400 / 413 / 404** (vs 401 en `/orders`) | **HALLAZGO I1** |
| 25 | `getUser` falsy | `getUser` devuelve `false`, `""` o `0` | 401 `unauthorized` (fail closed) | **200 OK** | **HALLAZGO I3** |
| 26 | Scope bypass `OR` + `nin:[]` | `GET /orders?filters=[{"operator":"or","value":[{"field":"status","operator":"nin","value":[]},{"field":"id","operator":"eq","value":1}]}]` como `alice` | Solo registros del scope (`customerId <= 5`) | 8/8 filas con `customerId <= 5` | **OK** |
| 27 | Scope 404 vs 422 en `PATCH` | `PATCH /orders/:outOfScope` con body válido vs inválido | 404 (válido) / 422 antes de BD (inválido, sin oráculo) | 404 / 422 | **OK** |
| 28 | `P2002` en hook sobre otro modelo | `POST /orders` con `beforeCreate` provocando `P2002` en `Customer.email` | 422 `_form` (sin filtrar campos ajenos/ocultos) | **422 `errors.email`** en `/orders` | **HALLAZGO I2** |
| 29 | Coherencia cliente ↔ servidor | `RelationFilter` con 101 ids; `readTableQuery` → `writeTableQuery` con 45 filtros válidos (>10 KB JSON) | Query aceptada por `parseListQuery` | **400 `invalid_query`** en ambos | **HALLAZGO I4** |

---

## 3. Hallazgos

Resumen: **0 Blocker (B) · 6 Important (I) · 9 Nit (N)**.

### Blocker (B)

Ninguno. La whitelist, la validación de entradas, el aislamiento de `scope`, el serializador opt-in y la prevención de mass assignment / escrituras de relaciones anidadas son sólidos y resistieron todos los ataques probados.

### Important (I)

**I1 · Peticiones no autenticadas bajo `/api/admin` alcanzan `body-parser` (400/413) y rutas desconocidas (404) antes de `getUser` (401)**
- **Ubicación**: [`controller.factory.ts:119`](../../packages/nest/src/module/controller.factory.ts#L119), [`fila.guard.ts:23-41`](../../packages/nest/src/module/fila.guard.ts#L23-L41), [`exception.filter.ts:151-173`](../../packages/nest/src/module/exception.filter.ts#L151-L173).
- **Escenario reproducible**: en una app Nest con `FilaModule` (`getUser` devolviendo `null`) y `APP_FILTER: FilaExceptionFilter`:
  - `POST /api/admin/orders` con `Content-Type: application/json` y cuerpo `{broken` → `400 bad_request` (el cuerpo se parseó antes de `FilaGuard`);
  - `POST /api/admin/orders` con cuerpo JSON de 200 KB → `413 payload_too_large`;
  - `GET /api/admin/nonexistent-resource` → `404 not_found`, mientras `GET /api/admin/orders` → `401 unauthorized` (oráculo de enumeración de resources montados).
- **Impacto**: incumple `docs/protocol.md §1` y `§11.1` (*«sin usuario → 401 antes de leer el query o el cuerpo»*), expone qué nombres de resource existen sin autenticarse y permite que tráfico anónimo ejecute el parser JSON.
- **Arreglo sugerido**: registrar en `FilaModule` (cuando `path !== ''`) un controlador catch-all final bajo `path` protegido con `@UseGuards(FilaGuard)` que devuelva 404 tras autenticar (cierra el oráculo 404/401). Para el orden respecto a `express.json()`, dado que los guards de Nest corren después del middleware HTTP global, documentar en `docs/protocol.md §1`/`§11.1` y `packages/nest/README.md` que el parseo de cuerpo ocurre en el middleware de Express antes de `FilaGuard` (o exponer un middleware opcional de auth para hosts que quieran cortar antes del `body-parser`).

**I2 · `P2002` en `prismaErrorToFilaError` filtra nombres de columnas de otros modelos o columnas ocultas fuera de la whitelist**
- **Ubicación**: [`errors.ts:72-88`](../../packages/nest/src/prisma/errors.ts#L72-L88), [`errors.ts:111-137`](../../packages/nest/src/prisma/errors.ts#L111-L137), [`exception.filter.ts:67-69`](../../packages/nest/src/module/exception.filter.ts#L67-L69).
- **Escenario reproducible**: probado en vivo en `:4721`: un `POST /api/admin/orders` cuyo `beforeCreate` provoca `P2002` en `Customer.email` responde `422 {"code":"unique","errors":{"email":["Has already been taken"]}}`. Si el propio modelo tiene una columna `@unique` fuera de `schema`/`input` (p. ej. `resetToken` o `externalId`), `metadata.constraints` la resuelve igual y expone el nombre interno de la columna en `errors`. (Eleva el pendiente WP1.2 N2 a fuga de esquema fuera de la whitelist).
- **Arreglo sugerido**: asociar el `ResourceRuntime` activo a la petición en `FilaResourceService` / `FilaGuard` (con `WeakMap`, como `requestUser`), pasar `{ model, allowedFields }` (`Object.keys(input/update.shape)`) a `prismaErrorToFilaError` y redirigir a `_form` cualquier `P2002` cuyo `constraint.model !== model` o que incluya campos fuera de `allowedFields`.

**I3 · `FilaGuard` acepta valores *falsy* (`false`, `""`, `0`) devueltos por `getUser` como usuario autenticado**
- **Ubicación**: [`fila.guard.ts:29-33`](../../packages/nest/src/module/fila.guard.ts#L29-L33).
- **Escenario reproducible**: probado en vivo en `:4721`: cuando `getUser` devuelve `false`, `""` o `0` (patrón muy común en JS/TS como `req.isAuthenticated() && req.user` o `req.headers['x-user'] ?? ''`, que compila si el host no aumentó `FilaRegister`), `FilaGuard` solo comprueba `user === null || user === undefined` y deja pasar la petición (`200 OK`) con `user = false`.
- **Arreglo sugerido**: fallar cerrado en `FilaGuard` ante `user == null || user === false || user === ''` (o `!user`), y ajustar el tipo `GetUser<TUser>` para advertir si `TUser` incluye `boolean`.

**I4 · Incoherencia cliente ↔ servidor en `ResourceTable`: el panel puede emitir `GET` que el servidor rechaza con `400 invalid_query`**
- **Ubicación**: [`table-toolbar.tsx:557-565`](../../packages/react/src/table/table-toolbar.tsx#L557-L565), [`filters.ts:86-88`](../../packages/react/src/table/filters.ts#L86-L88), [`table-query.ts:100-115`](../../packages/react/src/table/table-query.ts#L100-L115).
- **Escenarios reproducibles** (verificados contra `parseListQuery`):
  1. `RelationFilter` y `MultiSelectFilter` permiten seleccionar más de `MAX_IN_VALUES` (100) elementos (p. ej. combinando búsquedas en el popover de relación); al llegar a 101, `toFilterCondition` envía `in` con 101 valores y el servidor responde `400 invalid_query` (`"in" accepts at most 100 values`).
  2. `readTableQuery` valida cada condición de `?filters=` por separado (`parseListQuery({ filters: JSON.stringify([item]) })`) sin acotar el tamaño total. Un resource con 45 filtros válidos produce 13 446 caracteres al serializarse con `writeTableQuery`, que el servidor rechaza con `400 invalid_query` (`Must have at most 10000 characters`). Además `rawFilters` se pasa a `JSON.parse` sin límite previo de longitud (WP1.5 N2).
- **Arreglo sugerido**: acotar la selección en `OptionList` / `fromFilterCondition` a `MAX_IN_VALUES`; en `readTableQuery`, cortar si `rawFilters.length > MAX_FILTERS_PARAM_LENGTH` (o limitar elementos) y validar la lista combinada contra `MAX_FILTERS` y `MAX_FILTERS_PARAM_LENGTH` antes de escribirla a la URL/query.

**I5 · `FormField.disabled: true` se aplica solo en cliente y no restringe el payload en servidor**
- **Ubicación**: [`types.ts:259`](../../packages/core/src/resource/types.ts#L259), [`form-field-renderer.tsx:51-53`](../../packages/react/src/form/form-field-renderer.tsx#L51-L53).
- **Escenario reproducible**: marcar `{ type: 'select', name: 'role', disabled: true }` en `form.fields` deshabilita el control en el navegador, pero `resource.input` y `resource.update` siguen aceptando `role` en `POST`/`PATCH` directos a la API.
- **Impacto**: riesgo de falsa sensación de seguridad al asumir que un campo deshabilitado en la definición compartida del resource es inmutable en el servidor.
- **Arreglo sugerido**: documentar de forma prominente en el JSDoc de `FieldBase.disabled`, `packages/core/README.md` y `docs/usage.md` que `disabled` es puramente visual y que un campo de solo lectura debe excluirse de `update` (o `input`) o bloquearse en `beforeCreate`/`beforeUpdate`.

**I6 · `ResourceForm` muestra «Please fix the highlighted fields» cuando el servidor devuelve un 422 solo en `_form`**
- **Ubicación**: [`resource-form.tsx:147-150`](../../packages/react/src/form/resource-form.tsx#L147-L150).
- **Escenario reproducible**: ante un `422` sin errores de campos visibles (p. ej. P2000/P2011/P2020 bajo `_form` o un campo ausente de `form.fields`), `ResourceForm` muestra correctamente el banner `role="alert"`, pero `errorNotification` emite siempre el toast `"Please fix the highlighted fields"` aunque no haya ningún campo resaltado (condición explícita de [`F0-gate.md:95`](F0-gate.md#L95)).
- **Arreglo sugerido**: calcular `const { fieldErrors, formErrors } = getFormErrors(error, fieldNames)` dentro de `errorNotification`; usar `"Please fix the highlighted fields"` solo si `Object.keys(fieldErrors).length > 0` y, si no, mostrar `formErrors[0] ?? error.message`.

### Nit (N)

- **N1 · Cabecera `X-Powered-By: Express` en `example-api`** ([`configure-app.ts:4-9`](../../apps/example-api/src/configure-app.ts#L4-L9)): aparece en las respuestas HTTP. Desactivarla con `disable('x-powered-by')` y mencionar cabeceras de seguridad (`helmet`) en `docs/usage.md`.
- **N2 · `findNulPath` reporta profundidad > 32 con el mensaje de carácter NUL** ([`values.ts:241`](../../packages/core/src/protocol/values.ts#L241), [`validation.pipe.ts:47-50`](../../packages/nest/src/module/validation.pipe.ts#L47-L50); WP1.0 N6): un JSON con 40 niveles devuelve `422` con `"Must not contain NUL characters (\u0000)"`. Devolver un motivo distinto (`maxDepth` vs `nul`) para un mensaje claro.
- **N3 · `boundOptionsSearch` trunca antes de deduplicar términos** ([`relation-options.ts:28-32`](../../packages/react/src/table/relation-options.ts#L28-L32)): `"a A b c d e f g h"` (8 términos únicos válidos) pierde `'h'`. Reutilizar `boundSearch` de `packages/react/src/data/list-query.ts:325`.
- **N4 · Higiene de empaquetado** ([`packages/core/package.json:26-30`](../../packages/core/package.json#L26-L30), [`packages/nest/package.json:47`](../../packages/nest/package.json#L47), [`packages/react/package.json:57-58`](../../packages/react/package.json#L57-L58)): `@fila-ts/core` incluye `src/test/fixtures.ts` en `pnpm pack` (añadir `"!src/**/test"`); `@fila-ts/nest` conserva `@prisma/dmmf` sin uso en `dependencies`; `@fila-ts/react` conserva los peers sin uso `@refinedev/react-hook-form` y `@refinedev/react-table` (WP1.7 N1).
- **N5 · Endurecimiento operativo frente a consultas caras legales** ([`limits.ts:14`](../../packages/core/src/protocol/limits.ts#L14), [`compile.ts:707,802`](../../packages/nest/src/query/compile.ts#L707)): `page=100000` (`OFFSET 9_999_900`) + `ILIKE` + `COUNT(*)` en `RepeatableRead` responde en 51 ms con 400 filas, pero puede degradar en tablas grandes. Documentar `pg_trgm`, `statement_timeout` y rate limiting en `packages/nest/README.md` / `docs/usage.md`.
- **N6 · `stringId()` permite `.` y `..`** ([`ids.ts:136-159`](../../packages/core/src/protocol/ids.ts#L136-L159), propuesta WP1.3c): `data-provider.ts:145` los rechaza al formar URLs, pero core los acepta en `stringId()`. Rechazar `.` y `..` directamente en `stringId()`.
- **N7 · `global-setup.ts` de `@fila-ts/nest` no verifica el guard `fila_test*`** ([`global-setup.ts:32-92`](../../packages/nest/src/query/integration/global-setup.ts#L32-L92), WP1.1 N5): añade riesgo de ejecutar `DROP SCHEMA` contra una BD equivocada si `FILA_IT_DATABASE_URL` se configura mal.
- **N8 · Pendientes menores de toolchain/filtro**: `FilaExceptionFilter` ignora `getGlobalPrefix().exclude` (WP1.2); `next build` con `E2E_NEXT_DIST_DIR` modifica `apps/example-web/tsconfig.json` (WP1.7 N5); `biome check .` en raíz falla por formato de `tsconfig.base.json`.
- **N9 · `POST`/`PATCH` con `Content-Type: application/json` y cuerpo vacío (`""`)**: `express.json()` produce `{}` (`POST` → `422` por campos requeridos; `PATCH` → `200` no-op). Comportamiento esperable de Express, pero distinto de JSON inválido (`null` → `400`).

---

## 4. Estado de condiciones del Gate F0 y pendientes heredados

### Condiciones del Gate F0 (`docs/WORKPLAN.md §6`, `docs/reviews/F0-gate.md`)

| Condición F0 | Estado | Evidencia / Nota |
|---|---|---|
| WP1.0: escape literal `LIKE` (`%`, `_`, `\`) | **Cerrado** | `escapeLike()` en `core` y `compile.ts`; verificado en vivo (`search=%` → 0). |
| WP1.0: `ne`/`nin` con `NULL` decidido y documentado | **Cerrado** | `protocol.md §5.4` y `compile.ts:651-679`; verificado en vivo (`phone ne` → 200/200). |
| WP1.0: sin `\u0000`, fechas en rango seguro Postgres | **Cerrado** | `protocolString`, `protocolDate`, `protocolDateTime`, `findNulPath`; verificado en vivo (sin 500). |
| WP1.0: límites exportados como constantes | **Cerrado** | `packages/core/src/protocol/limits.ts`. |
| WP1.0: error `{ statusCode, message, errors?, code? }` con `_form` | **Cerrado** | `packages/core/src/protocol/errors.ts`. |
| WP1.0: codec de id sin `z.coerce` | **Cerrado** | `intId`/`uuidId`/`stringId`; verificado en ruta (404) y bulk (422). |
| WP1.0: `nullable` por campo en whitelist; pseudo-campo `$search` | **Cerrado** | `deriveWhitelist` + `SEARCH_FILTER_FIELD = '$search'`. |
| WP1.0: `getUser` obligatorio fail-closed (401); `scope` en todas las operaciones | **Parcial** | `scope` completo y sólido; `getUser` tiene los bordes **I1** (orden middleware/404) e **I3** (valores falsy). |
| WP1.0: `zod` como peer en `@fila-ts/core` (I8) | **Cerrado** | `packages/core/package.json:38-40`. |
| WP1.1: tabla de ataques I1–I4 y N2 | **Cerrado** | 68 tests integración + 104+ probes propios en verde. |
| WP1.2: filtro normaliza todas las `HttpException` bajo prefijo (N3); P2003 genérico | **Cerrado** | `FilaExceptionFilter` + `prismaErrorToFilaError` (ver I2 para P2002 en hooks/campos ocultos). |
| WP1.3: sin reintentos en 4xx; `credentials`/headers; `getMany` y `custom`; paginación `off`/`client` (N7); U1 investigado | **Cerrado** | `query-client.ts`, `data-provider.ts`, `meta.signal`, e2e Playwright verificado. |
| WP1.4: `@base-ui/react` como peer (I9) | **Cerrado** | `packages/react/package.json:52`. |
| WP1.5: estado de error en tabla (I6); reset de selección al cambiar query (I5) | **Cerrado** | `resource-table.tsx:339`, `use-resource-table.ts:207`, Playwright 34/34. |
| WP1.6: estado «no encontrado» en edit (N1); `_form` visible (I7) | **Parcial** | 404 y banner `_form` hechos; falta el texto del toast en 422 sin campos (**I6**). |
| Fase 3 (pre-publicación): `prepublishOnly` exigiendo pnpm (U2) | **Diferido a F3** | No bloquea F1. |

### Pendientes heredados de las revisiones de lanes (`wp1.*.md`)

| Origen | Pendiente | Estado actual | ¿Bloquea F1? |
|---|---|---|---|
| WP1.0 N6 | `findNulPath` usa mensaje de NUL al exceder profundidad | Abierto (**N2**) | No |
| WP1.1 N5 / WP1.2 N6 | Guard `fila_test*` en `nest/src/query/integration/global-setup.ts`, `@prisma/dmmf` sin uso, regex en `fila-fixtures.ts` | Abierto (**N4, N7**) | No |
| WP1.2 N2 | `P2002` de otro modelo en un hook reporta campo ajeno | Abierto y escalado (**I2**) | Condición |
| WP1.2 | `getGlobalPrefix().exclude` no contemplado en `FilaExceptionFilter` | Abierto (**N8**) | No |
| WP1.3c / WP1.3 N3 | `stringId()` debería rechazar `.` y `..` en core | Abierto (**N6**) | No |
| WP1.4c | N1 (`toDateOnly` con `Invalid Date`), N3 (`registry.mjs`), N6 (cookie en sidebar controlado), N7 (pins `cn`/`cva`) | Abiertos | No |
| WP1.5 | N2 (cotas `readTableQuery`), N3 (labels i18n), N4 (frame `page > pages`), N6 (`MAX_IN_VALUES` en `RelationFilter`, `__all__`), N7 (`datetime` SSR / `locale` inválido) | N2 y `MAX_IN_VALUES` escalados (**I4**); resto abierto | I4 condición; resto no |
| WP1.6 | N10 (mensaje `belongsTo` vacío) | **Cerrado** en WP1.7 (`ID_REQUIRED_MESSAGE`) | — |
| WP1.7 | N1 (retirar peers Refine no usados), N3 (`CLAUDE.md` / `nest/README.md`), N5 (`tsconfig.json` con `E2E_NEXT_DIST_DIR`), `biome check .` en raíz | N3 **cerrado** en `0f7e221`; N1/N5/biome abiertos (**N4, N8**) | No |

---

## 5. Patrones repetidos (`PLAN.md §6`) y frontera servidor/cliente

- **Patrones repetidos**: el análisis de [`docs/PLAN.md §6`](../PLAN.md#patrones-repetidos-en-fase-1--candidatos-a-dsl) sobre los 4 resources (`customers` 67 líneas, `products` 73, `orders` 98, `users` 51) refleja fielmente el código actual. El mayor retorno para Fase 3 está en los puntos 1 (declaración única por campo con proyecciones `form`/`table` separadas para no chocar con layouts de Fase 2), 2–3 (record y enums sin copiar a mano) y 4 (helper completo de `belongsTo`).
- **Frontera servidor/cliente**: es **correcta** en `main`. `apps/example-resources` depende solo de `@fila-ts/core` y `zod`; `apps/example-api` importa `example-resources` y `filaMetadata`; `apps/example-web` importa `example-resources` y `@fila-ts/react` sin rastro de `filaMetadata` ni de `@fila-ts/nest` en el bundle cliente. Las 3 restricciones añadidas en `PLAN.md §6` (WP1.7 I5) previenen fugas futuras al extraer la DSL.
- **Observación de seguridad para WP2.0 / Fase 2**: hoy `deriveWhitelist` permite poner en `input` una columna FK escalar (p. ej. `customerId`) aunque la relación `belongsTo` no esté declarada en `resource.relations`, en cuyo caso `checkForeignKeys` no valida el `scope` del modelo destino. Conviene valorar en WP2.0 una comprobación en arranque (usando `metadata`, que ya expone `relationFromFields`) que exija declarar la relación o marcar explícitamente que esa FK no tiene scope de destino.

---

## 6. Veredicto del Gate F1

**Pasa con condiciones.**

La arquitectura de Fase 1 cumple sus objetivos de seguridad, aislamiento y DX: la whitelist y el compilador de Prisma son sólidos, `scope` resiste todos los bypasses probados, el serializador es estrictamente opt-in sin fugas de columnas ocultas ni mensajes de Prisma, y el conjunto completo de pruebas (1 157 unitarias + 68 integración + 127 API e2e + 34 Playwright) está en verde.

**Condiciones** (ninguna requiere reescribir contratos; cerrar antes de producción o en un PR corto de endurecimiento previo/paralelo a WP2.0):
1. **I2**: acotar `prismaErrorToFilaError` (P2002) al modelo y campos declarados del resource activo (fallback a `_form`), para no filtrar nombres de columnas ocultas o de otros modelos.
2. **I3**: endurecer `FilaGuard` para rechazar valores falsy (`false`, `""`, `0`) devueltos por `getUser`.
3. **I4**: acotar `RelationFilter`/`MultiSelectFilter` a `MAX_IN_VALUES` y las condiciones combinadas en `readTableQuery` a `MAX_FILTERS` / `MAX_FILTERS_PARAM_LENGTH`.
4. **I6**: ajustar el toast de 422 en `ResourceForm` cuando no haya errores de campo (cierra el último fleco de F0-gate I7).
5. **I1 e I5**: cerrar el oráculo 404/401 bajo `path` (controlador catch-all autenticado) y documentar tanto el orden `express.json()` → `FilaGuard` en `protocol.md` como el carácter estrictamente visual de `FormField.disabled`.

---

## 7. Correcciones

### Frontend (`gate/f1-fixes-web`)

Sobre `origin/review/f1-gate-gemini` (`93801cc`). Cada arreglo incluye tests verificados en rojo antes de aplicar la corrección.

| Hallazgo | Commit | Qué se hizo | Test |
|---|---|---|---|
| **I4** | `fb86e21`, `779aec4` | `OptionList` (`MultiSelectFilter` y `RelationFilter` múltiple) limita selecciones a `MAX_IN_VALUES` (100), deshabilita opciones no marcadas al llegar al tope y muestra aviso `role="status"` (*«Maximum of 100 selections reached.»*). `toFilterCondition`/`fromFilterCondition` acotan a `MAX_IN_VALUES`. `fitsFilterLimits`/`boundTableFilters` acotan `MAX_FILTERS` y `MAX_FILTERS_PARAM_LENGTH` combinados: `TableToolbar` rechaza cambios que superen el tope revirtiendo el borrador y mostrando aviso `role="status"`; `readTableQuery` descarta `?filters=` > `MAX_FILTERS_PARAM_LENGTH` antes de `JSON.parse` (cierra también WP1.5 N2) y `writeTableQuery`/`toCrudFilters`/`useResourceTable` acotan el conjunto combinado. | `table-query.test.ts` (4 tests), `table-toolbar.test.tsx` (3 tests), `resource-table.test.tsx` (1 test), `apps/example-web/e2e/resource-table.spec.ts` (1 test Playwright) |
| **I6** | `a6b2f0f`, `779aec4` | `ResourceForm.errorNotification` evalúa `getFormErrors(error, fieldNames)` en 422: solo emite *«Please fix the highlighted fields»* si hay errores de campos visibles; si solo hay `_form` o campos no renderizados, muestra *«Could not save»* con `formErrors[0] ?? error.message` junto al banner `role="alert"`. | `resource-form.test.tsx` (`_form`, campo no renderizado y campo visible), `apps/example-web/e2e/resource-form.spec.ts` (1 test Playwright) |
| **N3** | `c040350` | `boundOptionsSearch` reutiliza `boundSearch` (`packages/react/src/data/list-query.ts`), deduplicando términos antes de truncar a `MAX_SEARCH_TERMS`. | `table-query.test.ts` (`"a A b c d e f g h"` conserva `'h'`) |

**Verificación (frontend)**:
- BD aislada `fila_test_f1web` en DBngin `:5432`, puertos `E2E_API_PORT=4740` / `E2E_WEB_PORT=3740`, `E2E_NEXT_DIST_DIR=.next-e2e-f1web`.
- `pnpm turbo build typecheck lint test --force`: **27/27 OK** (`@fila-ts/react` 377 tests en 32 archivos; total 1 166 unit tests).
- `pnpm e2e`: **7/7 OK** (`@fila-ts/nest` 68/68 integración, `@fila-ts/example-api` 127/127 supertest, `@fila-ts/example-web` 36/36 Playwright en Chrome real).
- Pendiente en la lane paralela de backend: **I1, I2, I3, I5** (y nits de backend/empaquetado **N1, N2, N4–N8**).
