# Revisión WP1.2 · `FilaModule`

- **Alcance**: `origin/main..origin/wp/1.2-fila-module` (`3fb4a3e..5a6147d`, 9 commits: `c0a8b7a`–`5a6147d`;
  42 archivos): parser/serializador de `options` y `belongsTo` cíclico en `@fila-ts/core`, cierre de
  WP1.1 I1/I3–I7 y `FilaModule` en `@fila-ts/nest`, integración en `apps/example-api` (`products` y
  `orders`), e2e de `/panel` en `apps/example-web`, `docs/protocol.md`, `docs/WORKPLAN.md` y
  `packages/nest/README.md`.
- **Revisor**: revisor adversarial nuevo de otra familia de modelos (Gemini; implementación hecha por
  Claude). Fecha: 2026-12-05.
- **Veredicto**: **merge tras arreglar I1, I2, I3, I5 e I7**. No hay bloqueantes (B): la superficie
  expuesta al cliente HTTP (whitelist, protección de prototipos, `getUser` 401 antes de trabajo,
  validación de cuerpos/NUL, `scope` en lecturas/escrituras normales, hooks dentro de la transacción y
  sanitización de errores Prisma) aguanta los ataques probados. Los hallazgos I1, I2, I3, I5 e I7 son
  arreglos cortos (~20 líneas en total) que cierran un hueco real en `assertWhere`, un fallo funcional en
  targets de solo lectura, la pérdida del status en `HttpException` 5xx, un 500 evitable en `options` y un
  crash de arranque con TS válido. I4 e I6 son también recomendables antes de WP1.7.

## 1. Verificación ejecutada

BD aislada `fila_test_wp12rev` en Postgres `:54320` (sin `migrate reset`, sin tocar `fila_dev` ni
`fila_test`), puertos dedicados API `4580` / web `3580`, `.env` y `playwright.lane.config.ts` locales
borrados al terminar.

| Qué | Resultado |
|---|---|
| `pnpm i --frozen-lockfile` | ✅ lockfile al día, supply-chain OK |
| `CREATE DATABASE fila_test_wp12rev` + `prisma migrate deploy` | ✅ migración `20261203223101_init` aplicada |
| `pnpm turbo build typecheck lint test --force` | ✅ 25/25 tareas. Tests: core 462, nest 268, react 127, example-api 73, example-resources 26, example-web 11 |
| `pnpm --filter @fila-ts/nest test:e2e` (contra `fila_test_wp12rev`, schema `fila_nest_it`) | ✅ 66/66 (compile 43, mapped 19, errors 4) |
| `pnpm --filter @fila-ts/example-api test:e2e` (contra `fila_test_wp12rev`) | ✅ 100/100 (fila 53, customers 30, fila-scope 15, health 2) |
| Playwright con `playwright.lane.config.ts` local (API :4580, web :3580, `NEXT_DIST_DIR=.next-e2e-wp12rev`) | ✅ 17/17 (`customers.spec.ts` + `panel.spec.ts`, incluidos `/panel/products` y `/panel/orders`) |
| Suite de 15 probes adversariales e2e (vitest + supertest contra Nest + Prisma + Postgres real, borrada antes del commit) | Hallazgos I1–I7, N1–N2 y verificación del punto WP1.3c I1 (§2–§3) |
| `tsc --noEmit` sobre `packages/nest/dist/index.d.ts` (sin `@fila-ts/source`) probando `declare module '@fila-ts/nest' { interface FilaRegister { user; tx } }` | ✅ `FilaUser` y `FilaTransaction` se resuelven correctamente también contra el `.d.ts` publicado |
| Inspección de `packages/{core,nest}/dist/index.d.ts` | ✅ sin `any` en la API pública |

Al terminar se borraron `.env`, `playwright.lane.config.ts`, `.next-e2e-wp12rev`, el probe temporal y
los reportes de Playwright, y se revirtió el cambio de `next build` en `apps/example-web/tsconfig.json`.

## 2. Hallazgos

No hay hallazgos bloqueantes (**B**).

### I1 · `checkForeignKeys` evalúa el `scope` del resource destino con la operación del padre (`create`/`update`) en lugar de `options`

- **Dónde**: `packages/nest/src/module/resource.service.ts:338` (invocado desde `create` en `:136` y
  `update` en `:160`).
- **Causa**: al validar una FK `belongsTo`, `checkForeignKeys` llama a `this.scope(target, call, operation)`
  pasando la operación del resource padre (`'create'` o `'update'`). En cambio, `options/:relation`
  (`:123`) llama a `this.scope(target, call, 'options')`.
- **Escenario (probe)**: `customers` es un resource de solo lectura para un rol (`scope: ({ operation }) => operation === 'create' || operation === 'update' ? { id: -1 } : undefined`), pero ese rol sí puede crear pedidos asignándolos a clientes existentes.
  - `GET /api/admin/orders/options/customer` → llama a `customers.scope` con `operation: 'options'` → **200** con `[1, 2, 3]`.
  - `POST /api/admin/orders` con `{ reference: 'ORD-FK-OP', customerId: 1, total: '10' }` → llama a `customers.scope` con `{ resource: 'customers', operation: 'create' }` → **422** `{ customerId: ['The selected customer does not exist'] }`.
  - `PATCH /api/admin/orders/1` con `{ customerId: 1 }` → llama a `customers.scope` con `operation: 'update'` → **422**.
  El `scope` de `customers` no tiene forma de distinguir "están creando un `Customer`" de "están
  referenciando un `Customer` existente desde un `Order`".
- **Arreglo**: en `checkForeignKeys` (`resource.service.ts:338`), llamar `this.scope(target, call, 'options')`
  (la misma operación que lista los destinos seleccionables en `options/:relation`) y precisarlo en
  `docs/protocol.md §11.2`. Añadir un test e2e con un destino cuyo `scope` bloquea `create`/`update` y
  permite `options`.

### I2 · `assertWhere` deja pasar instancias de clase, `Map` o `Set` anidadas y Prisma amplía el `scope` en silencio

- **Dónde**: `packages/nest/src/query/compile.ts:369` (`if (!isPlainObject(value)) return;`).
- **Causa**: la corrección de B1 de WP1.1 exige un objeto plano en el nivel superior (`:343`), y su
  comentario (`:336-340`) documenta que rechaza objetos no planos también anidados, salvo valores escalares
  de Prisma (`Date`, `Decimal`, `Uint8Array`). Sin embargo, la línea 369 retorna sin error para **cualquier**
  objeto no plano que no tenga `.then`: instancias de clase, `Map`, `Set`, `RegExp`, etc. Prisma 7 trata
  esos objetos sin claves enumerables como `{}` dentro de `AND`/`OR` o relaciones, abriendo el scope.
- **Escenario (probe contra Postgres con 30 productos)**:
  - `scope: () => ({ AND: [new Map([['active', true]])] })` → `GET /api/admin/products` devuelve **200** con `total: 30` (todos los registros).
  - `scope: () => ({ AND: [new FilterObj()] })` (instancia de clase con getter `active`) → **200** con `total: 30`.
  - `scope: () => ({ AND: [new Set([1])] })` → **200** con `total: 30`.
- **Arreglo**: en `checkWhereValue` (`compile.ts:369`), aceptar únicamente los escalares no primitivos que
  Prisma soporta (`value instanceof Date || value instanceof Uint8Array || isDecimalLike(value)`) y lanzar
  `QueryCompileError` para cualquier otro objeto no plano. Añadir tests unitarios y de integración contra
  Postgres con `{ AND: [new Map()] }` y `{ AND: [new CustomClass()] }`.

### I3 · `FilaExceptionFilter` degrada a HTTP 500 cualquier `HttpException` 5xx (`503`, `502`, `504`…)

- **Dónde**: `packages/nest/src/module/exception.filter.ts:73` (`if (status >= 500) return filaError('internal', INTERNAL);`).
- **Causa**: `docs/protocol.md §11.1` y `§11.3` (y `packages/nest/README.md:108-109, 148`) garantizan que
  una `HttpException` lanzada por `getUser` o un hook conserva su status. `normalizeHttpException` convierte
  cualquier `status >= 500` en `filaError('internal', INTERNAL)`, cuyo `statusCode` está fijado a **500**.
  Además es incoherente con `:57-61`, donde `new HttpException({ statusCode: 503, message: 'Maintenance', code: 'internal' }, 503)` sí devuelve 503.
- **Escenario (probe)**:
  - `getUser` lanza `new ServiceUnavailableException('Auth provider down')` → respuesta HTTP **500** `{ statusCode: 500, message: 'Internal server error', code: 'internal' }`.
  - `beforeCreate` lanza `new ServiceUnavailableException('Upstream maintenance')` o `new BadGatewayException()` → respuesta HTTP **500**.
- **Arreglo**: en `normalizeHttpException` (`exception.filter.ts:73`), conservar `status` en `statusCode`
  cuando `status >= 500` (`return { statusCode: status, message: INTERNAL, code: 'internal' }`), manteniendo
  el mensaje genérico para no filtrar detalles internos pero respetando 502/503/504 en HTTP y en el cuerpo.
  Añadir test con `ServiceUnavailableException` en `getUser` y en un hook.

### I4 · `FilaExceptionFilter` global secuestra rutas ajenas que contengan `/{path}` en cualquier segmento (y toda la app si `path === ''`)

- **Dónde**: `packages/nest/src/module/exception.filter.ts:110-112`:
  `this.prefix = path ? new RegExp(\`^(?:/[^/]+)*?/\${path}(?:/|$)\`) : /^\\//;`
- **Causa**: al no conocerse el `globalPrefix` de Nest, el regex acepta cualquier número de segmentos antes
  de `/{path}`.
- **Escenario (probes)**:
  - En `AppModule` (`path: 'admin'`, `globalPrefix: 'api'`), `GET /api/users/admin/profile` (404) devuelve
    `{ statusCode: 404, message: 'Cannot GET /api/users/admin/profile', code: 'not_found' }` (cuerpo Fila)
    en lugar del formato Nest (`{ statusCode: 404, message, error: 'Not Found' }`).
  - Un controlador no-admin `@Controller('users/admin')` que lanza `new Error(...)` en `GET /api/users/admin/fail`
    es capturado por `FilaExceptionFilter` y responde `FilaErrorBody` con `code: 'internal'`, rompiendo la
    promesa de coexistencia del README (`"other routes keep Nest's default handling"`).
  - Con `path: ''` (soportado por `protocol.md §11.4`), `this.prefix` es `/^\//` y el filtro global intercepta
    **todas** las rutas de la aplicación, incluido `/api/health`.
  - Adicionalmente, `GET /api/%61dmin/nope` no coincide con `this.prefix` porque `requestPath` no decodifica
    percent-encoding y cae al formato Nest.
- **Arreglo**: inyectar `@Optional() ApplicationConfig` de `@nestjs/core` (para leer `getGlobalPrefix()`
  real de la app) o aceptar un `globalPrefix?: string` opcional en `FilaModuleExtras` y anclar el prefijo
  exactamente al inicio (`^/{globalPrefix}/{path}(?:/|$)`), decodificando de forma segura el path (con
  `try { decodeURIComponent(...) }`). Documentar que con `path: ''` el filtro global cubre todo bajo el
  prefijo global.

### I5 · `belongsTo(..., { searchable: [] })` pasa el arranque y devuelve 500 (`QueryCompileError`) en `?search=`

- **Dónde**: `packages/core/src/resource/whitelist.ts:302`, `packages/nest/src/query/compile.ts:402, 531-545`,
  `packages/nest/src/module/resource.service.ts:118-124`.
- **Causa**: si se pasa `searchable: []` en `belongsTo`, `relation.searchFields` queda vacío (`[]`). Ni
  `defineResource`, ni `deriveWhitelist`, ni `createListQueryCompiler` lo rechazan. Al recibir `?search=ada`,
  `parseOptionsQuery` lo acepta (no sabe si la relación tiene campos buscables) y `compileOptionsQuery` →
  `compileSearchWhere(['ada'], [])` lanza `QueryCompileError('Search needs at least one field')` → **500**.
- **Escenario (probe)**: `belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name', searchable: [] })`
  arranca sin errores; `GET /api/admin/orders/options/customer?search=ada` responde **500** `{ statusCode: 500, message: 'Internal server error', code: 'internal' }`.
  Rompe la invariante de `protocol.md §3` y la de `parseOptionsQuery` → `compileOptionsQuery`.
- **Arreglo**: elegir una de dos vías coherentes:
  1. Pasar `{ splitTerms: target.whitelist.search.splitTerms, searchable: relation.searchFields.length > 0 }`
     a `parseOptionsQuery` y devolver **400 `invalid_query`** (`This relation does not support search`),
     igual que `parseListQuery` cuando `table.search` está vacío; o
  2. Rechazar `searchable: []` en `defineResource` / `deriveWhitelist` como `ResourceDefinitionError` si toda
     relación `belongsTo` debe tener al menos un campo buscable.

### I6 · `bulkDelete` con `afterDelete` invoca el hook también para registros que `deleteMany` no llegó a borrar

- **Dónde**: `packages/nest/src/module/resource.service.ts:211-228`.
- **Causa**: `bulkDelete` abre `this.transaction` con el nivel de aislamiento por defecto (`READ COMMITTED`),
  carga `records` con `findMany`, ejecuta `beforeDelete` y luego `deleteMany({ where: andWhere(scope, { id: { in: ids } }) })`.
  Si entre `findMany` y `deleteMany` otra transacción borra o saca del scope un registro (o el propio
  `beforeDelete` lo modifica a través de `tx`), `count` es menor que `records.length`, pero la línea 227
  ejecuta `afterDelete` sobre **todos** los `records` cargados inicialmente. Con dos `bulkDelete` concurrentes
  sobre los mismos ids, `afterDelete` se ejecuta dos veces para un mismo registro.
- **Escenario (probe)**: `beforeDelete` saca el producto 3 del scope (`active: false`) usando `tx` durante
  `POST /api/admin/products/bulk/delete` con `{ ids: [3, 5] }`. Respuesta: **200** `{ count: 1 }`, pero
  `afterDelete` recibió `[3, 5]` (incluyendo el 3, que sigue vivo en la BD).
- **Arreglo**: cuando el resource tiene `beforeDelete` o `afterDelete`, ejecutar la transacción con
  `isolationLevel: 'RepeatableRead'` (como `list`, de modo que una modificación concurrente sobre una fila
  leída dispare `P2034` → 409) y comprobar que `count === records.length` (o no invocar `afterDelete` sobre
  filas no borradas si `beforeDelete` mutó el registro).

### I7 · `hooks: { beforeCreate: undefined }` falla al arrancar con `ResourceDefinitionError` pese a ser TypeScript válido

- **Dónde**: `packages/nest/src/module/registry.ts:96-98` y `packages/nest/src/module/define-resource-server.ts:30`.
- **Causa**: `tsconfig.base.json` no activa `exactOptionalPropertyTypes`, por lo que
  `defineResourceServer(products, { hooks: { beforeCreate: enabled ? fn : undefined } })` compila sin errores.
  `buildRegistry` comprueba `server.scope !== undefined && typeof server.scope !== 'function'` (`:93`), pero
  en `:97` hace `if (typeof fn !== 'function')` sin omitir `undefined`.
- **Escenario (probe)**: `FilaModule.forRoot` con `hooks: { beforeCreate: undefined }` lanza en arranque
  `ResourceDefinitionError: Invalid resource "products": - hooks.beforeCreate must be a function`.
- **Arreglo**: en `registry.ts:97`, cambiar a `if (fn !== undefined && typeof fn !== 'function')` (y
  opcionalmente omitir claves `undefined` al congelar `hooks` en `defineResourceServer`).

---

### Menores (N)

- **N1 · `parseOptionsQuery`: `?search=%20%20&ids=1` da 400 mientras `?search=&ids=1` da 200.**
  `packages/core/src/protocol/options-query.ts:110-138`. Comprobado en probe: tras `.trim()`, `search` es
  `undefined`, pero la línea 136 comprueba `raw.search !== undefined && raw.ids !== undefined`. Debería
  comprobar `search !== undefined` (o `raw.search.trim() !== ''`), igual que `parseListQuery` trata solo
  espacios como ausente.
- **N2 · P2002 de otro modelo en un hook reporta el campo ajeno en `errors` (WP1.1 N6).**
  `packages/nest/src/module/exception.filter.ts:66`, `packages/nest/src/prisma/errors.ts:81-88`. Comprobado
  en probe: si `orders.hooks.afterSave` provoca un P2002 en `Customer_email_key`, `POST /api/admin/orders`
  responde `422 unique` con `{ errors: { email: ['Has already been taken'] } }` (campo inexistente en `orders`).
  Lo mismo ocurre con campos internos de un `@@unique` compuesto no presentes en `input`. Arreglo: pasar el
  modelo/input del resource activo a `prismaErrorToFilaError` y caer en `_form` si el constraint es de otro
  modelo.
- **N3 · `packages/nest/README.md` desactualizado en dos líneas de `Query compiler`.**
  `:265` sigue diciendo *"throws `QueryCompileError` on any mismatch"* en arranque (ahora es
  `ResourceDefinitionError`, WP1.1 I7) y `:284` muestra `compileSelect(whitelist)` sin el segundo parámetro
  obligatorio `metadata` (WP1.1 I4).
- **N4 · `checkForeignKeys` consulta `id: value` sin usar `parsed.data` del codec.**
  `packages/nest/src/module/resource.service.ts:330, 340`. Si un host tipa una FK UUID como `z.string()` en
  `input` sobre una columna `String` sin `@db.Uuid` y recibe un UUID en mayúsculas, `safeParse` lo normaliza
  a minúsculas en `parsed.data`, pero la línea 340 consulta `value` sin normalizar. Usar `parsed.data`.
- **N5 · Claves de `hooks` desconocidas no se detectan en `buildRegistry`.**
  `packages/nest/src/module/registry.ts:96-98`. Un typo como `hooks: { beforeSave: fn }` (en JS o tras un
  spread/cast) se ignora en silencio. Validar contra el conjunto de los 5 hooks soportados.
- **N6 · Deudas menores arrastradas de WP1.1/WP1.3.**
  - `packages/nest/package.json:47` conserva `@prisma/dmmf` en `dependencies` sin uso y `:7` tiene
    `"sideEffects": false` con `dist/prisma-generator.js` (WP1.1 N4).
  - `packages/nest/src/query/integration/global-setup.ts:33, 87` sigue sin guard `fila_test*` antes de
    `DROP SCHEMA fila_nest_it CASCADE` (WP1.1 N5).
  - `apps/example-api/test/fila-fixtures.ts:32` usa `/\/fila_test(_[a-z0-9]+)?(\?|$)/` sin anclar a
    `new URL(url).pathname` (mismo nit WP1.3 N11).
  - Queda pendiente para WP1.6 el test de contrato `createFilaDataProvider` ↔ `FilaModule` real (WP1.3 I5)
    una vez que `@fila-ts/react` migre `relationOptionsParams` y `custom()` a `serializeOptionsQuery`.

## 3. Punto específico: WP1.3c I1 (`options/:relation?search=` con 9+ palabras)

- **Qué hace el servidor de WP1.2 (verificado en código y con probes HTTP)**:
  - `packages/nest/src/module/resource.service.ts:118-120` llama a `parseOptionsQuery(rawQuery(call.request), relation.idCodec, { splitTerms: target.whitelist.search.splitTerms })`.
  - `packages/core/src/protocol/options-query.ts:115-118` divide con `splitSearchTerms(text, options.splitTerms ?? true)` (deduplicando sin distinguir mayúsculas) y si `searchTerms.length > MAX_SEARCH_TERMS` (8), devuelve **HTTP 400 `invalid_query`**:
    `{ statusCode: 400, message: "Invalid query: At most 8 search terms are allowed", code: "invalid_query", errors: { search: ["At most 8 search terms are allowed"] } }`.
  - Comprobado con probes reales sobre `/api/admin/orders/options/customer`:
    - 9 palabras distintas (`w0 … w8`, con el default `splitSearchTerms: true` de `customers`) → **400 `invalid_query`**.
    - 9 palabras repetidas (`ada` × 9 = 1 término único) → **200 OK**.
    - Si el resource destino fija `table.splitSearchTerms: false` → 9 palabras distintas = 1 término → **200 OK**.
- **Dónde alinearlo (recomendación)**: **en el cliente (`@fila-ts/react`, en WP1.6)**, manteniendo el **400 estricto en el servidor**.
  - **Motivos**:
    1. **Coherencia de protocolo**: `docs/protocol.md §4, §6, §7, §10.4` mantienen una regla única en toda la API: el servidor rechaza con 400 todo lo que supera los límites `MAX_*` (nunca altera ni trunca silenciosamente una query), mientras que el cliente acota la entrada de UI antes de enviarla (exactamente como ya hace `boundSearch` en `getList` tras WP1.3c).
    2. **WP1.6 ya tiene que tocar `relationOptionsParams`**: como señala la desviación de WP1.2 en `docs/WORKPLAN.md`, `relationOptionsParams` está roto contra este servidor porque serializa `?ids=1,2` (en vez de `?ids=1&ids=2` vía `serializeOptionsQuery`) y limita `ids` a `MAX_OPTIONS` en vez de `MAX_IN_VALUES`. Al migrarlo en WP1.6 a `serializeOptionsQuery`, basta aplicar el mismo acotado a `MAX_SEARCH_TERMS` (`boundSearch`, aceptando `splitTerms?: boolean`, por defecto `true`, y pasando `relation.resource().table.splitSearchTerms` desde el combobox de WP1.6), con un test de 9+ palabras contra `parseOptionsQuery`.
    3. **Tradeoff de la alternativa (recortar en el servidor)**: evitaría que llamadas directas a `relationOptionsParams` sin `splitTerms` necesiten saber la configuración del destino, pero rompería la simetría entre `GET /:resource?search=` y `GET /:resource/options/:relation?search=` (contradiciendo §10.4 *"misma semántica que §6"*) y sería el único límite `MAX_*` del protocolo que trunca en silencio en servidor.
  - **Detalle a precisar en `docs/protocol.md §10.4`**: anotar explícitamente que `options/:relation?search=` usa el `splitSearchTerms` del resource **destino** (tal como implementa `resource.service.ts:119`), para que WP1.6 lea el flag del destino y no del padre.

## 4. Cumplimiento de WP1.2 y hallazgos heredados

| Requisito / hallazgo heredado | Estado | Notas |
|---|---|---|
| WP1.0 §7.2: borrar placeholder `FilaModuleOptions` y exportar `contracts.ts` | ✅ | `fila.module-definition.ts` re-exporta `contracts.ts`; `index.ts` exporta todos los contratos |
| WP1.0 §7.3: `FilaRegister` (module augmentation para `user` y `tx`) | ✅ | Verificado en `@fila-ts/source` y contra `dist/index.d.ts` |
| WP1.0 I1: `belongsTo` cíclico tipado por schema (`SchemaTarget`) | ✅ | `define-resource.ts:147-154`, tests self-relation y A↔B |
| WP1.0 I3: `ctx.tx` en hooks, `afterSave`/`afterDelete` dentro de la transacción | ✅ | Todos los hooks corren dentro de `this.transaction` y hacen rollback ante excepción (verificado en e2e) |
| WP1.0 I5: `parseOptionsQuery`/`serializeOptionsQuery` en core, `?ids=` repetido sin conflicto con `,`, tope `MAX_IN_VALUES` | ✅ | Verificado; ver N1 para `?search=%20%20&ids=1` y §3 para alineación con cliente |
| WP1.1 I1: `uniqueWhere(scope, id)` para `update`/`delete` | ✅ | Usado en `update`/`remove`, probado contra Postgres (`mapped.e2e-spec.ts`) |
| WP1.1 I3: rechazar en arranque `String @db.Uuid`/`@db.Inet` filtrado/buscado y `DateTime @db.Time` filtrado | ✅ | `compile.ts:422-445, 539-544`, tests unitarios y contra Postgres |
| WP1.1 I4: validar `select` contra metadata aunque la whitelist venga sin ella | ✅ | `compileSelect(whitelist, metadata)` + `createListQueryCompiler`; actualizar README (N3) |
| WP1.1 I5: P2000/P2007/P2011/P2020 → 422 `_form`, P2034 → 409 | ✅ | Probado con errores reales en `mapped.e2e-spec.ts` (P2000, P2020, P2007) y unit tests |
| WP1.1 I6: fixture Postgres ampliado (`@map`, `@@map`, `@@unique(map:)`, scope relacional + `or`, ids uuid y string) | ✅ | `extra.prisma` (`Workshop`, `Gadget`, `Country`) + 19 tests en `mapped.e2e-spec.ts` |
| WP1.1 I7: `compileOptionsQuery`/`toOption` + formato único `ResourceDefinitionError` en arranque | ✅ | Unificado en `buildRegistry`, `onModuleInit`, compiler y serializer |
| F0 gate N3: filtro normaliza todas las `HttpException` bajo el prefijo admin; P2003 genérico | ⚠️ | P2003 genérico OK; 413/400/404/415 OK; ver I3 (5xx → 500) e I4 (regex demasiado ancho) |

## 5. Verificado y correcto

- **Whitelist y ataques de protocolo**: `__proto__`, `constructor`, parámetros desconocidos o repetidos,
  sorts/filtros/operadores fuera de whitelist, JSON mal formado en `filters` → todos 400 `invalid_query` sin
  contaminación de prototipos. `options/__proto__` y `options/constructor` → 404.
- **Ids**: mal formados (`abc`, `01`, `1.5`, `-1`, overflow int32) → 404 `not_found`. En `PATCH`, un `id`
  en el cuerpo es descartado por `resource.update` y nunca altera la PK (comprobado en probe).
- **`getUser` y `Content-Type`**: `FilaGuard` corre antes de validar query/body y de tocar BD; `null`/`undefined`
  → 401 `unauthorized`; `Error` plano → 500 genérico sin filtrar el mensaje; `POST`/`PATCH` sin
  `application/json` (incluido sin cabecera ni cuerpo) → 415 `unsupported_media_type`; `GET`/`DELETE` no
  exigen `Content-Type`.
- **Cuerpos y límites de plataforma**: cuerpo vacío con `application/json` → 422 por campo; JSON mal formado
  → 400 `bad_request`; cuerpo > 100 KB con filtro global → 413 `payload_too_large` (comprobado en probe);
  NUL en valor o clave (incluida `"__proto__"`) → 422 sin mutar `Object.prototype`; JSON anidado > 32
  niveles falla cerrado con 422.
- **`scope`**: combinado con AND en `list`/`count` (en `RepeatableRead`, garantizando snapshot coherente),
  `get`, `update`, `delete`, `bulkDelete` y `options` (scope del destino). Comprobado en probe que también
  un `PATCH` que saca el registro del scope hace rollback completo con **403 `forbidden`** (en `fila-scope.e2e-spec.ts`
  solo se cubría `POST`).
- **Transacción y hooks**: `beforeCreate`, `beforeUpdate`, `afterSave`, `beforeDelete`, `afterDelete`
  corren dentro de la transacción interactiva con `tx`; lanzar en cualquiera revierte tanto la escritura del
  resource como las escrituras hechas mediante `tx`; retornar no-objeto en `beforeCreate`/`beforeUpdate` →
  500 genérico.
- **Errores Prisma**: P2002 (simple y compuesto con `map:`) → 422 `unique` por campo; P2025 → 404; P2003 →
  409 genérico sin nombres de tabla/constraint; P2000/P2007/P2011/P2020 → 422 `_form`; P2034 → 409;
  `QueryCompileError` y `PrismaClientValidationError` → 500 genérico solo al log.
- **Coexistencia y arranque**: `customers` convive con `controller: false` y su controlador manual de WP0.2;
  `products` y `orders` cargan en `/panel` en Playwright sin errores de consola; todos los errores estáticos
  y de `onModuleInit` salen agregados en un único `ResourceDefinitionError`.

## 6. Qué hacer antes del merge

1. **I1**: cambiar `this.scope(target, call, operation)` a `'options'` en `checkForeignKeys` (`resource.service.ts:338`) y documentarlo en `protocol.md §11.2`.
2. **I2**: restringir `checkWhereValue` (`compile.ts:369`) a `Date`, `Uint8Array` y `Decimal`, rechazando cualquier otro objeto no plano anidado.
3. **I3**: conservar `status` en `normalizeHttpException` (`exception.filter.ts:73`) para `HttpException` 5xx (`502`/`503`/`504`).
4. **I5**: rechazar `belongsTo(..., { searchable: [] })` en arranque o responder 400 `invalid_query` en `parseOptionsQuery` (nunca 500).
5. **I7**: permitir valores `undefined` en `server.hooks` dentro de `buildRegistry` (`registry.ts:97`).
6. Recomendado en este commit o en WP1.7: **I4** (anclar el prefijo global en `FilaExceptionFilter`), **I6** (`RepeatableRead` / comprobación de `count` en `bulkDelete` con hooks) y los nits N1–N5.
7. En WP1.6: alinear `relationOptionsParams` con WP1.2 (`serializeOptionsQuery`, `MAX_IN_VALUES`, acotado de `search` a `MAX_SEARCH_TERMS` usando `splitSearchTerms` del destino, y test de contrato cliente ↔ `FilaModule`).

## 7. Correcciones

Rama `wp/1.2-review-fixes` (sobre `review/wp1.2`), un commit por hallazgo; cada uno con un test que falla sin
el arreglo (comprobado revirtiendo el código).

| Hallazgo | Estado | Commit | Cómo |
|---|---|---|---|
| I7 | ✅ | `9914c79` | `buildRegistry` ignora hooks `undefined`; `defineResourceServer` los descarta. Test unitario |
| N5 | ✅ | `9914c79` | Una clave de `hooks` desconocida es `ResourceDefinitionError` |
| I3 | ✅ | `bc99fff` (+ e2e en `392ecea`) | `normalizeHttpException` conserva el status 5xx con el mensaje genérico y `code: 'internal'`; §9.1 lo documenta. Tests: `toFilaErrorBody` y e2e con 503 desde `getUser` y desde un hook |
| I2 | ✅ | `740062b`, `e8ef663` | `assertWhere` solo acepta objetos planos; hojas permitidas `Date`, `Uint8Array` y `Decimal` (`isDecimalLike` del serializador). `Map`/`Set`/`RegExp`/instancias de clase anidados → `QueryCompileError`. Tests unitarios y contra Postgres (con un `Decimal` real) |
| I5 | ✅ | `0d753fd` | Se eligió la vía 2 (coherente con la invariante "`searchFields` nunca vacío" que `compileSearchWhere` asume): `belongsTo(…, { searchable: [] })` es `ResourceDefinitionError` al arrancar. Documentado en §10.4 |
| N1 | ✅ | `6472b6f` | Un `search` en blanco junto a `ids` no es conflicto |
| I1 | ✅ | `392ecea` | `checkForeignKeys` evalúa el scope del destino con `operation: 'options'`; §11.2 lo precisa. e2e con un destino cuyo scope bloquea todo salvo `options` (antes: 422) |
| N4 | ✅ | `392ecea` | La clave foránea se consulta con `parsed.data` del codec |
| I4 | ✅ | `db59c4d` | El filtro lee el prefijo global real (`ApplicationConfig`, por petición), ancla `^/{globalPrefix}/{path}(?:/\|$)`, decodifica percent-encoding y no distingue mayúsculas. Con `path: ''` solo cubre `/{globalPrefix}/{resource}` de los resources con controlador, no el resto de la app. Tests unitarios (`adminPrefixPattern`) y e2e (`fila-prefix.e2e-spec.ts`); §11.4 y README |
| I6 | ✅ | `1699715` | `bulkDelete` con hooks corre en `RepeatableRead` (cambio concurrente → P2034 → 409) y `afterDelete` solo recibe los registros realmente borrados (si `count < records.length` se relee qué sigue vivo). e2e de ambos casos; §11.3 |
| N3 | ✅ | `ba7dab7` | README: `ResourceDefinitionError` y `compileSelect(whitelist, metadata)` |
| §3 | ✅ | `ba7dab7` | §10.4: `?search=` usa el `splitSearchTerms` del resource destino y responde 400 con más de `MAX_SEARCH_TERMS`; el servidor sigue estricto y el cliente se alinea en WP1.6 |

**Verificación** (BD aislada `fila_test_wp12fix`, `.env`, config de Playwright, `.next-e2e-wp12fix` y la BD
borrados al terminar): `pnpm turbo build typecheck lint test --force` 25/25 (core 463, nest 290, react 127,
example-api 73, example-resources 26, example-web 11); e2e `@fila-ts/nest` 68/68; e2e `@fila-ts/example-api`
110/110; Playwright (API :4600, web :3600) 17/17.

**Pendiente**
- **N2** (P2002 de otro modelo en un hook reporta el campo ajeno): no es barato (hay que pasar modelo/input
  a `prismaErrorToFilaError`); a WP1.7.
- **N6**: `@prisma/dmmf` sin uso y `sideEffects: false` junto al generador, guard `fila_test*` del
  `global-setup` de nest y regex sin anclar de `fila-fixtures.ts`: deudas de WP1.1/WP1.3 sin tocar aquí.
- **WP1.6**: alinear `relationOptionsParams` con `serializeOptionsQuery`/`MAX_IN_VALUES`, acotar `search` a
  `MAX_SEARCH_TERMS` con el `splitSearchTerms` del destino y el test de contrato cliente ↔ `FilaModule`.
- `getGlobalPrefix().exclude` (rutas excluidas del prefijo global) no se tiene en cuenta en el filtro global.
