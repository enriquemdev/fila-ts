# Revisión WP2.10 · Exportación CSV y tope de página configurable

- **Alcance**: rama `wp/2.10-export` (head `e63f0fb`, 11 commits sobre `47f3bd6`): `GET`/`HEAD
  /:resource/export/csv` en streaming, ability `export` (fail closed), lotes por keyset
  (`compiler.after()`/`sortKeys()`), tope de filas (422 `export_too_large`), neutralización de
  fórmulas, auditoría `onExport`, cliente `exportCsv` (modos `navigate`/`fetch`) y `ExportCsvButton`, y el
  tope de página configurable (`maxPerPage` por módulo/resource, `HARD_MAX_PER_PAGE` 1000, ids de bulk
  siguiéndolo). Archivos: `packages/core/src/protocol/{csv,export,limits,whitelist,query-string,ids,actions}.ts`,
  `packages/core/src/resource/{whitelist,define-resource}.ts`, `packages/core/src/policy/abilities.ts`,
  `packages/nest/src/export/**`, `packages/nest/src/query/compile.ts`, `packages/nest/src/module/{registry,controller.factory,resource.service}.ts`,
  `packages/nest/src/policy/policy.ts`, `packages/react/src/data/{data-provider,list-query}.ts`,
  `packages/react/src/table/{export-button,resource-table,use-resource-table,table-query}.tsx?`,
  `apps/example-api/src/fila/{exports,policies,fila.config}.ts`, `docs/protocol.md` §20, `docs/usage.md`.
- **Revisor**: revisión independiente (otra lane, sin contexto de la implementación). Fecha: 2026-12-07.
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún bloqueante para el ejemplo ni para el esquema actual
  de Prime D2D, pero dos hallazgos serios en el corazón de la promesa del export ("exactamente las
  filas de la lista") deben corregirse antes de usarlo como pieza genérica: el keyset compara **enums**
  con el orden del schema de Prisma en vez del de Postgres (**S1**: filas perdidas en silencio) y
  trunca a milisegundos los **timestamps de microsegundos** (**S2**: filas duplicadas, perdidas o un
  bucle hasta el tope). Lo demás (orden de errores, whitelist, scope `list`, columnas, fail closed,
  RFC 4180, backpressure, desconexión, abortar tras cabeceras, auditoría, tope de página) resistió los
  ataques.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --force` | ✅ **27/27** tareas. Unit: core **618**, nest **360**, react **590**, example-resources **31**, contract-tests **4**, example-api **1**. |
| `pnpm e2e` (DBngin :5432, `fila_test_rv210`, puertos 4828/3828, `.next-e2e-rv210`) | ✅ nest integración **103 + 4 expected fail** (107, 5 archivos); API (supertest) **285 + 1 expected fail** (286, 19 archivos); Playwright **60/60** (chrome). Además el proyecto opcional `webkit-ipad` (`PLAYWRIGHT_WEBKIT=1`, WebKit 2388 de Playwright 1.65.2): **4/4** de `export.spec.ts`. |
| API manual (`fila_dev_rv210`, seed estándar + 3 clientes en la papelera + 30 clientes con nombres hostiles, puerto 4838) | 98 ataques HTTP de una petición (§4). |
| Tests nuevos | 2 archivos, 10 tests: 5 `it.fails` (S1, S2 ×3, M1) + 5 que fijan lo verificado. Cada `fails` se ejecutó también como `it` para comprobar que falla **en la aserción del hallazgo** (S1: 8 de 12 filas con un 200 limpio; S2 asc: 18 filas para 12; S2 desc: 10 de 12; S2 mismo instante: `failed` en vez de `completed`; M1: el CSV contiene `ada@example.com`). |
| Mutation checks | 13 mutantes sobre scope, columnas, fórmulas, keyset, tope a mitad de stream y bulk (§5). |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **S1** | Serious | `packages/nest/src/query/compile.ts:899-905` (`compareAfter`, enums) | El keyset compara enums por el orden de `metadata.enums` (schema de Prisma); `ORDER BY` usa el de Postgres (`pg_enum.enumsortorder`). Divergen al añadir un valor que no va al final (Prisma emite `ADD VALUE`, que lo añade al final) o al reordenar el enum (migración vacía): el export pierde filas en un fichero que parece completo. |
| **S2** | Serious | `compile.ts:172-187`, `:880-910`; `packages/nest/src/export/export.service.ts:253-270` (cursor) | El cursor es un `Date` de JS (milisegundos); en una columna `timestamp(6)` (`@db.Timestamptz`/`@db.Timestamp` sin precisión, o `db pull`) la condición "después del cursor" repite filas en `asc`, las pierde en `desc`, y con un lote entero en el mismo instante (filas de una misma transacción: mismo `now()`) vuelve a pedir el mismo lote hasta el tope y aborta (`failed`). |
| **M1** | Minor | `packages/nest/src/export/export-runtime.ts:156-171`; `docs/protocol.md` §20.3 | Una columna `relación.campo` puede sacar cualquier campo del record del resource destino sin la policy (`viewAny`) ni el scope del destino: un usuario con 403 en `GET /customers` descarga los emails de todos los clientes con el export de pedidos. La lista solo devuelve el título de la relación. |
| **M2** | Minor (doc/UX) | `packages/core/src/protocol/csv.ts:15-28`; `docs/protocol.md` §20.4; `docs/usage.md:557` | La `'` de la neutralización **no** es el prefijo de texto que se teclea en una celda: al abrir un CSV, Excel/LibreOffice la muestran. Los teléfonos E.164 (`+1801…`, en los datos de D2D) y textos como `-` salen `'+1801…`. Sin forma de excluir una columna confiable; la doc dice "que las hojas muestran como texto". |
| **M3** | Minor | `packages/react/src/data/data-provider.ts:456-469` (`navigateExport`) | Modo `navigate`: (a) si el `HEAD` falla pero el `GET` de respaldo responde 200 (error transitorio, un proxy sin `HEAD`, el recuento bajó del tope entre peticiones), el cliente descarga el fichero entero en memoria, lo descarta con `invalid_response` y el servidor audita `completed` de un fichero que nadie recibió; (b) si el `HEAD` pasa y el `GET` navegado falla (el recuento superó el tope, fallo de BD en el primer lote, sesión caducada), la pestaña navega a la página JSON del error y el panel se pierde. |
| N1 | Nit (tests) | `export.service.ts:212` | Mutante superviviente: `visible(...) === true` → `!== false` pasa todos los tests; ningún test fija que `visible` devolviendo `undefined`/truthy excluye la columna (§20.3 dice "solo `=== true`"). |
| N2 | Nit | `export.service.ts:146-151` | Ningún test cubre el tope re-comprobado a mitad de stream (mutante superviviente al quitar la comprobación; §5). |
| N3 | Nit | `export.service.ts:161-187` | Si el cliente se va justo después de la auditoría `completed` y antes del fin de la respuesta, se audita `completed` **y** `aborted` para el mismo export. |
| N4 | Nit | `csv.ts:17` | No neutraliza variantes de ancho completo (`＝`, `＋`, `－`, `＠`) ni espacios/espacios de ancho cero antes de `=`. Las hojas habituales no las evalúan al importar (no lo pude verificar en Excel), así que solo vale la pena documentarlo. |
| N5 | Nit | `export.service.ts:110-117`, `:199-250` | Sin límite de exports concurrentes por usuario/proceso; cada `HEAD` hace el `count` completo sin auditoría (el modo `navigate` cuenta dos veces por descarga). Aceptable para una ability de admin; anotarlo en usage ("throttling es del host"). |
| N6 | Nit | `export.service.ts:333-340` | El camino Fastify (`hijack`) no tiene ningún test; el ejemplo es Express. |
| N7 | Nit (doc) | `docs/protocol.md` §20.10; `limits.ts` | Con `HARD_MAX_PER_PAGE` el `OFFSET` máximo pasa de 10 M a 100 M filas (`MAX_PAGE × 1000`); §20.10 lo llama "acotado". Lo era antes también de forma nominal; quizá bajar `MAX_PAGE` cuando el tope sube. |
| N8 | Nit | `export.service.ts:201-203` vs ruta desconocida | El 404 de un resource sin export ("There is no CSV export of users") difiere del de un resource inexistente ("Cannot GET …"). No revela nada que `GET /users` (403) no revele ya. |
| N9 | Nit (tests) | `resource.service.ts:343`, `actions.service.ts:436,457` | Que los ids de bulk sigan al tope de página solo estaba probado en el schema de core (`page-cap.test.ts`); quitar `maxIds: runtime.maxPerPage` del servicio no rompía ningún test del branch. Lo cubre ahora el test de revisión `page cap 200 (module)…` (bulk delete; las actions bulk siguen sin test HTTP). |

### S1 · Enums: el orden del keyset no es el del `ORDER BY` (Serious)

- **Código**: `compareAfter` (`compile.ts:899-905`) calcula "los valores posteriores" con
  `field.values` (de `metadata.enums`, el orden de declaración en `schema.prisma`) y emite
  `{ status: { in: later } }`. El `ORDER BY "status"` de la misma consulta lo ordena Postgres por
  `pg_enum.enumsortorder`. §20.5 asume que son el mismo ("Los enums se comparan por su orden de
  declaración (el de Postgres)").
- **Por qué divergen** (comprobado con `prisma migrate diff` 7.10): añadir `pending` al principio de
  `enum S { active blocked }` genera `ALTER TYPE "S" ADD VALUE 'pending';` (sin `BEFORE`: Postgres lo
  añade al **final**), y reordenar los valores del enum genera **una migración vacía**. En ambos casos el
  generador escribe el nuevo orden del schema en la metadata y la base de datos sigue con el viejo.
  Es la evolución normal de un enum de estados (D2D tendrá estados de venta y acciones de auditoría).
- **Impacto**: con `sort=status` y más de un lote (500 filas por defecto), el predicado de cada lote
  salta los valores que Postgres pone después del cursor pero la metadata pone antes: **filas perdidas
  en silencio**, respuesta 200 y auditoría `completed` con un recuento menor que `X-Fila-Export-Rows`
  (o repetidas, según el sentido). Es exactamente el fallo que el diseño quería evitar ("un fichero que
  parece completo y no lo es").
- **Reproducción**: `packages/nest/src/export/export.review-wp2.10.e2e-spec.ts` →
  `S1: sort=status exports the list’s rows when the schema enum order differs from Postgres` (metadata
  de un `enum PersonStatus { blocked active }` reordenado; lotes de 4; la lista da 12 filas, el export 8:
  `[2,4,6,8,10,12,3,9]`). Control con la metadata real: pasa.
- **Arreglo** (de menor a mayor esfuerzo): (a) al arrancar el módulo, leer `pg_enum` una vez
  (`SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t … ORDER BY e.enumsortorder`) y usar ese
  orden en `compareAfter` (o, como mínimo, comparar y lanzar `ResourceDefinitionError` si difiere de la
  metadata en un enum ordenable de un resource con export); (b) si no se quiere SQL crudo, documentar
  el requisito y desactivar el keyset para claves enum (p. ej. `OFFSET` para esos órdenes, acotado por
  `maxRows`). Añadir el caso al test de integración con un `ALTER TYPE … ADD VALUE` real.

### S2 · Timestamps con microsegundos: el cursor pierde precisión (Serious)

- **Código**: `batch()` toma el cursor de la fila cruda (`rawValue`, `export.service.ts:348-354`), que
  para un `DateTime` es un `Date` de JS (ms). `after()` (`compile.ts:172-187`) emite
  `seenAt > cursor OR (seenAt = cursor AND id > …)`. En una columna `timestamp(6)`, la fila `…:00.123456`
  produce el cursor `…:00.123`.
- **Cuándo pasa**: `@db.Timestamptz` o `@db.Timestamp` **sin** precisión es `TIMESTAMPTZ`/`TIMESTAMP`
  (6) (comprobado con `migrate diff`), igual que cualquier columna `timestamptz` introspectada con
  `db pull`; el `DEFAULT now()` guarda microsegundos. El `DateTime` por defecto de Prisma es `(3)` y no
  se ve afectado; D2D usa `@db.Timestamptz(3)` hoy, así que **no le afecta todavía**, pero la tabla de
  auditoría de cualquier otro consumidor ordenada por `createdAt` sí.
- **Impacto**: `asc` → `seenAt > .123` vuelve a incluir la fila `.123456` (duplicados en cada frontera
  de lote); `desc` → `seenAt < .123` excluye las filas del mismo milisegundo que la siguen (perdidas).
  Peor: filas escritas en la misma transacción comparten `now()` al microsegundo; si un lote entero cae en
  ese instante, el cursor no avanza, se repite el mismo lote hasta superar `maxRows` y la respuesta se
  aborta (`failed`): el export de esos datos es imposible.
- **Reproducción**: mismo archivo, `S2: …` (la columna `seenAt` del fixture pasa a `TIMESTAMP(6)` durante
  el test y se restaura en `afterAll`): `asc` 18 filas para 12, `desc` 10 de 12, mismo instante →
  auditoría `failed`.
- **Arreglo**: en `resolveExport`, detectar claves ordenables `DateTime` cuyo `nativeType` sea
  `Timestamp`/`Timestamptz`/`Time`/`Timetz` sin argumento o con precisión > 3 y, o bien rechazarlas al
  arrancar (`ResourceDefinitionError`: "use `@db.Timestamptz(3)`"), o bien no usar keyset para ese orden.
  No se arregla con `gte`: hace falta el valor exacto, que Prisma no devuelve. (Revisar de paso `Float
  @db.Real`: el `float4` se lee como `double` y la igualdad del cursor puede fallar igual; no lo
  reproduje.)

### M1 · Columnas de relación sin la policy del destino (Minor)

- **Código**: `resolveExport` solo comprueba que `campo` sea clave del schema del record del destino
  (`export-runtime.ts:162`); en la petición no se evalúa nada del destino. §20.3 documenta que no se
  aplica el scope del destino (como en la lista), pero no que tampoco su `viewAny`, y la lista solo
  expone `relation.select` (el título).
- **Impacto**: `bob` con `viewAny: false` en customers (403 en `GET /customers`) descarga
  `customer.email` de todos los pedidos. Es configuración del desarrollador y `visible(user)` lo permite
  evitar, pero el valor por defecto es abierto y el ejemplo (`exports.ts`) enseña justo ese patrón.
- **Reproducción**: `apps/example-api/test/fila-export.review-wp2.10.e2e-spec.ts` →
  `M1: a relation column does not disclose a target the user may not view`.
- **Arreglo**: por defecto, una columna `relación.campo` que no esté en `relation.select` solo se
  incluye si el usuario tiene `viewAny` en el resource destino (evaluado una vez por petición junto a
  `visible`); o, como mínimo, documentarlo en §20.3/usage con el ejemplo de `visible`.

### M2 · La `'` de la neutralización se ve en la hoja (Minor, doc/UX)

- `'` como prefijo de texto es una convención de **entrada** de Excel; al importar un CSV, Excel y
  LibreOffice muestran la comilla (es el compromiso conocido de la recomendación de OWASP). La doc
  (§20.4, `csv.ts:22`, `usage.md:557`) promete lo contrario. Observado en el export real de customers del
  ejemplo: todos los teléfonos salen `'+1444…`.
- **Arreglo**: corregir la doc ("la comilla queda visible; es el precio de no evaluar fórmulas") y
  considerar una excepción para literales que no pueden llamar funciones ni DDE además de los números,
  p. ej. `^\+\d[\d ]*$` (un teléfono E.164), o una opción por columna `formulaGuard: 'strict' | 'numeric'`
  documentada como solo para valores validados en escritura.

### M3 · Modo `navigate`: caminos de error (Minor)

- (a) `navigateExport` repite el `HEAD` fallido como `GET` "JSON" (`data-provider.ts:464`). Si ese `GET`
  responde 200 (el `HEAD` falló por algo transitorio o por un proxy que no deja pasar `HEAD`), lee el CSV
  entero en memoria, `JSON.parse` falla → `invalid_response`, no se guarda nada, y el servidor llamó a
  `onExport` con `completed`. Detrás de un proxy sin `HEAD` el export no funciona nunca.
- (b) Tras un `HEAD` 200, el `GET` lo hace el navegador; si falla antes de la primera fila (422 porque
  entraron filas, 500 del primer lote, 401 porque la sesión caducó), la respuesta es JSON sin
  `attachment` y la pestaña **navega** a ella: el usuario sale del panel.
- **Arreglo**: (a) hacer el `GET` de respaldo con `AbortController` y abortar en cuanto llegue un 200
  (o no repetir: mostrar el estado del `HEAD` con un mensaje genérico, y ante 405/501 caer al modo
  `fetch`); (b) mandar los errores del export como `attachment` no es correcto; mejor que el `GET`
  navegado lleve un parámetro de "modo descarga" que haga que el servidor responda los errores con
  `Content-Disposition: attachment; filename="export-error.txt"`, o documentar el riesgo y preferir
  `fetch` cuando `maxRows` es pequeño.

---

## 3. Lo que se verificó como correcto

- **Filas = lista** (22 comparaciones lista paginada vs export por HTTP, §4): orden por defecto,
  `sort` por escalar, decimal, fecha y relación (`customer.name`, `-customer.name,total`), búsqueda de
  uno y varios términos, filtros `in`/`nin`/`or` anidado/`gte` de fecha/`null`/`nnull`, `trashed`
  `without`/`with`/`only` con clientes en la papelera. Todas idénticas en contenido y orden. La
  integración del branch cubre además 28 órdenes con lotes de 4 (NULLs, booleanos, BigInt, Decimal(30,10),
  `@db.Date`, relación con atributo nullable) y yo comprobé `scope` que lanza (export = lista: 403).
- **Scope**: `operation: 'list'` (mutante `'export'` lo detectan 2 tests), mismo compilador, misma
  papelera; el `count` y los lotes usan el mismo `where`.
- **Columnas**: solo claves de `whitelist.select` o `relación.campo` del record destino (comprobado al
  arrancar); `visible` decide por petición y las columnas denegadas no aparecen ni en la cabecera;
  ninguna columna → 403; `format` recibe el record serializado.
- **Orden de errores** idéntico en `GET` y `HEAD` para 401, 404 (sin export, también con 403 de
  `viewAny`), 403 (`viewAny`, `export`, `before`), 400 y 422; `HEAD` sin cuerpo ni auditoría.
  `export` fail closed con policy sin regla; `_me` solo trae `export` en resources con export.
- **Whitelist**: `page`/`perPage` (también vacíos) → 400; parámetros repetidos, desconocidos, con
  `[]`, `__proto__`/`constructor` como parámetro, como campo de sort o como clave de un filtro → 400;
  campos no filtrables/ordenables, más de 50 condiciones, `search` > 255 o con NUL → 400. Los valores
  del cursor nunca vienen del cliente (salen de la fila leída) y van como valores de Prisma, sin SQL
  crudo.
- **CSV**: RFC 4180 (comillas dobladas, coma, CR, LF y CRLF entre comillas), CRLF en todas las filas,
  BOM por defecto; `=`, `+`, `-`, `@`, `\t`, `\r` neutralizados también tras `format` y en la cabecera;
  `-2+3+cmd|…` y `=HYPERLINK(…)` neutralizados, `-1`, `-1.5e3` se quedan como números; `Content-Disposition`
  con nombre ASCII saneado + `filename*` RFC 5987 (sin comillas ni CR/LF posibles).
- **Streaming**: backpressure, desconexión (`aborted`, sin más consultas), error tras cabeceras sin
  chunk final (`failed`), auditoría `completed` que lanza aborta la descarga, 20 000 filas en memoria
  acotada (tests de integración del branch, releídos y con mutantes).
- **Tope de página**: módulo 200 → `perPage=200` 200, `201` 400; bulk delete con 200 ids 200 y 201 ids
  422 (test de revisión); `perPageOptions`/`defaultPerPage` comprobados contra el tope; el cliente acota
  URL, listas sin paginar y `getMany` (`min(MAX_IN_VALUES, cap)`); los relation managers usan la
  whitelist (y el tope) del destino. No queda ningún 100 fijo en `packages/*/src` fuera de `limits.ts`.
- **Cliente**: el botón solo con `_me.export === true` y un provider con `exportCsv`; usa
  `controller.table.filters`/`sorters` (búsqueda, query builder, papelera incluidos); no aparece en tablas
  embebidas; sin `window.open`; el `Blob` se revoca a los 60 s; `filenameFromContentDisposition` nunca
  devuelve una ruta.

## 4. Ataques (API manual, puerto 4838, `fila_dev_rv210`)

| Grupo | Peticiones | Resultado |
|---|---|---|
| Filas: lista paginada (`perPage=100`, todas las páginas) vs export, mismo query string (orders y customers; sort, search, filtros, `trashed`) | 22 | 22 idénticas (contenido y orden). |
| Abilities y orden: `viewer` (GET/HEAD 403), resource sin export (GET/HEAD 404), resource inexistente, `users` con admin/viewer, variantes de ruta (`export/csv/`, `EXPORT/csv`, `export%2Fcsv`, `export.csv`, `POST`), `_me` | 29 | Todas como §20.2; `export%2Fcsv`/`export.csv` caen en `GET /:id` (404 del registro), nunca en el export. |
| Whitelist: paginación, repetidos, desconocidos, `[]`, `__proto__`/`constructor`, filtros por campos fuera de la whitelist, operadores con objetos, 51 condiciones, `search` 300 caracteres / NUL / UTF-8 inválido | 17 | 400 en todos salvo el UTF-8 inválido (se decodifica a U+FFFD, igual que la lista: 200 vacío). |
| CSV: 30 nombres hostiles creados por la API (`=`, `+`, `-`, `@`, tab, CR, LF, CRLF, comillas, comas, espacios, surrogate suelto, NUL, `-2+3+cmd|…`, `=HYPERLINK(…)`, `1e5`, `-0`, `0x41`, anchos completos, ZWSP, NBSP) y lectura byte a byte del export | 30 | Correcto salvo N4 (anchos completos/ZWSP sin prefijo) y la observación de M2 (teléfonos `'+…`). El NUL lo rechaza la escritura (422). |
| **Total** | **98** | |

Tests de revisión con escenarios que la API del ejemplo no permite (lotes pequeños, scope, policies,
DDL): 10 (§1).

## 5. Mutation checks

Cada mutante se aplicó al código, se corrió la suite indicada y se revirtió (`git checkout`).

| Mutante | Suite | Resultado |
|---|---|---|
| El export ignora el scope | API e2e `fila-export` | ✅ detectado (9 fallos) |
| Scope con `operation: 'export'` en vez de `'list'` | API e2e | ✅ detectado (2) |
| `visible` ignorado | API e2e | ✅ detectado (2) |
| `visible(...) === true` → `!== false` | API e2e | ❌ **sobrevive** (N1) |
| `neutralizeFormula` no hace nada | core `csv.test` / API e2e | ✅ detectado (11 / 1) |
| Tabulador fuera de los disparadores | core | ✅ detectado (1) |
| Detección de número permisiva | core | ✅ detectado (11) |
| Keyset `gt`/`lt` → `gte`/`lte` | integración nest `export.e2e-spec` | ✅ detectado (32) |
| Keyset sin la cadena de igualdades | integración nest | ✅ detectado (31) |
| Keyset `asc` sin la rama `NULL` | integración nest | ✅ detectado (13) |
| Sin re-comprobar el tope a mitad de stream | API e2e + unit nest | ❌ **sobrevive** (N2) |
| Bulk delete sin `maxIds` del tope | todo el API e2e | detectado **solo** por el test de revisión (N9) |
| `_me` sin `export` | API e2e | ✅ detectado (2) |

## 7. Notas para el fix lane

1. S1 y S2 son el mismo tipo de defecto: el keyset solo es correcto si la comparación del cursor es la
   del `ORDER BY` **y** el valor del cursor es exacto. Conviene una única comprobación de arranque en
   `resolveExport` sobre las claves ordenables (enums con orden verificado contra `pg_enum`; DateTime
   con precisión ≤ 3; quizá `@db.Real`), con un error claro, y tests con DDL real.
2. Voltear los `it.fails` a `it` en `export.review-wp2.10.e2e-spec.ts` (nest) y
   `fila-export.review-wp2.10.e2e-spec.ts` (example-api). El de S2 cambia el tipo de `"Person"."seenAt"`
   y lo restaura; si el arreglo es "rechazar al arrancar", sustituir esos tres por un test de
   `ResourceDefinitionError`.
3. Añadir los tests de N1 (`visible` que devuelve `undefined`) y N2 (filas insertadas entre el `count`
   y los lotes → abortado), baratos.
4. D2D: hoy no le afecta S2 (`Timestamptz(3)`); S1 sí en cuanto ordene por un enum de estado que haya
   cambiado. M1 importa para el export de ventas si añade columnas del rep/cliente.

---

## Fixes (wp/2.10)

Un commit por hallazgo o grupo sobre `3188479`. Los `it.fails` de los dos ficheros
`*.review-wp2.10.*` pasan a `it` y pasan (S1, S2 ×3, M1); ninguno se sustituyó por un error de arranque.

| Hallazgo | Arreglo | Commit | Tests |
|---|---|---|---|
| S1 | Las claves de orden se comprueban contra el catálogo una vez por proceso y columna (`KeysetSafety`: `information_schema.columns` + `pg_enum`). Un enum cuyas etiquetas son las del schema usa el orden de Postgres (`enumsortorder`) en `compareAfter`; si no (p. ej. `@map`) → lotes `OFFSET`. | `0c4c061` | review `S1: sort=status exports the list’s rows…` (flip); `reads the database catalog: enums in Postgres order…` |
| S2 | `DateTime` con precisión > 3 (o desconocida), `Float` que no es `double precision`, o un catálogo que no se puede leer → el export usa lotes `OFFSET` (`skip`), con un aviso en el log una vez por motivo. Encima, dos guardas que convierten un lote sin progreso en un export **fallido** (respuesta abortada, auditoría `failed`), nunca en un 200 limpio ni en un bucle hasta el tope: un lote que repite un `id` del anterior (`ExportConsistencyError`) y un total distinto del `count` inicial que un segundo `count` no confirma. | `0c4c061` | review S2 ×3 (flip, incluido "rows that share one microsecond instant"); `OFFSET batches … give the list’s rows too`; `a batch that repeats a row aborts…`; `a file with fewer rows than the database … aborts at the end` |
| M1 | Una columna `relación.campo` que **no** está en el `relation.select` del resource exige `viewAny` en el destino (con su `before`); si no, la columna se **quita** (como una `visible` denegada). No es un 403: el resto del fichero es legítimo. Se evalúa una vez por petición y destino. Documentado en §20.3 y usage. | `0c4c061`, `41a3ef6` | review `M1: a relation column does not disclose…` (flip); `a relation attribute the list does not show needs viewAny on the target (M1)` |
| M2 | La doc dice ahora la verdad: la `'` se **ve** en Excel/LibreOffice/Numbers al abrir el CSV. Nueva opción por columna `formulaGuard: false` (validada al arrancar; las celdas solo se entrecomillan; la cabecera siempre se protege) con advertencia en §20.4 y usage. | `88f78c7`, `41a3ef6` | core `a cell without the guard is only quoted`; nest `formulaGuard: false writes that column as is…`, `formulaGuard must be a boolean` |
| M3 (a) | Un `HEAD` fallido **es** el error: sin segundo `GET`. El 422 se redacta como el del servidor con `X-Fila-Export-Rows`/`-Limit` (`exportTooLargeMessage`, compartido en core); 400/401/403/404/5xx con mensajes por estado; 405/501 (sin `HEAD`) pasan directamente a la descarga. | `e15754b` | react `navigate: a failed HEAD is the error, without a second request`, `a server without HEAD (405) goes straight to the download`, 422 con `['HEAD', 'GET']` |
| M3 (b) | Un `GET` navegado (`Sec-Fetch-Mode: navigate`) que falla antes de la primera fila responde **200** `text/plain` con `attachment; filename="<base>-export-error.txt"`, el mensaje y `X-Fila-Export-Error: <estado> <code>`. 200 y no el estado del error porque Chrome no descarga un `attachment` no-2xx: sustituye la pestaña por "No se puede acceder a este sitio" (comprobado con Playwright; WebKit descarga ambos). Se descartó el `<iframe>` oculto (no se puede leer el error de un iframe de otro origen) y forzar `fetch` (pierde el streaming a disco). Las peticiones de script siguen con el JSON de §9. | `0c4c061`, `e15754b` | api `a navigated export that fails downloads the error as text…`; e2e `a navigated export that fails downloads the error as a text file; the panel stays` (Chrome y WebKit iPad) |
| N1 | Test: `visible` que devuelve `undefined` o un valor truthy no booleano quita la columna. | `0c4c061` | api `visible returning undefined or a truthy non-boolean…` |
| N2 | Tests: el tope superado a mitad de stream aborta (`failed`); filas insertadas entre el `count` y los lotes siguen saliendo todas, una vez. | `0c4c061` | `more rows than the cap appearing mid-export…`, `rows added between the count and the batches…` |
| N3 | Un único resultado por export: tras auditar `completed`, un cliente que se va no añade `aborted` (`pipeline` espera al generador, así que la ventana durante la auditoría también queda cubierta). | `0c4c061`, `b34dda5` | `a client that leaves during the completed audit gets one outcome, not two` (falla sin el arreglo) |
| N4 | `＝ ＋ － ＠` (ancho completo) son disparadores. Los espacios previos no se neutralizan (documentado). | `88f78c7` | core `neutralizes the formula` (4 casos nuevos) |
| N5 | Documentado: sin límite de concurrencia (el throttling es del host), y el `count` de cada `HEAD` (dos `count` por descarga en `navigate`). | `41a3ef6` | — |
| N7 | §20.10 ya no llama "acotado" al `OFFSET`: `MAX_PAGE × perPage` (100 M filas con 1 000), acotado solo nominalmente. | `41a3ef6` | — |
| N8 | El 404 de un resource sin export es el de una ruta inexistente (`Cannot GET …`). | `0c4c061` | api `a resource without export answers like a route that does not exist` |
| N9 | Test HTTP del tope de ids de una action bulk (100 → 200, 101 → 422). | `0c4c061` | api `bulk actions accept at most a page of ids…` |

### Abiertos

- **N6 (Fastify sin test)**: el camino `hijack` sigue sin test; el ejemplo y los tests son Express y
  añadir `@nestjs/platform-fastify` solo para esto es una dependencia más. Queda para el lane que
  añada un ejemplo Fastify.
- **Sin snapshot**: los lotes no van en una transacción (no se retiene una conexión mientras un
  cliente lento descarga). Las guardas detectan repeticiones entre lotes consecutivos y totales que no
  cuadran, pero no todo (una fila que se mueve y otra que entra se compensan). Documentado en §20.5.
- **Sin límite de concurrencia** (N5): documentado como responsabilidad del host; un semáforo por
  módulo sería barato, pero el límite correcto (por usuario, por tenant, global) depende del host.
- **401 del `GET` navegado antes de `FilaModule`**: un guard global o un proxy del host que rechaza
  la navegación sigue respondiendo su propio JSON/HTML; solo los errores de `FilaModule` se
  convierten en el fichero de error.
- **Rendimiento de `OFFSET`**: una ordenación por una clave no verificable (microsegundos, `real`,
  enum con `@map`) usa `OFFSET`, cuadrático en el número de lotes; acotado por `maxRows` y avisado en
  el log. La recomendación es `@db.Timestamptz(3)` para timestamps ordenables.
