# Revisión global del gate F1 (Claude)

> Fecha: 2026-12-06. Revisor: subtarea Claude nueva (rol `review`), sin el contexto de quien implementó.
> Hay otra revisión independiente en paralelo (Gemini); no la he leído.
> Alcance: `main` @ `0f7e221` (Fase 1 completa, WP1.0–WP1.7). Foco: la seguridad de la whitelist y de la
> validación de punta a punta.
> Referencias: `docs/protocol.md` (normativo), WORKPLAN §6 (condiciones del gate F0 y Gate F1),
> `docs/reviews/F0-gate.md` y los pendientes de `docs/reviews/wp1.*.md`.

## 1. Verificación ejecutada

Postgres nativo de DBngin en `:5432`, con BDs propias `fila_test_f1c` (e2e) y `fila_dev_f1c` (seed de dev
para los probes), creadas para la revisión y borradas al terminar. `fila_dev` y `fila_test` no se tocaron.

| Comando | Resultado |
|---|---|
| `pnpm i --frozen-lockfile` | OK |
| `pnpm turbo build typecheck lint test --force` | **27/27 OK** (0 en caché): core 470, nest 290, react 368, example-resources 25, contract-tests 3, example-api 1 |
| `E2E_API_PORT=4710 E2E_WEB_PORT=3710 E2E_NEXT_DIST_DIR=.next-e2e-f1c pnpm e2e` | **7/7 OK**: `@fila-ts/nest` 68/68, `@fila-ts/example-api` 127/127, Playwright 34/34. Se revirtió el cambio de Next en `apps/example-web/tsconfig.json` |
| Probes HTTP contra la API real (`dist/main.js` en `:4711`, `fila_dev_f1c` con el seed: 200 customers, 400 orders) | Unos 130 casos con `fetch` (scripts en el scratchpad, no commiteados). Resultados en §2 |
| Probe de `scope` (spec e2e temporal, borrada): `FilaModule` con scopes como en `fila-scope.e2e-spec.ts` (alice ve los customers `@example.com` y sus orders), un resource `raw-orders` sin `belongsTo` y un `getUser` que devuelve `false`/`0`/`''` | 30 escenarios. Resultados en §2 |
| Comparación de las whitelists de cliente (`deriveWhitelist(r)`) y servidor (`deriveWhitelist(r, filaMetadata)`) de los 4 resources y de dos resources con la nulabilidad cambiada | Los 4 resources: iguales. Con la nulabilidad cambiada difieren y nadie avisa (I3) |
| Carga: 300 GET de lista concurrentes, y una lista "peor caso" (50 nodos en profundidad 3, 8 términos de búsqueda sobre una relación, 3 sorts, `perPage=100`) | 300/300 → 200 en 240 ms. Peor caso: 110–170 ms en caliente y 30 en paralelo en 670 ms |

Limpieza: API parada, spec y scripts borrados, `.env` temporal borrado, `.next-e2e-f1c`, `playwright-report`
y `test-results` borrados, y las dos BDs eliminadas.

## 2. Tabla de ataques

`alice` es el usuario con scope del probe; los demás casos van contra la API del ejemplo, que no tiene scope.

### 2.1 Query de lista (`GET /:resource`)

| Ataque | Resultado |
|---|---|
| Filtro sobre un campo que no existe (`passwordHash`) o que no es filtrable (`users.name`) | 400 `invalid_query` con la lista de filtrables ✅ |
| `__proto__`, `constructor` como campo de filtro o de sort | 400 ✅ |
| Una relación no declarada (`items.quantity`), dos saltos (`customer.orders.total`), un atributo de la relación que no está en la whitelist (`customer.phone`), el objeto de la relación (`customer`) | 400 ✅ |
| Un operador que el tipo no admite (`lt` sobre un string), un operador desconocido (`search`) o uno nativo de Prisma (`equals`) | 400 ✅ |
| Inyectar un objeto como valor (`{ not: 'x' }`) o un array en `eq` | 400 ✅ |
| Una clave extra en la condición (`mode: 'default'`) | 400 ✅ |
| `null` sobre un campo no nullable / sobre uno nullable | 400 / 200 ✅ |
| Un enum mal escrito, `total` (Decimal no filtrable), ids `1.5`, `"0x1"` o `2147483648` | 400 ✅ |
| `in` con 101 valores / con 100 | 400 / 200 ✅ |
| Profundidad 4, 51 nodos, un string de 256, NUL, `0000-01-01`, un date-time sin offset, `0001-01-01T00:00:00+01:00` (año 0 en UTC), `9999-12-31T23:59:59-01:00` | 400 ✅ |
| `%` literal en `contains` y en `search` | 200 y 0 resultados (escapado) ✅ |
| `$search` dentro de `filters`, JSON malformado, `filters` de 10 001 caracteres | 400 ✅ |
| Sort no ordenable (`phone`), `customer.email` (buscable pero no ordenable), `--name`, 4 claves, una clave duplicada, el parámetro repetido | 400 ✅ |
| `search` con 9 términos, con 256 caracteres o con NUL | 400 ✅ |
| `perPage` 101, 0 o `1e2`; `page` 100 001 | 400 ✅ |
| Parámetros desconocidos (`select`, `include`, `q`) | 400 ✅ |
| URL > 16 KB | 431 de Node, sin el cuerpo del protocolo (N4) |

### 2.2 Ids, `options/:relation` y rutas

| Ataque | Resultado |
|---|---|
| `/customers/0x2`, `007`, `%201%20`, `-1`, `1.0`, `2147483648`, `abc`, `1;DROP`, `__proto__` | 404 `not_found` ✅ |
| `options/items` (relación que no existe), `options/__proto__`, `customers/options/orders` (hasMany) | 404 ✅ |
| `search` e `ids` juntos; 101 `ids`; `ids=1,2`; `ids=0x1`; un parámetro desconocido; NUL; 9 términos | 400 ✅ |
| Buscar por un campo que no está en `searchable` (teléfono) | 0 resultados ✅ |
| `PUT`, `bulk/update`, rutas desconocidas | 404 con el cuerpo del protocolo ✅ |

### 2.3 Escrituras (mass assignment, tipos, cuerpo)

| Ataque | Resultado |
|---|---|
| `POST /customers` con `id`, `createdAt`, `updatedAt`, `orders: { create: … }`, `isAdmin` y `__proto__` | 201: todo eso se descarta. El id y las fechas los genera la BD ✅ |
| `POST /orders` con `customer: { connect: { id: 1 } }` o `customer: { create: … }` | La relación se descarta; sin `customerId` → 422 `Required` ✅ |
| `customerId` como `"1"` o `{ connect }` | 422 ✅ |
| `customerId` inexistente | 422 "The selected customer does not exist" ✅ |
| `total` como número, `1e3` o con demasiados dígitos; un `status` fuera del enum | 422 ✅ |
| NUL en una clave o en un valor | 422 en su path ✅ |
| Cuerpo array / `null` / malformado | 422 `_form` / 400 / 400 ✅ (el 400 copia el texto de `JSON.parse`, N5) |
| `text/plain`, `x-www-form-urlencoded`, `application/jsonx`, `application/vnd.api+json` | 415 ✅ (además impide el CSRF con formularios simples) |
| Cuerpo de 200 KB | 413 `payload_too_large` ✅ |
| `PATCH` con `id` | Se descarta el `id` ✅ |
| `PATCH {}` | Sin cambios (no resetea defaults) ✅ |
| `PATCH` con `email: null` | 422 ✅ |
| `PATCH` con un email único de otro registro | 422 `unique` ✅ |
| `PATCH` de `customerId` a un id inexistente | 422 ✅ |
| `bulk/delete` con `[true]`, `["1"]`, 101 ids, `[]`, una clave extra o `where` | 422 ✅ |
| `bulk/delete` o `DELETE` de un customer con orders | 409, todo o nada ✅ |
| `POST /users` con `role: 'admin'` | 201: es lo que la demo hace a propósito (está documentado en `usage.md:263-278` y no hay policies hasta WP2.1) |
| `POST /users` con `passwordHash` | Se descarta; el modelo no tiene esa columna ✅ |

### 2.4 Scope y `getUser` (probe con `alice`)

| Ataque | Resultado |
|---|---|
| Lista de orders con `id in [2]`, un grupo `or` con `id = 2`, `nin []` o `customerId in [2]`; buscar `bob` a través de la relación | Solo ve sus orders (1, 3, 4) o 0 resultados: el scope se combina con AND y no se puede ampliar ✅ |
| `GET`, `PATCH` y `DELETE /orders/2` (fuera del scope) | 404 (no 403: no confirma que exista) ✅ |
| `PATCH /orders/1` o `POST` con `customerId: 2` (customer fuera del scope destino) | 422 en `customerId` ✅ |
| `bulk/delete [2]` | `{ count: 0 }` ✅ |
| `options/customer?ids=2`, `?search=bob` y sin parámetros | Solo Ada y Cy ✅ |
| `PATCH /orders/1` con `customer: { connect: { id: 2 } }` | Se descarta; la order sigue con el customer 1 ✅ |
| `POST /customers` con un email de otro dominio | 403, con rollback ✅ |
| `POST /customers` o `PATCH /customers/1` con el email de Bob (fuera del scope) | 422 `unique`: confirma que el email existe fuera del scope (N1) |
| **`POST /raw-orders` (Order sin `belongsTo`) con `customerId: 2`** | **201: la FK apunta a un customer fuera del scope de alice (I1)** |
| **`getUser` devuelve `false`, `0` o `''`** | **200 en lugar de 401 (I2)** |
| Sin usuario | 401 antes de cualquier otra comprobación ✅ |
| Un scope que devuelve `{ email: undefined }` o `null` | 500 genérico; el detalle va solo al log. Falla cerrado ✅ |

### 2.5 Exposición de datos y cabeceras

| Comprobación | Resultado |
|---|---|
| list, detail, create, update y delete devuelven exactamente las claves del `schema`, más la relación con `id` y `titleAttribute`. `customer.email` es buscable en orders pero no se devuelve | ✅ (`select` opt-in, `serialize.ts` hace `pick` por la whitelist) |
| `options` solo devuelve `{ value, label }` | ✅ |
| `users`: no hay `passwordHash` en el modelo; `role` sale porque está en el `schema`, que es lo declarado | ✅ |
| Los errores no llevan texto de Prisma ni SQL. P2002 nombra solo los campos del resource. Los 5xx son genéricos | ✅ |
| CORS: origen fijo (`WEB_ORIGIN`) con `credentials: true`. Un preflight desde `http://evil.test` recibe `Access-Control-Allow-Origin` del origen configurado, así que el navegador lo bloquea | ✅ |
| Cabeceras | `X-Powered-By: Express`, sin `nosniff` ni otras cabeceras de seguridad (N3) |
| `GET /api/health` (público) | Expone los recuentos de cada tabla (N2) |

## 3. Hallazgos

Resumen: **0 blocker · 3 important · 5 nit**.

La whitelist y la validación aguantan todos los ataques estructurales: campos, relaciones, operadores, valores,
claves de prototipo, límites, ids, mass assignment y escrituras anidadas. Ninguna operación permite ampliar ni
saltarse el scope. Los tres *important* están en los bordes del contrato: lo que `defineResource`/`FilaModule`
aceptan sin avisar y el contrato de `getUser`.

### Important

**I1 · Una clave foránea escrita sin `belongsTo` declarado no se comprueba contra el scope del destino, y el
módulo arranca sin avisar**
- Dónde:
  - `packages/core/src/resource/whitelist.ts:570-580` (`checkInput`): rechaza relaciones, `@updatedAt` y PKs
    generadas en `input`/`update`, pero acepta una columna FK (`isReadOnly`, en el `relationFromFields` de una
    relación).
  - `packages/nest/src/module/resource.service.ts:340-377` (`checkForeignKeys`): solo recorre
    `whitelist.relations`.
- Escenario reproducido: el resource `raw-orders` (modelo `Order`, `input` con
  `customerId: z.number().int().positive()` y sin `relations`) tiene un scope que no depende del customer
  (`{ status: 'pending' }`). Como alice, `POST /api/admin/raw-orders { reference: 'RAW-1', customerId: 2, total: '1' }`
  → **201**. La order apunta a Bob, que está fuera del scope de customers de alice, y alice la ve después en
  su lista.
  - Con `belongsTo` declarado, el mismo cuerpo en `orders` da 422.
  - Protocol §11.2 promete que "las claves foráneas aceptadas en create/update usan el scope del resource
    **destino**", pero eso solo es cierto si la relación está declarada.
- Variante del mismo hueco: un `beforeCreate`/`beforeUpdate` que añade una FK (§11.3: "PUEDEN añadir
  columnas") tampoco pasa la comprobación, porque `checkForeignKeys` se ejecuta antes del hook (`:136`, `:160`).
- Impacto: escalada horizontal (enlazar registros ajenos) en cuanto un host escriba una FK "a mano". Es fácil
  que pase: es exactamente lo que se hace antes de tener la relación en la UI.
- Arreglo (barato):
  - con metadata, `checkInput` debe dar un `ResourceDefinitionError` para toda clave de `input`/`update` que
    sea FK de una relación del modelo sin un `belongsTo` que la declare ("declare `belongsTo` o quítela del
    input");
  - documentar en §11.3 que una FK añadida por un hook es responsabilidad del hook. La alternativa es volver
    a llamar a `checkForeignKeys` con el resultado del hook.
  - Test en `whitelist.test.ts` y un e2e de scope.

**I2 · `getUser` solo falla cerrado con `null`/`undefined`: `false`, `0` y `''` pasan como usuario**
- Dónde: `packages/nest/src/module/fila.guard.ts:30` (`user === null || user === undefined`).
  El tipo `GetUser<TUser>` (`contracts.ts:77`) no lo impide cuando el host no registra `FilaRegister.user`
  (`FilaUser = unknown`), ni cuando lee de un `req.user` tipado `any`.
- Escenario reproducido: `getUser: (ctx) => { const req = ctx.switchToHttp().getRequest(); return req.isAuthenticated() && req.user; }`
  (el patrón de Passport) devuelve `false` sin sesión → `GET /customers` **200**.
  - En el probe pasó lo mismo con `0` y `''`.
  - Que alice viera solo su parte fue casualidad: el scope del probe trataba cualquier usuario que no fuera
    objeto como restringido. Con un scope `user.isAdmin ? undefined : …` la expresión `false.isAdmin` vale
    `undefined`, así que un scope típico daría acceso **sin restricción**. Con `{ ownerId: user.id }` el scope
    sería `{ ownerId: undefined }`, que `assertWhere` convierte en un 500.
- Impacto: un acceso sin autenticación que el protocolo (§11.1, "falla cerrado") dice imposible.
- Arreglo (una línea + test): rechazar con 401 cualquier valor que no sea un objeto (`typeof user !== 'object' || user === null`),
  o como mínimo cualquier falsy. Documentarlo en §11.1 y en `GetUser`. Opcional: el tipo
  `TUser extends object`.

**I3 · Si la nulabilidad del `schema` zod no coincide con la de la BD, cliente y servidor derivan whitelists
distintas sin error de arranque**
- Dónde: `packages/core/src/resource/whitelist.ts:402`: con metadata, `nullable = !field.isRequired`
  sustituye a la del zod en silencio. El cliente (`packages/react/src/table/use-resource-table.ts:32` y
  `data/data-provider.ts:244`) deriva sin metadata y usa la del zod.
- Escenarios reproducidos con `deriveWhitelist`:
  - `email: z.string().nullable()` sobre una columna `String` no nullable:
    - el cliente ofrece `null`/`nnull`, por ejemplo con un filtro `ternary` con `nullable: true`;
    - el servidor responde 400 a esa URL y la tabla pasa a su estado de error.
  - `phone: z.string()` sobre `String?`:
    - el servidor admite `null`/`nnull` y **devuelve `phone: null`**, aunque el tipo del record diga `string`;
    - un renderer o un form que confíe en el tipo recibe un `null`.

  Los 4 resources del ejemplo coinciden hoy (comparado campo a campo), pero ningún test lo garantiza de forma
  genérica.
- Contraste: protocol §3 dice que "cualquier inconsistencia entre el resource y la base de datos es un error
  de arranque (`ResourceDefinitionError`), no un 500 en runtime". Esta inconsistencia no lo es.
- Arreglo: en `describeField` con metadata, añadir un issue cuando `zod.nullable !== !field.isRequired` en las
  claves del `schema` (los paths de relación ya se marcan nullable por la FK). Así cliente y servidor quedan
  iguales por construcción. Test con los dos sentidos.

### Nit

**N1 · Oráculo de existencia fuera del scope a través de `unique` (P2002) y `conflict` (P2003)**
- Dónde: `packages/nest/src/prisma/errors.ts:81-95`.
- Escenario: alice hace `POST /customers { email: 'bob@example.org' }` o `PATCH /customers/1` con ese email →
  422 `unique`. Así sabe que existe un customer con ese email fuera de su scope. `DELETE` de un registro
  propio referenciado por registros ajenos → 409.
- Es inherente a los constraints de la BD (Filament se comporta igual). Arreglo: documentarlo en §11.2 junto
  a la nota de "lecturas a través de una relación", y que un host que lo necesite trate el caso en un hook.

**N2 · `/api/health` es público y expone el número de filas de cada tabla**
- `apps/example-api/src/health/health.controller.ts:33`. Es solo del ejemplo, pero se copiará.
- Arreglo: dejar `{ status, database: { connected } }` y mover los recuentos a un endpoint protegido o al
  log.

**N3 · Faltan cabeceras de seguridad en la app de ejemplo**
- `apps/example-api/src/configure-app.ts`: sale `X-Powered-By: Express` y no hay `nosniff`,
  `Referrer-Policy`, etc.
- Arreglo: `app.getHttpAdapter().getInstance().disable('x-powered-by')` (o helmet) en el ejemplo, y una
  línea en `docs/usage.md`. No es cosa de `@fila-ts/nest`.

**N4 · Una URL de más de 16 KB da 431 de Node, sin el cuerpo del protocolo**
- `MAX_FILTERS_PARAM_LENGTH` (10 000) cuenta caracteres decodificados. Codificado con percent-encoding, un
  JSON de filtros de 9 178 caracteres ocupa 13 744 (unas 1,5–1,8 veces más), así que un `filters` válido
  cerca del límite puede superar el `maxHeaderSize` de Node antes de llegar a Nest.
- La UI actual no se acerca: 100 ids son unos 600 caracteres.
- Arreglo: documentar el límite efectivo en §7, o bajar `MAX_FILTERS_PARAM_LENGTH` a unos 8 000.

**N5 · El 400 de un cuerpo JSON malformado reenvía el texto de `JSON.parse`**
- Ejemplo: `Unexpected token 'n', "null" is not valid JSON`. Lo normaliza `normalizeHttpException`
  (`exception.filter.ts:78-87`), que conserva el mensaje del 4xx.
- No filtra nada del servidor (es el propio cuerpo del cliente), pero §9 pide mensajes "legibles y seguros".
- Arreglo: mensaje fijo "Malformed JSON body" para los `SyntaxError` del body parser.

## 4. Estado de las condiciones heredadas

### Gate F0 (WORKPLAN §6)

| Condición | Estado |
|---|---|
| I1 escape de `LIKE` | ✅ Cerrada. `%` literal → 0 resultados en `contains` y `search` (§2.1) |
| I2 NUL | ✅ Cerrada. 400 en query, `options` y `search`; 422 en el cuerpo, en su path |
| I3 rango de fechas | ✅ Cerrada. `0000-01-01`, un offset que cae en el año 0 y `9999-12-31T23:59:59-01:00` → 400 |
| I4 `ne`/`nin` con NULL | ✅ Cerrada (protocol §5.4; tests de integración de WP1.1) |
| I5 la selección se resetea al cambiar la query | ✅ Cerrada (WP1.5, Playwright) |
| I6 estado de error en la tabla, sin reintentos en 4xx | ✅ Cerrada (WP1.3/WP1.5) |
| I7 `_form` visible | ✅ Cerrada (WP1.6, banner `role="alert"`) |
| I8 `zod` como peer del core | ✅ Cerrada. Core no tiene dependencias, solo el peer `zod` |
| I9 `@base-ui/react` como peer de react | ✅ Cerrada (peer) |
| N1 "no encontrado" en edit | ✅ Cerrada (WP1.6) |
| N2 codec de id sin coerción | ✅ Cerrada. Todos los formatos no canónicos → 404/400/422 (§2.2, §2.3) |
| N3 todas las `HttpException` con el formato del protocolo | ✅ Cerrada (415, 413, 400 JSON y 404 de ruta con `code`). Excepción: el 431 de N4, que no llega a Nest |
| N7 modos de paginación | ✅ Cerrada (§10.1) |
| N9 condición del vitest de example-web | ✅ Obsoleta: WP1.7 quitó los tests de la app |
| U1 doble GET en dev | ✅ Explicado (StrictMode, revisión WP1.3 §4) |
| U2 `prepublishOnly` que exija pnpm | ⏳ Abierta. Está prevista para antes de publicar (Fase 3); no bloquea |
| U3 flake de medianoche | ✅ Obsoleta: `customers.spec.ts` se borró en WP1.7; el spec de fechas nuevo (`resource-table.spec.ts`) corre en `timezoneId: 'UTC'` |
| U4 API sin autenticación | ✅ `getUser` es obligatorio y falla cerrado, salvo I2 |

### Pendientes de las revisiones de lanes (ninguno bloquea)

- **WP1.2 N2**: un P2002 de otro modelo dentro de un hook reporta un campo ajeno. Sigue abierto (WP1.7 lo
  deja pendiente). Solo afecta a hosts con hooks que escriben en otras tablas con uniques. Es un mensaje
  equivocado, no una fuga.
- **WP1.2 N6**: `@prisma/dmmf` sigue en las `dependencies` de `@fila-ts/nest`. Deuda de empaquetado.
- **WP1.2**: el filtro global no tiene en cuenta `getGlobalPrefix().exclude`. Abierto. Solo cambia el formato
  del error de rutas excluidas que estén bajo el path admin; caso raro.
- **WP1.5**: N2 (cotas en `readTableQuery` para URLs hostiles), N3 (i18n), N4, N7 y el resto de N6. Todos
  son UX del cliente. N2 no es un riesgo de servidor: el servidor revalida todo (§2.1).
- **WP1.6 N10 / WP1.7 I3** (mensaje `Required` de un `belongsTo` vacío): cerrado en `main` (protocol §8).
- **WP1.7**:
  - N1 (retirar `@refinedev/react-hook-form`/`react-table`): sigue abierto; los dos son todavía peers de
    `@fila-ts/react`.
  - N3 (`CLAUDE.md`/README con `/panel`): cerrado.
  - N5 (`next build` con otro dist reescribe `tsconfig.json`): sigue abierto; lo he vuelto a ver en esta
    revisión y lo he revertido.
- **WP1.7**: `DEMO_USER` sin auth real y `users.role` editable por cualquiera. Es decisión de la demo y
  está bien documentado (`usage.md:263-278`). Las policies llegan con WP2.1.

## 5. Patrones (PLAN §6) y frontera servidor/cliente

- **PLAN §6 está actualizado**: la tabla de 10 patrones repetidos y las 3 restricciones de diseño para la DSL
  cumplen el tercer punto del Gate F1. Comparto el orden. Añadiría a la tabla: **la nulabilidad declarada dos
  veces** (zod `.nullable()` y `?` en Prisma). Es el origen de I3, y el builder de campo del punto 1/2 debería
  emitirla desde un solo sitio (en generación, respetando la restricción 1).
- **La frontera es correcta**, con dos matices:
  - El servidor es la autoridad. Todo lo que valida el cliente (`parseListQuery` con su whitelist,
    `zodResolver(input/update)`, `serializeOptionsQuery`, `boundSearch`) se revalida en el servidor con las
    mismas funciones de core. No he encontrado ninguna validación que exista solo en el cliente. Las
    divergencias que hay van en el sentido seguro: el servidor rechaza más.
  - La metadata no entra en el bundle del cliente, y el `select` es opt-in: verificado, solo salen las
    claves declaradas.
  - Matiz 1, **I3**: el cliente deriva su whitelist sin metadata. Para que sea igual a la del servidor, hace
    falta que el arranque rechace las discrepancias de nulabilidad (o, en Fase 3, que el generador emita un
    artefacto público con lo que el cliente necesita).
  - Matiz 2, **I1**: la regla "una FK solo se escribe a través de `belongsTo`" debería ser estructural (un
    error de arranque), no una convención. Es la misma filosofía que ya aplica `checkInput` a las relaciones
    y a las PKs generadas.
- **Policies (Fase 2)**: hoy la única autorización es `scope` (por filas) más los hooks. No hay autorización
  por campo ni por operación (el caso de `users.role`). WP2.1 debería incluir "puede escribir el campo X" en
  el servidor, no solo `useCan` en la UI.

## 6. Veredicto

**Pasa con condiciones.** Ningún blocker:
- la whitelist resiste toda la tabla de ataques (§2.1–§2.3);
- el scope se aplica a list, count, get, update, delete, bulk, options y las FKs declaradas, y no se puede
  ampliar;
- los errores no filtran nada interno;
- el gate y los e2e están en verde.

Condiciones, antes de cerrar la primera lane de Fase 2 (las tres son baratas y llevan test):
1. **I2**: `FilaGuard` responde 401 a cualquier usuario que no sea un objeto (o que sea falsy), con test y
   una nota en §11.1.
2. **I1**: `checkInput` rechaza, con metadata, las FKs de `input`/`update` que no declare ningún `belongsTo`,
   y §11.3 documenta las FKs que añaden los hooks.
3. **I3**: `deriveWhitelist` con metadata rechaza que la nulabilidad del `schema` no coincida con la de la BD.

Los nits (N1–N5) y los pendientes de §4 pueden ir en cualquier lane de Fase 2 o en la preparación de la
publicación.

## 7. Correcciones

> Rama `gate/f1-fixes` (sobre `review/f1-gate-claude`). Cada arreglo lleva un test que falla sin él
> (comprobado revirtiendo el cambio de código y dejando el test).

| Hallazgo | Arreglo | Test |
|---|---|---|
| **I2** `getUser` falsy | `FilaGuard` responde 401 a cualquier valor falsy (`null`, `undefined`, `false`, `0`, `''`, `NaN`, `0n`), no solo a `null`/`undefined`. Protocol §11.1 y la doc de `GetUser` lo dicen. Un valor truthy (incluidos primitivos) se acepta tal cual: la forma del usuario sigue siendo del host | `packages/nest/src/module/fila.guard.test.ts` (nuevo): 6 de los 9 casos fallan sin el arreglo |
| **I1** FK sin `belongsTo` | Estructural: con metadata, una clave de `input`/`update` que es la FK de una relación to-one del modelo sin `belongsTo` que la declare da `ResourceDefinitionError` al arrancar, con un mensaje que pide declarar `belongsTo` o quitarla. Así toda FK aceptada en el cuerpo pasa por el scope del destino. **FKs que añade un hook**: decisión de documentarlo, no de revalidar (protocol §11.3): el hook es código de host de confianza dentro de la transacción y puede escribir legítimamente una FK que el scope `options` del destino no listaría (p. ej. `createdById`); revalidar rompería ese uso. Un hook que deriva una FK de datos del cliente la comprueba él (tiene `tx`) | `whitelist.test.ts` (input, update, con `belongsTo`, sin el campo, sin metadata) y `apps/example-api/test/fila-startup.e2e-spec.ts`: el `raw-orders` del probe ya no arranca |
| **I3** nulabilidad | Con metadata, `deriveWhitelist` rechaza que `.nullable()`/`.optional()` de una clave del `schema` no coincida con `isRequired` de la columna, en los dos sentidos, con mensaje que dice qué quitar o añadir (protocol §3). Los campos de relación y las listas quedan fuera | `whitelist.test.ts` (ambos sentidos, y sin metadata no es error); `apps/example-resources/src/resources.test.ts`: para cada uno de los 4 resources, invertir la nulabilidad de cada campo del schema hace fallar el arranque, y los 4 arrancan tal cual (ya cubierto) |
| **N1** oráculo `unique`/FK | Documentado en protocol §11.2 | (doc) |
| **N2** `/api/health` | `{ status, database: { connected }, fila }`, sin conteos | `health.controller.spec.ts`, `health.e2e-spec.ts` |
| **N5** texto de `JSON.parse` | Un 400 cuya causa es un `SyntaxError` del body parser responde `Malformed JSON body` | `exception.filter.test.ts` y `fila.e2e-spec.ts` |

**Hallazgos de la revisión de Gemini** (`docs/reviews/F1-gate-gemini.md`, en la rama `review/f1-gate-gemini`; su I3 es el I2 de esta revisión, su I4 e I6 son del frontend y los trata otra lane):

| Hallazgo | Arreglo | Test |
|---|---|---|
| **Gemini I1** 404/400/413 antes de 401 bajo `/api/admin` | Dos piezas. (1) Por defecto, `FilaModule` añade al final un controlador de fallback por el prefijo (con `path: ''`, uno por resource, para no capturar el resto de la app) con `FilaGuard`: una ruta desconocida es 401 sin usuario y 404 con el cuerpo del protocolo con usuario; cierra el oráculo de enumeración de resources. (2) `FilaAuthMiddleware` (opt-in, exportado): `app.use(app.get(FilaAuthMiddleware).handler)` antes de `init()` y después de CORS responde 401 antes del body parser (Nest lo registra en `app.init()`, antes de cualquier guard o middleware de módulo, así que el módulo no puede adelantarse por sí solo). `FilaGuard` reutiliza el usuario: `getUser` corre una vez. Un error de `getUser` en el middleware se contesta con el mismo cuerpo que en el guard. La app de ejemplo lo instala en `configureApp`. Sin instalarlo, queda un 400/413 de un cuerpo inválido sin usuario, que no revela ningún resource (el parser es global); protocol §1 y §11.1 lo documentan | `apps/example-api/test/fila-auth-order.e2e-spec.ts` (nuevo, 28 casos, con y sin middleware, `path` `admin` y `''`); `fila.module.test.ts` |
| **Gemini I2** P2002 de otro modelo / columnas ocultas | `prismaErrorToFilaError(error, metadata, scope?)`: con un `UniqueScope` `{ model, fields }` (el modelo del resource llamado y las claves de su `input`/`update`; lo fija `FilaGuard` por petición y lo lee `FilaExceptionFilter`), un P2002 de otro modelo (un hook que escribe en otra tabla) o con alguna columna fuera de esas claves va a `errors._form` con el mensaje genérico, sin nombrar columnas. Cierra WP1.2 N2. Sin scope (hosts que mapean ellos mismos) no cambia | `errors.test.ts` (5), `exception.filter.test.ts` (3), `apps/example-api/test/fila-unique.e2e-spec.ts` (hook sobre `Customer.email` desde `POST /orders`) |
| **Gemini I5** `FormField.disabled` | Decidido: documentarlo y avisar en desarrollo. JSDoc de `FieldBase.disabled`, `packages/core/README.md` y `docs/usage.md`: es solo visual; un campo de solo lectura se deja fuera de `input`/`update` o se rechaza en un hook. `defineResource` hace `console.warn` (fuera de `NODE_ENV=production`) por cada campo `disabled` que sigue en `input`/`update`, diciendo en cuál | `define-resource.test.ts` (3) |

Efecto lateral: la fixture `order-filters` de `compile.e2e-spec.ts` (nest) declaraba `customerId` en `input`
sin `relations`; ahora declara `orders.relations`.

**Pendiente (no bloquea)**:
- N3 (cabeceras de seguridad / `X-Powered-By` en la app de ejemplo) y N4 (límite efectivo de la URL, 431): sin tocar.
- Los pendientes de §4 siguen como estaban.
- Con I1 cerrado, la regla del gate "una FK solo se escribe a través de `belongsTo`" es un error de arranque,
  no una convención: la DSL de Fase 3 debería generarla desde un solo sitio.

### Verificación

Postgres nativo de DBngin (`:5432`), BD `fila_test_f1fix` (y `fila_dev_f1fix` para el `.env` temporal), borradas al
terminar; `fila_dev`/`fila_test` no se tocaron.

| Comando | Resultado |
|---|---|
| `pnpm turbo build typecheck lint test --force` | **27/27 OK**: core 480, nest 309, react 368, example-resources 29, contract-tests 3, example-api 1 |
| `E2E_API_PORT=4730 E2E_WEB_PORT=3730 E2E_NEXT_DIST_DIR=.next-e2e-f1fix pnpm e2e` | **7/7 OK**: `@fila-ts/nest` 68/68, `@fila-ts/example-api` 161/161, Playwright 34/34. Se revirtió el cambio de Next en `apps/example-web/tsconfig.json` |
