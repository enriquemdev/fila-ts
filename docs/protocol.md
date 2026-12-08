# fila-ts — Protocolo admin (v0)

> Especificación **normativa** del protocolo HTTP entre el data provider (`@fila-ts/react`) y los endpoints
> generados (`@fila-ts/nest`). La implementan `@fila-ts/core` (tipos, parser, límites, errores, ids), WP1.1
> (compilador a Prisma), WP1.2 (`FilaModule`) y WP1.3 (data provider). Si el código y este documento no
> coinciden, es un bug de uno de los dos: se corrige el que esté mal y se añade un test.
>
> "DEBE", "NO DEBE" y "PUEDE" tienen el sentido de RFC 2119. Fecha: 2026-12-04 (WP1.0); §12–§18 (Fase 2):
> 2026-12-06 (WP2.0); §20 (export CSV, tope de página): 2026-12-07 (WP2.10). Las secciones de Fase 2
> son contrato: cada una dice qué lane la implementa.

## 1. Alcance y convenciones

- Todas las rutas cuelgan de un prefijo: `/{globalPrefix}/{path}`, por ejemplo `/api/admin`. `path` es
  `FilaModuleExtras.path` (por defecto `admin`).
- Cuerpos JSON en UTF-8. Peticiones con cuerpo DEBEN llevar `content-type: application/json`; si no,
  415 `unsupported_media_type`. Un cuerpo demasiado grande → 413 `payload_too_large`.
- Toda petición pasa primero por `getUser` (§11.1): sin usuario → 401 antes de leer el query, de tocar la base
  de datos y de resolver la ruta: una ruta desconocida bajo el prefijo también es 401 sin usuario (nunca un 404
  que delate qué resources existen). **Orden del body parser**: Nest registra el parser JSON en `app.init()`,
  antes que cualquier guard; sin más, un cuerpo mal formado o enorme sin usuario sigue siendo 400/413 y no 401.
  `FilaAuthMiddleware` (§11.1) lo cierra: se instala con `app.use` antes de `init()`.
- El servidor **nunca** confía en el cliente: todo lo que el cliente valida (forms, filtros, límites) se
  vuelve a validar en el servidor con las mismas funciones de `@fila-ts/core`.
- Nombres de campo: los de Prisma (`[A-Za-z][A-Za-z0-9_]*`). Un *path* es un campo del record (`name`) o
  un campo de una relación `belongsTo` declarada (`customer.name`). Nunca más de un salto.

## 2. Endpoints

| Método | Ruta | Cuerpo | Respuesta |
|---|---|---|---|
| `GET` | `/:resource` | — | 200 `{ data: Record[], total }` (§4) |
| `GET` | `/:resource/:id` | — | 200 `Record` |
| `POST` | `/:resource` | input | 201 `Record` |
| `PATCH` | `/:resource/:id` | update (parcial) | 200 `Record` |
| `DELETE` | `/:resource/:id` | — | 200 `Record` (el borrado; Refine espera `{ data }` en `deleteOne`) |
| `POST` | `/:resource/bulk/delete` | `{ ids }` | 200 `{ count }` (§10.3) |
| `GET` | `/:resource/options/:relation` | — (`?search=` o `?ids=1&ids=2`) | 200 `{ data: { value, label }[] }` (§10.4) |

Las claves de `input`/`update` declaradas en `virtual` se validan pero nunca se escriben ni se devuelven
(§19.1).

Fase 2 (contratos de WP2.0; los implementan las lanes 2.1–2.6, hasta entonces responden 404):

| Método | Ruta | Cuerpo | Respuesta |
|---|---|---|---|
| `GET` | `/_me` | — | 200 `{ user, resources: { [name]: ResourceAbilities } }` (§12.3; implementado en WP2.1) |
| `POST` | `/:resource/actions/:action` | `{ data? }` · `{ id, data? }` · `{ ids, data? }` | 200 `ActionResponse` (§13) |
| `GET` | `/:resource/:id/relations/:relation` | — (query de §4 del resource destino) | 200 `{ data: Record[], total }` (§16) |
| `GET` | `/_search` | — (`?q=`) | 200 `{ data: GlobalSearchGroup[] }` (§17) |
| `GET`, `HEAD` | `/:resource/export/csv` | — (query de §4 sin `page`/`perPage`) | 200 `text/csv` en streaming (§20; WP2.10) |

`GET /:resource` acepta además `trashed=without|with|only` en resources con soft deletes (§18.2). Los
nombres `_me` y `_search` no chocan con ningún resource (un nombre de resource empieza por una letra).
PLAN §4 preveía `POST /:resource/bulk/:action` y `POST /:resource/:id/actions/:action`; WP2.0 los une en
una sola ruta cuyo cuerpo dice a qué registros se aplica (§13.2).

**Record** (lo que devuelven list, get, create, update y delete):
- exactamente las claves del `schema` del resource (`whitelist.select`); nada más sale de la base de datos;
- más, por cada relación `belongsTo`, la clave de la relación con un objeto que contiene
  `whitelist.relations.get(name).select` (siempre `id` + `titleAttribute` + los atributos que muestran las
  columnas), o `null` si no hay registro relacionado: `{ …, customerId: 3, customer: { id: 3, name: 'Ada' } }`;
- serialización: `DateTime` → ISO 8601 UTC (`toISOString()`); `DateTime @db.Date` → `YYYY-MM-DD` (lo que
  valida un `z.iso.date()` del schema; decisión de la revisión WP1.1); `Decimal` → string (`"49.9"`, sin
  escala); `BigInt` → string.

**Escrituras**:
- `POST` valida con `resource.input`; `PATCH` con `resource.update` (por defecto `deriveUpdateSchema(input)`:
  todas las claves opcionales y **sin defaults**, así que una clave ausente significa "sin cambios", nunca
  "volver al default"). `null` en `PATCH` pone el campo a `null` si el schema lo permite.
- Claves desconocidas: `z.object` las descarta y `z.strictObject` las rechaza (422). Nunca pasan a Prisma.
- El `id` no se escribe nunca en un `PATCH`: `deriveUpdateSchema` lo omite y `defineResource` rechaza un
  `update` explícito que lo incluya. En `POST` solo puede ir en `input` si la PK es una clave natural sin
  default en la BD (`deriveWhitelist` rechaza escribir una PK generada).
- Un `update` (derivado o explícito) DEBE devolver `{}` para un cuerpo `{}`: `defineResource` lo comprueba
  (`updateSchemaResets`) y rechaza defaults anidados (`.default(x).nullable()`, `.transform()`, `.pipe()`…)
  que se reaplicarían en cada PATCH.
- Un `\u0000` en cualquier string del cuerpo (valor o clave) → 422 con su path, diga lo que diga el schema
  (`findNulPath`; Postgres rechaza NUL en `text`).
- Un cuerpo inválido → 422 `validation` con `errors` por path (§9). Una clave foránea fuera del `scope` del
  resource destino → 422 en ese campo (§11.2). Un `@unique` violado (P2002) → 422 `unique` en su campo.

## 3. Whitelist

`deriveWhitelist(resource, metadata)` produce, al arrancar, lo único que el protocolo permite para un
resource (`ResourceWhitelist`). El servidor la deriva siempre **con** la metadata del generador de Prisma;
cualquier inconsistencia entre el resource y la base de datos es un error de arranque
(`ResourceDefinitionError`), no un 500 en runtime.

- `id` es siempre filtrable (`eq ne in nin`), para que el cliente pueda pedir varios registros por id.
- Un campo es **filtrable** si algún filtro de `table.filters` lo usa, o si está en `table.queryBuilder`
  (WP2.0: el constructor de filtros estilo tablecn de WP2.8); entonces admite *todos* los operadores de su
  tipo (§5.5), más `null`/`nnull` si es nullable. El tipo de filtro (select, ternary…) es UI: no restringe
  operadores.
- Un campo es **ordenable** si una columna lo marca `sortable` o aparece en `table.defaultSort`.
- Un campo es **buscable** si está en `table.search`; solo strings (también `relation.campo`).
- Los paths `relation.campo` solo existen a través de relaciones `belongsTo` declaradas.
- **Tipo** de cada campo (`string number boolean date datetime enum id`): lo deduce el schema zod y lo
  confirma la metadata. La base de datos decide la nulabilidad, el tipo numérico (`Int` → `int`, `BigInt`,
  `Float`, `Decimal`) y los valores de los enums. `@db.Date` → `date`; el resto de `DateTime` → `datetime`.
  La clave primaria y las claves foráneas de `belongsTo` son `id` y usan el codec del resource (§8).
- **Nulabilidad**: el cliente deriva su whitelist solo del schema zod; el servidor, de la base de datos.
  Para que las dos sean iguales, la nulabilidad del `schema` (`.nullable()`/`.optional()`) DEBE coincidir con la
  de la columna (`String?`): una discrepancia en cualquier sentido es un `ResourceDefinitionError` al arrancar
  (Gate F1 I3).
- Un path a través de una relación opcional (FK nullable) es nullable: sin registro relacionado, el atributo
  vale `NULL` a todos los efectos (§5.4).
- Fase 2 (WP2.0): los `fields` de `globalSearch` entran en el `Map` **sin** ningún flag (el servidor los
  compila en `_search`, pero el query de la lista no puede usarlos); los paths `relación.campo` del infolist
  y de `globalSearch.details` se añaden al `select` de su relación; `softDeletes`, `globalSearch` y
  `relationManagers` solo aparecen si el resource los declara (§16–§18).
- Todo lo que no esté en la whitelist (campo, path, operador, relación, clave de orden) → 400.
  Las búsquedas en la whitelist DEBEN hacerse con su `Map` (nunca `obj[clave]`), así que `__proto__`,
  `constructor` o `toString` son simplemente campos desconocidos.

## 4. Query string de `GET /:resource`

```
?page=2&perPage=25&sort=-createdAt,name&search=ada%20lovelace&filters=<JSON de Filter[]>
```

`serializeListQuery` lo construye en el cliente; `parseListQuery(params, whitelist)` lo valida en el
servidor y devuelve un `Result`: nunca lanza.

| Parámetro | Regla | Por defecto |
|---|---|---|
| `page` | Entero canónico (`/^[1-9]\d*$/`) entre 1 y `MAX_PAGE` | 1 |
| `perPage` | Entero canónico entre 1 y el tope del resource (`whitelist.perPage.max`, por defecto `MAX_PER_PAGE`, §20.10). Cualquier valor del rango vale (las `perPageOptions` son solo UI) | `table.defaultPerPage` |
| `sort` | Lista separada por comas de `campo` (asc) o `-campo` (desc); como mucho `MAX_SORTERS`; solo campos ordenables; sin repetidos | `table.defaultSort` |
| `search` | §6 | — |
| `filters` | JSON de un array de `Filter` (§5), como mucho `MAX_FILTERS_PARAM_LENGTH` caracteres | — |

- Parámetros desconocidos → 400. Un parámetro repetido (`?sort=a&sort=b`) → 400. Un valor vacío
  (`?search=`) equivale a no enviarlo.
- El servidor añade siempre `id asc` como desempate al final del orden (si `id` no está ya), así que la
  paginación es estable. Los `NULL` se ordenan como en Postgres (al final en `asc`, al principio en `desc`).
- `serializeListQuery` emite los parámetros siempre en el orden `page, perPage, sort, search, filters`,
  omite los ausentes y normaliza los filtros (§5.2).
- Una página más allá del final devuelve `{ data: [], total }` con el total real (no 404).
- Errores: 400 `invalid_query` con `errors` por parámetro (`sort`) o por path dentro de `filters`
  (`filters.0.value`, `filters.1.value.0.field`). Como mucho 20 mensajes; `message` es
  `Invalid query: <el primero>` (+ `(and N more problems)`).

**Forma de `Filter`** (subconjunto de los `CrudFilters` de Refine, misma forma JSON):

```ts
type Filter =
  | { field: string; operator: FilterOperator; value?: unknown }    // condición
  | { operator: 'and' | 'or'; value: Filter[]; key?: string };      // grupo (`key` es solo UI)
```

- Las entradas de primer nivel se combinan con AND.
- Una condición solo admite las claves `field`, `operator`, `value`; un grupo, `operator`, `value`, `key`.
  Cualquier otra clave → 400.
- Profundidad máxima `MAX_FILTER_DEPTH` (el primer nivel es 1; cada grupo suma 1) y como mucho
  `MAX_FILTERS` nodos (condiciones + grupos) en todo el árbol.

## 5. Filtros

### 5.1 Valores por tipo

Un valor de filtro DEBE ser válido para el tipo del campo. Se aceptan además las formas string canónicas,
porque Refine guarda los filtros en la URL y los devuelve como strings.

| Tipo | Valores aceptados | Normalizado a |
|---|---|---|
| `string` | String JSON de como mucho `MAX_STRING_LENGTH` caracteres y sin `\u0000` (`protocolString()`) | igual |
| `number` | Número JSON finito o su string decimal canónico (`"42"`, `"-1.5"`; sin exponente, `+`, espacios ni ceros a la izquierda). `int` (Prisma `Int`) = entero en rango int32; `bigint` = entero seguro; `float` = finito (`protocolNumber(kind)`). `decimal` (Prisma `Decimal`): hasta 20 dígitos enteros y 20 decimales (`protocolDecimal()`) | `number`; **`decimal` → string canónico** (`"49.90"` → `"49.9"`, `"-0"` → `"0"`), nunca `number`, para no perder precisión; el compiler lo pasa tal cual a Prisma |
| `boolean` | `true`/`false` o `"true"`/`"false"` | `boolean` |
| `date` | `YYYY-MM-DD`, fecha de calendario válida entre `MIN_DATE` y `MAX_DATE` (`protocolDate()`) | igual |
| `datetime` | Un día `YYYY-MM-DD` (§5.3), o ISO 8601 con segundos y **offset obligatorio** (`Z`, `±HH:MM`) cuyo instante UTC está en rango (`protocolDateTime()`) | día: igual; instante: `toISOString()` |
| `enum` | Uno de los valores del enum, exacto (sensible a mayúsculas) | igual |
| `id` | Lo que acepte `codec.filterSchema` (§8) | tipo del codec |

Fuera de los filtros, los cuerpos se validan con el schema del resource, más la regla de NUL de §2.

### 5.2 Valores vacíos y normalización

- `undefined`, `null` y `''` son "sin valor": la condición se **ignora** (no es un error). Así se comporta
  Refine al limpiar un filtro.
- `between` con los dos extremos vacíos se ignora; con uno vacío, ese lado queda abierto.
- `in`/`nin` con valor vacío se ignoran, pero `[]` **no** es vacío: `in: []` no devuelve nada y `nin: []`
  lo devuelve todo. Un elemento vacío *dentro* de la lista → 400.
- `null`/`nnull` ignoran `value`.
- Un grupo `and`/`or` que se queda sin condiciones se ignora.
- `normalizeFilters` aplica estas reglas en el cliente (URLs cortas) y `parseListQuery` en el servidor, con
  el mismo resultado.

### 5.3 Fechas

- `date` (`@db.Date`) solo acepta días. `datetime` acepta días e instantes.
- Un **día** significa el día UTC completo `[inicio, fin)`, con `fin = inicio + 24 h`:

  | Operador | Día `d` | Instante `t` |
  |---|---|---|
  | `eq` | `≥ inicio(d)` y `< fin(d)` | `= t` |
  | `ne` | fuera de `[inicio(d), fin(d))` (o `NULL`, §5.4) | `≠ t` (o `NULL`) |
  | `gt` | `≥ fin(d)` | `> t` |
  | `gte` | `≥ inicio(d)` | `≥ t` |
  | `lt` | `< inicio(d)` | `< t` |
  | `lte` | `< fin(d)` | `≤ t` |
  | `between [a, b]` | `≥ inicio(a)` y `< fin(b)` | `≥ a` y `≤ b` |

  `parseTemporal(value)` da `{ kind: 'day', start, end }` o `{ kind: 'instant', at }`.
- Un date-time sin offset (`2026-11-01T10:00:00`) → 400: su significado dependería de la zona del servidor.
- Rango: `MIN_DATE`–`MAX_DATE` (`0001-01-01`–`9999-12-31`). Postgres no tiene año 0 y fuera de rango fallaría
  en la base de datos (500) en vez de ser un 400.

### 5.4 Semántica por operador

| Operador | Significado | `NULL` |
|---|---|---|
| `eq` | Igual. Strings sin distinguir mayúsculas y **literal** (§5.6) | no coincide |
| `ne` | Distinto | **coincide** (en campos nullable) |
| `lt` `lte` `gt` `gte` | Comparación (números, fechas) | no coincide |
| `between` | `[from, to]` inclusivo (fechas: §5.3); `null` en un lado = abierto | no coincide |
| `in` | Igual a alguno. Strings sin distinguir mayúsculas. `[]` → nada | no coincide |
| `nin` | Distinto de todos. `[]` → todo | **coincide** |
| `contains` | Contiene, literal y sin distinguir mayúsculas | no coincide |
| `ncontains` | No contiene | **coincide** |
| `startswith` / `endswith` | Empieza / termina por, literal y sin distinguir mayúsculas | no coincide |
| `null` / `nnull` | Es / no es `NULL` (solo campos nullable) | — |

- Regla general: los operadores **negativos** (`ne`, `nin`, `ncontains`) incluyen las filas con `NULL`;
  los positivos no. Es lo que espera quien filtra "estado ≠ cancelado": que salgan también los que no
  tienen estado. (SQL a secas, y Prisma, las excluirían.)
- Un path a través de una relación (`customer.name`) vale `NULL` cuando no hay registro relacionado.
- Los strings se comparan siempre sin distinguir mayúsculas (`mode: 'insensitive'`). Enums e ids se
  comparan exactos.
- Booleanos: `eq true|false`, `ne` y, si son nullable, `null`/`nnull` (el filtro *ternary*).

### 5.5 Operadores por tipo

`OPERATORS_BY_TYPE` (más `null`/`nnull` si el campo es nullable, `operatorsFor(type, nullable)`):

| Tipo | Operadores |
|---|---|
| `string` | `eq ne in nin contains ncontains startswith endswith` |
| `number` | `eq ne lt lte gt gte between in nin` |
| `boolean` | `eq ne` |
| `date`, `datetime` | `eq ne lt lte gt gte between` |
| `enum` | `eq ne in nin` |
| `id` | `eq ne in nin` |

Un operador fuera de esta tabla → 400 con la lista de los admitidos. No hay comparación de orden entre
strings (`lt` sobre `name`): dependería de la collation.

### 5.6 Literalidad (escape de `LIKE`)

`contains`, `ncontains`, `startswith`, `endswith`, la búsqueda (§6) y también `eq`/`ne` sobre strings
(Prisma compila un `equals` insensible a mayúsculas como `ILIKE`) DEBEN escapar `%`, `_` y `\` con
`escapeLike()`: `100%` busca el texto "100%", no "100 y cualquier cosa". `in`/`nin` **no** se escapan
(Prisma los compila como `LOWER(col) IN (LOWER($1), …)`, sin patrones). Lo verifica la tabla de ataques de
WP1.1 contra Postgres.

## 6. Búsqueda

- `search` es un string de como mucho `MAX_STRING_LENGTH` caracteres, sin `\u0000`; se recorta. Si el
  resource no tiene campos buscables → 400.
- Con `table.splitSearchTerms` (por defecto `true`, como Filament) se parte en palabras por espacios, sin
  repetir (sin distinguir mayúsculas); como mucho `MAX_SEARCH_TERMS` → si no, 400. Sin partir, es un solo
  término.
- Semántica: **cada** término DEBE coincidir con **algún** campo buscable (`AND` de `OR`s), con `contains`
  literal y sin distinguir mayúsculas (§5.6). `ada lovelace` encuentra "Lovelace, Ada".
- Se combina con los filtros por AND.
- En el cliente, la caja de búsqueda viaja en el estado de filtros de Refine como el pseudo-campo
  **`$search`** (`SEARCH_FILTER_FIELD`), para sincronizarse con la URL y resetear la página como cualquier
  filtro. El data provider lo saca con `extractSearchFilter` y lo envía como `search=`. Empieza por `$`, así
  que no puede chocar con un campo de Prisma. Dentro de `filters`, `$search` → 400. (Sustituye al `q` de
  WP0.2.)

## 7. Límites

Constantes exportadas por `@fila-ts/core`. El servidor rechaza lo que las supere (400 en el query, 422 en
el cuerpo); el cliente las usa para acotar la UI y validar antes de enviar.

| Constante | Valor | Qué limita |
|---|---|---|
| `DEFAULT_PER_PAGE` | 10 | `perPage` por defecto si el resource no fija otro |
| `DEFAULT_PER_PAGE_OPTIONS` | `[10, 25, 50, 100]` | Opciones del selector si el resource no fija otras |
| `MAX_PER_PAGE` | 100 | `perPage` por defecto; configurable por módulo/panel y resource hasta `HARD_MAX_PER_PAGE` (§20.10) |
| `HARD_MAX_PER_PAGE` | 1 000 | Tope absoluto de `maxPerPage` (§20.10) |
| `MAX_PAGE` | 100 000 | `page` (acota el `OFFSET`) |
| `MAX_SORTERS` | 3 | Claves de `sort` |
| `MAX_FILTERS` | 50 | Nodos de `filters` |
| `MAX_FILTER_DEPTH` | 3 | Anidamiento de `filters` |
| `MAX_IN_VALUES` | 100 | Valores de `in`/`nin`, e `ids` de `options/:relation` |
| `MAX_BULK_IDS` | `MAX_PER_PAGE` | `ids` de un bulk (por defecto; el tope efectivo es el tope de página del resource, §20.10) |
| `MAX_STRING_LENGTH` | 255 | Valores string de filtros y `search` |
| `MAX_SEARCH_TERMS` | 8 | Palabras de `search` |
| `MAX_FILTERS_PARAM_LENGTH` | 10 000 | Caracteres del parámetro `filters` (antes de parsearlo) |
| `MAX_OPTIONS` | 50 | Opciones por petición de `options/:relation?search=` (con `ids` el límite es `MAX_IN_VALUES`) |
| `MAX_ID_LENGTH` | 255 | Ids `string` |
| `INT32_MIN`/`INT32_MAX` | ±2³¹ | Ids `int` y números `int` |
| `MIN_DATE`/`MAX_DATE` | `0001-01-01`/`9999-12-31` | Fechas y date-times |
| `MAX_ACTION_IDS` | `MAX_BULK_IDS` | `ids` de una action bulk (§13.2) |
| `DEFAULT_GLOBAL_SEARCH_LIMIT` | 5 | Resultados por resource en `GET /_search` si el resource no fija otro (§17) |
| `MAX_GLOBAL_SEARCH_LIMIT` | 20 | `globalSearch.limit` |
| `MAX_GRID_COLUMNS` | 12 | `columns` de un layout (§14.1) |
| `DEFAULT_EXPORT_MAX_ROWS` | 10 000 | Filas de un export si ni el módulo ni el resource fijan otro (§20.6) |
| `MAX_EXPORT_ROWS` | 1 000 000 | Tope de `export.maxRows` (§20.6) |
| `DEFAULT_EXPORT_BATCH_SIZE` | 500 | Filas por lote de un export (§20.5) |

## 8. Ids

Cada resource tiene un codec (`IdCodec`) para su clave primaria, que en v0 es siempre el campo `id`:

| Codec | Ruta (`parse`) | Cuerpo (`schema`) | Filtros (`filterSchema`) |
|---|---|---|---|
| `intId()` (defecto) | `/^[1-9]\d{0,9}$/` y ≤ `INT32_MAX` | `number` entero 1…`INT32_MAX` | lo mismo, o su string canónico |
| `uuidId()` | UUID 8-4-4-4-12, sin llaves; se normaliza a minúsculas | string UUID → minúsculas | igual |
| `stringId({ maxLength, pattern })` | sin caracteres de control ni espacios en los extremos; ≤ `MAX_ID_LENGTH` | igual | igual |

- Cada id tiene **una sola** forma aceptada: `/customers/0x2`, `/customers/007`, `/customers/%201%20` o
  `{ "ids": [true] }` nunca llegan a la base de datos. **Nunca** `z.coerce`.
- Un id de ruta mal formado → 404 `not_found` (no puede nombrar ningún registro).
- El codec se usa en `GET/PATCH/DELETE /:id`, en `bulk` (`bulkRequestSchema(codec)`), en las claves
  foráneas de `belongsTo` (el input del resource usa `target.id.schema`) y en `options?ids=`.
- `format(id)` da el segmento de ruta (sin codificar).
- Mensaje de un id inválido: **una sola regla** en los tres codecs (WP1.7, review I3). `Required`
  (`ID_REQUIRED_MESSAGE`, exportado por `@fila-ts/core`) solo cuando falta (`undefined`/`null`) un id **de un
  cuerpo de escritura** (`schema`, p. ej. un `belongsTo` vacío). En los filtros (`filterSchema`) y en los
  elementos de una lista (`itemSchema`, es decir, `ids` de `bulk`: `{ ids: [null] }` → `ids.0`) un valor
  inválido, `null` incluido, da siempre el mensaje de formato del codec; igual que cualquier otro valor
  inválido de un cuerpo.
- Los UUID se comparan exactos tras normalizarlos a minúsculas: deben guardarse en minúsculas (lo hacen
  `@db.Uuid` y `@default(uuid())`).

## 9. Errores

Toda respuesta 4xx/5xx bajo el prefijo admin DEBE tener este cuerpo (también las `HttpException` de Nest,
los guards y los 404 de rutas, N3):

```ts
interface FilaErrorBody {
  statusCode: number;
  message: string;                    // legible y seguro: sin SQL, stack ni mensajes de Prisma
  errors?: Record<string, string[]>;  // 400 invalid_query y 422: por path, por parámetro o `_form`
  code?: FilaErrorCode;
}
```

Es un superconjunto de `HttpError` de Refine: el data provider lo reenvía tal cual.

### 9.1 Códigos

| `code` | Status | Cuándo |
|---|---|---|
| `bad_request` | 400 | Petición mal formada que no es del query |
| `invalid_query` | 400 | Query string fuera del protocolo o de la whitelist (`errors` por parámetro/path) |
| `validation` | 422 | Cuerpo inválido (`errors` por path, `_form` para lo que no es de un campo) |
| `unique` | 422 | P2002: `errors` en los campos del constraint (mapa constraint → campos de la metadata), **solo si** el constraint es del modelo del resource y todos sus campos están en su `input`/`update`; si es de otro modelo (un hook que escribe en otra tabla) o toca columnas no expuestas, `errors._form` genérico sin nombrar ninguna columna (Gate F1, Gemini I2; WP1.2 N2) |
| `unauthorized` | 401 | `getUser` no devolvió usuario |
| `forbidden` | 403 | Policy o scope (§11.2) lo impide |
| `not_found` | 404 | No existe, está fuera del scope, o el id de ruta está mal formado |
| `conflict` | 409 | P2003 (está en uso) o un hook lo veta; mensaje genérico |
| `payload_too_large` | 413 | Cuerpo demasiado grande |
| `export_too_large` | 422 | Un export tiene más filas que su `maxRows` (§20.6) |
| `unsupported_media_type` | 415 | Cuerpo que no es JSON |
| `internal` | 500 (o el 5xx de una `HttpException`) | Todo lo demás; mensaje genérico, el detalle solo en el log. Una `HttpException` 5xx de `getUser` o de un hook conserva su status (502, 503…) con el mensaje genérico |

`FORM_ERROR_KEY = '_form'` está reservado: ningún campo puede llamarse así (`defineResource` lo rechaza).
Helpers: `filaError`, `validationError`, `invalidQueryError`, `notFoundError`, `issuesToFieldErrors`
(issues de zod → `errors`, path unido con `.`, la raíz en `_form`), `addFieldError`, `isFilaErrorBody`.

### 9.2 Cómo los muestra el cliente

- Un form DEBE mostrar todos los mensajes. `splitFormErrors(errors, camposDelForm)` separa los que van bajo
  un campo renderizado (o un path dentro de él: `items.0.quantity` → `items`) de los de nivel de form:
  `_form`, claves desconocidas y campos que el form no muestra, prefijados con la clave. Refine solo mapea
  las claves que se enviaron como variables, así que sin esto se perderían (I7).
- Una tabla DEBE mostrar un estado de error (no "sin resultados") cuando la lista falla (I6).
- El data provider NO DEBE reintentar respuestas 4xx.

## 10. Paginación, getMany, bulk y options

### 10.1 Paginación

- Solo hay paginación en servidor: no existe un modo "todos los registros". Cada lista devuelve `total`.
- En Refine, `pagination.mode: 'server'` se traduce a `page`/`perPage`. Para `'off'` y `'client'`
  el data provider DEBE pedir `page=1&perPage=MAX_PER_PAGE` y **fallar** (error visible, no truncar en
  silencio) si `total > data.length` (N7).
- Las opciones del selector de tamaño salen de `whitelist.perPage.options` (todas ≤ el tope efectivo,
  `whitelist.perPage.max`, por defecto `MAX_PER_PAGE`; §20.10). Para descargar todas las filas de un
  query está el export CSV (§20).

### 10.2 getMany

`getMany(ids)` es una lista con `filters=[{"field":"id","operator":"in","value":[…]}]` y
`perPage=MAX_PER_PAGE`; como mucho `MAX_IN_VALUES` ids por petición (el provider trocea si hay más). El
orden de la respuesta no está garantizado; el cliente reordena por id.

### 10.3 Bulk delete

- `POST /:resource/bulk/delete` con `{ ids }`: `bulkRequestSchema(codec, { maxIds })` exige un objeto estricto con
  1…`maxIds` (por defecto `MAX_BULK_IDS`) ids válidos para el codec (sin coerción) y quita repetidos.
- Borra los registros de esos ids que estén dentro del `scope`, ejecutando `beforeDelete`/`afterDelete`
  por registro, todo en una transacción. Responde `{ count }` con los que se borraron de verdad (los ids
  inexistentes o fuera del scope no cuentan ni son error).
- La selección es por página y se resetea al cambiar el query (I5): `MAX_BULK_IDS = MAX_PER_PAGE`; con un
  tope de página configurado, el límite de ids es ese tope (§20.10).

### 10.4 Options de una relación

`GET /:resource/options/:relation` alimenta el campo `belongsTo` y el filtro `select` con `relation`.

- `:relation` DEBE ser una relación `belongsTo` del resource; si no → 404.
- `?search=texto`: hasta `MAX_OPTIONS` registros del resource destino cuyo `searchFields` coincida (misma
  semántica que §6), ordenados por `titleAttribute` asc y luego `id`. Sin `search`, los primeros
  `MAX_OPTIONS` en ese orden. `searchFields` nunca está vacío: `belongsTo(…, { searchable: [] })` es un
  `ResourceDefinitionError` al arrancar (sin `searchable` se busca por `titleAttribute`), así que `?search=`
  nunca llega a compilarse sin campos (WP1.2 I5).
  `?search=` aplica el `splitSearchTerms` del resource **destino** (no el del padre), igual que el `search`
  de la lista de ese resource (§6): con más de `MAX_SEARCH_TERMS` términos el servidor responde 400
  `invalid_query` (`errors.search`), nunca recorta en silencio. El servidor se queda estricto; el cliente
  acota la entrada antes de enviarla (se alinea en WP1.6, leyendo `splitSearchTerms` del destino).
- `?ids=1&ids=2&ids=3` (un parámetro `ids` **por id**, WP1.2): resuelve las etiquetas de los valores
  actuales (form de edición, filtro desde la URL). Un id puede contener `,` (`stringId()`), así que la coma
  nunca separa. Como mucho `MAX_IN_VALUES` ids (lo que admite un filtro select múltiple), cada uno con la
  forma canónica del codec destino (`parse`, como un segmento de ruta), si no → 400 en `ids.<n>`; los
  repetidos se quitan. Devuelve los que existan dentro del scope (sin límite `MAX_OPTIONS`). `search` e
  `ids` son excluyentes → 400 si llegan los dos.
- `parseOptionsQuery(params, codec, { splitTerms })` y `serializeOptionsQuery({ search?, ids? })` de core
  son la única implementación de este query string en los dos extremos.
- Respuesta: `{ data: [{ value: id, label }] }` con `label = String(titleAttribute)`; un título `null` o
  vacío se etiqueta `#<id>` (revisión WP1.0 N8).
- Aplica el `scope` del resource **destino** (§11.2). Parámetros desconocidos, o `search` repetido → 400.
- El servidor del padre PUEDE declarar un scope propio por relación (`relations.<name>.scope`), que
  cambia qué registros se ofrecen y qué FK se aceptan (§19.3).

## 11. Servidor

Contratos de tipos en `packages/nest/src/contracts.ts` (WP1.0); los implementa WP1.2.

### 11.1 `getUser` (obligatorio, falla cerrado)

```ts
FilaModule.forRoot({
  prisma,
  getUser: (ctx) => ctx.switchToHttp().getRequest().user ?? null,
  resources: [customers, products, orderServer],
  metadata: filaMetadata,
});
```

- `getUser` es **obligatorio** en `FilaModuleOptions`. Si devuelve un valor *falsy* (`null`, `undefined`, `false`, `0`, `''`, `NaN`), la petición termina
  con 401 `unauthorized` antes de cualquier otro trabajo (no se parsea el query ni se toca la base de datos). Cualquier falsy, no solo `null`/`undefined`: el patrón de
  Passport `req.isAuthenticated() && req.user` devuelve `false` sin sesión y NO debe entrar como usuario
  (Gate F1 I2). Un valor truthy se acepta tal cual como usuario.
- Si lanza, el error se propaga (una `HttpException` conserva su status; lo demás es 500).
- **Sin usuario, todo lo que cuelga del prefijo es 401** (Gate F1, Gemini I1). `FilaModule` añade, después de
  los controladores de los resources, un controlador final que pasa por `FilaGuard` y responde 404 con el
  cuerpo del protocolo a lo no encontrado (con `path: ''`, uno por resource, para no capturar el resto de la
  app): sin usuario es 401, con usuario 404, así que una sonda no enumera resources. Lo que el guard no puede
  adelantar es el body parser. Para cortar antes de él, el host instala **`FilaAuthMiddleware`**:
  ```ts
  const app = await NestFactory.create(AppModule);
  app.enableCors({ … });
  app.use(app.get(FilaAuthMiddleware).handler); // antes de init()/listen(), después de CORS
  ```
  Bajo el prefijo llama a `getUser` (con un `ExecutionContext` HTTP sin handler ni clase) y responde 401 sin
  usuario antes de leer el cuerpo; con usuario continúa y `FilaGuard` reutiliza el resultado (`getUser` se
  ejecuta una vez). Fuera del prefijo no hace nada. Sin instalarlo, la única diferencia observable es el
  400/413 de un cuerpo inválido, que no revela ningún resource (el parser es global).
- No existe un modo "público". Una demo que quiera el panel abierto escribe `getUser: () => ({ id: 'demo' })`
  y esa decisión queda a la vista en su código.

### 11.2 `scope` (todas las operaciones)

```ts
defineResourceServer<typeof orders, AppUser, Prisma.OrderWhereInput>(orders, {
  scope: ({ user }) => (user.isAdmin ? undefined : { customer: { ownerId: user.id } }),
});
```

El `where` que devuelve se combina con AND con todo lo que el servidor hace sobre el resource, sin
excepciones:
- `list` (y por tanto `count` y `getMany`), `get`, `update`, `delete` y `bulkDelete`: el registro DEBE
  cumplirlo; si no, no existe (404 para un id; en bulk no cuenta).
- `create` y `update`: el registro escrito DEBE seguir cumpliéndolo, comprobado en la misma transacción;
  si no, rollback y 403 `forbidden`.
- `options` de un `belongsTo` y las claves foráneas aceptadas en create/update usan el scope del resource
  **destino**, siempre con `operation: 'options'` (también al validar la clave foránea de un `create` o
  `update` del padre: el scope del destino no distingue "lo crean" de "lo referencian", WP1.2 I1): un id
  fuera de él → 422 en ese campo. Por eso un destino de `belongsTo` DEBE estar registrado
  en el módulo. Un scope de options por relación (§19.3) se combina con él (`'and'`) o lo sustituye
  (`'replace'`).
- **Una clave foránea solo se escribe a través de un `belongsTo` declarado** (estructural, Gate F1 I1): con
  metadata, una clave de `input`/`update` que sea la FK de una relación del modelo sin `belongsTo` que la
  declare es un `ResourceDefinitionError` al arrancar ("declare `belongsTo` o quítela del input"). Así toda
  FK aceptada en una escritura pasa por la comprobación del scope del destino (arriba).
- `undefined` = sin restricción. Si lanza, la petición se aborta.
- **Operaciones** (`ResourceContext.operation`, revisiones WP2.5 M3 / WP2.6 M5). El scope de un resource
  se evalúa con una de estas, según qué pide el servidor:

  | `operation` | Dónde |
  |---|---|
  | `list` | `GET /:resource` (y su `count`), `getMany` (`?ids=`), la exportación CSV (§20) |
  | `get` | `GET /:id`; el padre de `GET /:id/relations/:relation` (§16); leer la URL de un archivo subido (WP2.7) |
  | `create` | `POST /:resource` (el registro escrito debe seguir dentro) |
  | `update` | `PATCH /:id`; subir un archivo con `?id=` |
  | `delete` / `bulkDelete` | `DELETE /:id` / `POST /bulk/delete` (también en soft delete, §18.3) |
  | `options` | el resource **destino** en `options/:relation` y al validar una FK escrita (arriba) |
  | `relation` | el resource **destino** en la lista de un relation manager (§16), con AND sobre la FK del padre |
  | `search` | cada resource en `GET /_search` (§17) |
  | `restore` / `forceDelete` | `POST /actions/restore` / `POST /actions/forceDelete` (§18.4) |
  | `action` | `POST /actions/:action` de una action custom (§13) |

  Un scope DEBERÍA ser el mismo en todas las operaciones (tenencia, propiedad) y depender de
  `operation` solo para **estrechar** (p. ej. `delete` más estricto que `list`). Un scope que solo
  restringe `list` y `get` deja ver o tocar registros por `relation`, `search`, `options`, `action`,
  `restore` o `forceDelete`: es el error que esta tabla quiere evitar. Lo que una operación nueva
  añada en el futuro se documenta aquí.
- **Restricciones de la base de datos** (Gate F1 N1): un `unique` (422) o una clave foránea (409) se
  comprueban en la base de datos, no en el scope: pueden revelar que existe un registro fuera de él (un
  email repetido de otro tenant). Es inherente a los constraints; un host que no pueda aceptarlo lo trata en
  un hook.
- **Lecturas a través de una relación** (decisión v0, revisión WP1.0 I6): la relación embebida en el
  record (`customer: { id, name }`) y los filtros, el orden y la búsqueda por `rel.campo` aplican **solo
  el scope del resource padre**, no el del destino. La coherencia la garantiza la validación de claves
  foráneas en las escrituras (arriba). Un host cuyo resource destino tenga un scope más estricto que el
  padre NO debe exponer atributos de ese destino en columnas, filtros ni búsqueda del padre: podrían
  mostrar u ofrecer como oráculo registros fuera del scope del destino.

### 11.3 Hooks

`beforeCreate(data, ctx)`, `beforeUpdate(data, ctx + record)`, `afterSave(record, ctx)`,
`beforeDelete(record, ctx)`, `afterDelete(record, ctx)` (los `mutateFormDataBefore*` y `after*` de las
páginas de Filament). Se ejecutan dentro de la transacción de la escritura, después de validar. Los hooks
de escritura reciben los campos virtuales aparte, en `ctx.virtual` (§19.1). Los
`before*` de escritura devuelven los datos a escribir y PUEDEN añadir columnas (`createdById`). Lo que un
hook añade o cambia **no se vuelve a validar**: las claves foráneas (y cualquier otra columna) que un hook
escribe son responsabilidad del hook, que es código del host de confianza y corre dentro de la transacción;
el servidor solo comprueba contra el scope del destino las FK que llegan en el cuerpo (Gate F1 I1). Si un hook
deriva una FK de datos del cliente, debe comprobarla él (`tx` está en su contexto). Lanzar una
`HttpException` aborta la escritura con ese status. El bulk delete ejecuta los hooks de delete por registro, en una sola transacción `RepeatableRead` (un
cambio concurrente en un registro que los hooks ya vieron → 409 `conflict`, P2034); `afterDelete` solo se
ejecuta para los registros que de verdad se borraron (si un `beforeDelete` saca uno del scope, no se borra
ni se notifica) (WP1.2 I6).

### 11.4 Opciones del módulo

- `FilaModuleOptions` (puede venir de una factory, `forRootAsync`): `prisma` (`PrismaClientLike`),
  `getUser` y `transaction?` (`{ maxWait?, timeout? }` de las transacciones de escritura; WP1.2).
- `FilaModuleExtras` (estáticas, también en `forRootAsync`): `resources` (cada uno una vez, suelto o envuelto
  en `defineResourceServer`), `metadata` (salida del generador de Prisma), `path` (por defecto `'admin'`;
  `''` monta en la raíz del prefijo global; ver el filtro global abajo), `isGlobal`. Las whitelists se derivan al definir el módulo, así
  que un resource inconsistente impide arrancar: todos los problemas salen juntos en un
  `ResourceDefinitionError`.
- `FilaExceptionFilter` registrado como filtro **global** (`APP_FILTER`) responde con el cuerpo del
  protocolo (§9) a lo que pasa bajo `/{globalPrefix}/{path}` fuera de un controlador generado (rutas
  desconocidas, JSON mal formado, cuerpos demasiado grandes). El prefijo se lee de la aplicación
  (`setGlobalPrefix`) en cada petición y se ancla al inicio de la ruta (se decodifica el percent-encoding
  y no distingue mayúsculas, como el router de Express): `/api/users/admin/…` NO es del panel. Con
  `path: ''` solo cubre `/{globalPrefix}/{resource}` de los resources con controlador generado, nunca el
  resto de la app (WP1.2 I4). Todo lo demás conserva el manejo por defecto de Nest.
- `defineResourceServer(resource, { controller: false })` registra el resource sin generar sus rutas; sigue
  siendo destino de `belongsTo` (su `scope` filtra `options/:relation` y las claves foráneas) (WP1.2).

## 12. Policies y abilities

Contratos: `packages/core/src/policy/abilities.ts` (tipos, evaluación) y `ResourceServerOptions.policy` en
`packages/nest/src/contracts.ts`. Implementado en **WP2.1**: servidor en `packages/nest/src/policy/policy.ts`
(+ `FilaResourceService`, `GET /_me` en `module/me.controller.ts`); cliente en
`packages/react/src/panel/abilities.tsx` y `routing/route-access.tsx` (§12.6).

### 12.1 Modelo

- Una **policy** es código del servidor (`defineResourceServer(resource, { policy })`), inspirada en las model
  policies de Laravel/Filament: métodos opcionales `viewAny`, `view`, `create`, `update`, `delete`,
  `deleteAny`, `restore`, `restoreAny`, `forceDelete`, `forceDeleteAny`, más `actions.<nombre>` (actions
  custom, §13) y `fields.<campo>` (quién puede **escribir** un campo, §14.2), y `before` (el `Gate::before`
  de Laravel: `true` permite, `false` deniega, `undefined`/`null` sigue con la regla).
- Una **ability** es el resultado para un usuario (y un registro): booleanos que viajan al cliente en
  `GET /_me` (§12.3) y en `$abilities` de cada registro (§12.4). El cliente solo los usa para ocultar o
  deshabilitar UI. **El servidor es la autoridad**: vuelve a evaluar la policy en cada petición y responde
  403 `forbidden`, muestre lo que muestre el cliente.
- Las policies viven en el servidor; el resource compartido no las conoce (PLAN §6: el bundle del cliente
  no lleva código ni metadata del servidor). Las closures del resource reciben `can(ability)` (§14.3).

### 12.2 Evaluación

`checkAbility(policy, user, check, record?, { strict })` es la única implementación:
1. **Sin `policy`** en el resource: permite operaciones built-in y `action.*` (o deniega con
   `strictPolicies: true` en `FilaModuleOptions`, que exige policy en todos los resources). Los
   `field.*` siempre son escribibles incluso con `strictPolicies: true`.
2. **Con `policy`** en el resource:
   - `before(user, check, record)`: `true`/`false` deciden; cualquier otro valor que no sea
     `undefined`/`null` deniega. Para `field.*`, `before` solo intercepta los campos declarados en
     `policy.fields` (y un `before: () => true` también anula las restricciones de `policy.fields`).
   - La regla del check (`viewAny`, `action.close`, `field.role`…), buscada como propiedad **propia**
     (nunca heredada: `action.toString` no existe; una clave no-ability como `before` nunca vuelve a
     invocar `policy.before`).
   - **Fail closed**: si el resource tiene `policy` y falta la regla de una operación built-in o de una
     action (`action.<nombre>`), **deniega** (salvo que `before` haya devuelto `true`). En cambio,
     `policy.fields` es **opt-in**: un campo sin regla en `policy.fields` sigue siendo escribible.
3. Solo `=== true` permite. Una regla que lanza aborta la petición (su status si es `HttpException`, si no
   500); nunca permite.
Las reglas PUEDEN ser async. Se llaman con el usuario de `getUser` y, si hay registro, con el registro
**tal como lo devuelve la API** (§2), ya dentro del scope.

`policy.actions` discrimina la firma por `kind` de cada action:
- `header`: `(user) => boolean`;
- `row`: `(user, record) => boolean` (`record` nunca es `undefined`);
- `bulk`: `(user) => boolean` (misma regla para la puerta y cada registro) o
  `{ any: (user) => boolean, record: (user, record) => boolean }` (puerta en `_me` / entrada del endpoint
  y filtro por registro, análogo a `deleteAny`/`delete`).

**Orden de pipeline en escrituras (`POST`/`PATCH`/`POST /bulk/delete`)**:
`FilaAuthMiddleware` / `FilaGuard` (401) → ruta / `id` / `scope` (404) → policy (403) → `applyFormRules`
+ validación de schema (422). Un usuario sin permiso recibe 403 aunque envíe un cuerpo inválido. En las
actions (§13.3) el envelope (`id`/`ids`/forma de `data`) se valida antes, como la ruta: un cuerpo con un
envelope mal formado es 422 antes del 404/403 (sin fuga: no depende del registro ni del usuario); el
contenido de `data` sí va después de la policy.

| Operación | Ability |
|---|---|
| `GET /:resource`, inclusión en `_search` y en la navegación | `viewAny` |
| `GET /:resource/options/:relation` | padre (`viewAny \|\| create`) **y** destino `viewAny` (ver patrón solo-lookup abajo). `update` no cuenta: es una ability de registro y el endpoint no lleva registro (re-check R-I3); un rol que edita sin listar necesita `viewAny` del padre |
| `GET /:resource/:id` | `view` (registro) |
| `POST /:resource` | `create` |
| `PATCH /:resource/:id` | `update` (registro) |
| `DELETE /:resource/:id` | `delete` (registro) |
| `POST /:resource/bulk/delete` | `deleteAny`; además `delete` por registro (los denegados no se borran ni cuentan) |
| `restore` / `forceDelete` (§18.4) | `restore`/`forceDelete` (fila); `restoreAny`/`forceDeleteAny` + la de registro (bulk) |
| `POST /:resource/actions/:action` custom | `action.<nombre>` (§13.3) |
| `GET`/`HEAD /:resource/export/csv` | `viewAny` **y** `export` (§20.2) |
| `GET /:resource/:id/relations/:relation` | `view` del padre + `viewAny` del destino (§16) |
| Escribir un campo en create/update | `field.<campo>` (§14.2) |

**Patrón de resource solo-lookup**: cuando un rol puede crear o editar un padre (p. ej. `orders`) y
seleccionar un destino (p. ej. `customers`) sin verlo en el menú ni abrirlo, declarar el destino con
`navigation: { hidden: true }` y una policy con `viewAny: () => true` (acotada por su `scope`) y
`view`/`create`/`update`/`delete`: `() => false`. Así `options/:relation` funciona para ese rol, pero
`viewAny: true` también le abre `GET /:resource` del destino por API (todas las columnas de su whitelist,
acotado por `scope`): el patrón oculta el destino de la UI, no de la API. Una ability `lookup` separada
queda para Fase 3 (re-check R-N1).

### 12.3 `GET /_me`

`200 { user, resources }`, validable con `meResponseSchema`:
- `user`: lo que devuelve `FilaModuleOptions.describeUser(user)` (`{ id?, name?, email?, avatarUrl? }`,
  `avatarUrl` solo una URL `https:` válida sin espacios ni caracteres de control o un data URL raster en
  base64 `data:image/(png|jpeg|webp|gif|avif);base64,…`, nunca SVG); por defecto `{}`. Nunca el objeto
  usuario entero.
- `resources`: por cada resource con controlador generado, `ResourceAbilities`: `viewAny`, `create`,
  `deleteAny`, (`restoreAny`, `forceDeleteAny` con soft deletes), `actions` (las custom `header`,
  evaluando policy **y** `visible` con las abilities built-in ya calculadas, y las custom `bulk`, solo
  puerta de policy `any` sin `visible` porque `visible` depende de cada registro) y `fields` (escritura
  de campo sin registro: el form de create).
- El panel lo pide al arrancar y PUEDE cachearlo durante la sesión; `viewAny: false` quita el resource de la
  navegación y su lista responde 403 igualmente.

### 12.4 `$abilities` en cada registro

- Por defecto, cada registro de list, get, create, update, la `record` de una action de fila (§13.4) y las
  listas de relation managers lleva `$abilities: RecordAbilities`: `view`, `update`, `delete` (+ `restore`,
  `forceDelete` con soft deletes), `actions` (las custom `row`, evaluando primero las built-in y después su
  `visible` con `can` sin evaluar dos veces, §13.3) y, en **toda** respuesta de un registro (`get`,
  `create`, `update` y `record` de una row `action`), `fields`. `$` nunca empieza un nombre de campo, así
  que la clave no choca. Los objetos de relación embebidos no la llevan.
- **Opt-out en listas**: `ResourceServerOptions.listRecordAbilities` (por defecto `true`) puede fijarse a
  `false` por resource para omitir `$abilities` en listas (`GET /:resource` y `GET /:id/relations/:rel`).
  Las respuestas de un registro (`get`, `create`, `update`, row `action`) **siempre** incluyen `$abilities`
  + `fields` (coste O(1)). Cuando una fila de lista llega sin `$abilities`, la UI aplica **fallback
  optimista** (muestra los botones de fila filtrados por `isActionVisible` con
  `abilityChecker(resourceAbilities, undefined, { fallbackRecordAbilities: true })` y por `appliesTo`); el
  servidor sigue siendo la autoridad (403).
- **Papelera** (resources con soft deletes, §18; revisión WP2.6 M1): las abilities de un registro dicen lo
  que el servidor respondería, no solo lo que permite la policy. En la papelera: `update`, `delete` y
  todas las actions custom de fila son `false` (serían 404, §18.5), `view`, `restore` y `forceDelete`
  según la policy. Activo: `restore` y `forceDelete` son `false`. Las reglas que no pueden aplicar no se
  llaman. `evaluateRecordAbilities` lo hace con `{ softDeletes: true, trashed }` (`trashed` sin definir =
  solo la policy, como antes) e `isTrashedRecord(resource, record)` lee el estado. El panel además no abre
  Edit de un registro en la papelera aunque un servidor anterior diga `update: true`.
- `ABILITIES_KEY`, `getRecordAbilities(record)` y `recordAbilitiesSchema` son la única forma de leerla. El
  data provider NO DEBE reenviarla en un cuerpo (los cuerpos salen de los valores del form, no del record).
- Coste: una evaluación por ability y registro (hasta `MAX_PER_PAGE` registros por página). Si un resource
  no tiene `policy` (y `!strictPolicies`), el servidor PUEDE omitir las llamadas `checkAbility` por fila
  para los built-ins (todos `true`), manteniendo la evaluación de `visible` en row actions. Las reglas DEBEN
  ser baratas (sin I/O por registro) o resolverse en `before`.

### 12.5 Policy y scope

- El **scope** decide qué filas existen para el usuario (fuera de él: 404 o "no cuenta"); la **policy**
  decide qué puede hacer con las que existen (403). Se evalúa primero el scope: un registro fuera del scope es
  404 aunque la policy lo denegara, así la policy nunca revela que existe.
- Las abilities nunca filtran datos: una lista no oculta las filas cuyo `view` deniega la policy; eso es el
  scope. Las filas salen con `$abilities.view: false` y la UI deshabilita su enlace.

### 12.6 Servidor y cliente (WP2.1)

- **Arranque**: `buildRegistry` valida cada `policy` (objeto plano con las reglas como propiedades
  propias; una regla desconocida, una action o un campo inexistente, o un bulk `{ any }` sin `record`
  → `ResourceDefinitionError`). `strictPolicies` y `describeUser` se validan en `onModuleInit`.
- **Cuerpos**: `create`, `update` y `POST /bulk/delete` reciben el cuerpo crudo y lo validan en
  `FilaResourceService` **después** de la policy (`FilaValidationPipe` sin `@Body` pipe), con el orden
  §12.2. `update` y `delete` evalúan la regla sobre el registro leído en la transacción de la escritura;
  el bulk delete con `policy` (o hooks) lee los registros en `RepeatableRead` y borra solo los permitidos.
- **`policy.fields` en WP2.1**: antes de validar, las claves denegadas se quitan del cuerpo (create →
  default del schema; update → conserva el valor). WP2.4 lo integra en `applyFormRules` (`canWriteField`).
- **`$abilities`**: listas (salvo `listRecordAbilities: false`) y respuestas de un registro (`get`,
  `create`, `update`, con `fields`). El `DELETE` devuelve el registro borrado sin `$abilities`.
- **`GET /_me`**: `describeUser` solo aporta `id`, `name`, `email`, `avatarUrl` (las demás claves se
  descartan); un valor que no cumple `meUserSchema` es un 500 (error del host, nunca se envía). Con
  `path: ''` vive en `/{globalPrefix}/_me`.
- **Cliente** (`FilaPanel`, `useAbilities()`): pide `_me` una vez por sesión por `dataProvider.custom`
  (mismos headers y credenciales; clave `FILA_ME_QUERY_KEY`, sin reintentos) y lo valida con
  `meResponseSchema`. Mientras no lo sabe (cargando, error, data provider sin `custom`,
  `abilities={false}`) es **optimista**: muestra todo y el servidor responde 403. Con `_me` cargado:
  la navegación y la home quitan los resources con `viewAny: false`, y `FilaView` muestra "Not allowed"
  en la lista sin `viewAny`, en create sin `create` y en edit cuando el registro que cargó la página
  (caché de Refine, sin otra petición) trae `$abilities.update: false`. Los botones de tabla/fila los
  cablea WP2.2 con `resolveActions`. El data provider nunca reenvía `$abilities` en un cuerpo.

## 13. Actions

Contratos: `packages/core/src/resource/actions.ts` (definición, descriptores), `protocol/actions.ts`
(envelopes, respuesta, errores) y `ResourceServerOptions.actions` (handlers). Implementa: **WP2.2** (hasta
entonces `defineResourceServer` rechaza `actions`).

### 13.1 Definición y built-ins

- Una action custom se declara en el resource compartido con el builder `actions: ({ action }) => ({ … })`
  (así sus closures ven el tipo del registro). `kind`: `header` (sin registro: cabecera de la lista), `row`
  (un registro: fila de la tabla y cabecera de view/edit, según `placement`) o `bulk` (los seleccionados).
  Opcionales: `label` (por defecto el nombre en palabras), `icon`, `color`, `tooltip`, `confirmation`
  (`true` o textos), `modal`, `form` (zod, `z.object`/`z.strictObject` sin `passthrough`/`catchall` ni clave
  `_form`) + `fields` (layout, §14), `fillForm` (solo UI), `visible` (se impone en el servidor),
  `successNotification`.
- **Sin `belongsTo` en formularios de action en Fase 2**: `action.fields` rechaza campos `belongsTo` porque
  las actions no tienen endpoint de `options` ni validación automática de FKs. Cualquier id referencial
  declarado en `action.form` (p. ej. mediante un `select` o entero/UUID) **DEBE ser validado por el handler**
  contra el `scope` de su recurso destino usando `tx`.
- Built-ins, que no son actions custom pero se describen igual (`resolveActions(resource, lugar)` →
  `ActionDescriptor[]` con label, color, confirmación, ability y transporte):
  - `create`, `view`, `edit`: navegan a su página;
  - `delete` (fila → `DELETE /:id`; bulk → `POST /bulk/delete`, §10.3);
  - `restore`, `forceDelete` (solo con soft deletes; fila y bulk) → endpoint de actions (§18.4).
  `table.headerActions` (por defecto `['create']`), `table.actions` (`['edit', 'delete']`, + `restore`,
  `forceDelete` con soft deletes) y `table.bulkActions` (`['delete']`, + los dos) eligen y ordenan los
  built-ins; las custom van detrás, en orden de declaración. Un nombre custom no puede ser un built-in.

### 13.2 Endpoint

`POST /:resource/actions/:action`. El cuerpo (`actionEnvelopeSchema(kind, codec, { hasForm })`, objeto estricto):
- `header`: `{ data? }`; `row`: `{ id, data? }`; `bulk`: `{ ids, data? }` con 1…`MAX_ACTION_IDS` ids
  válidos para el codec (sin coerción, repetidos fuera), como §10.3.
- `data` es el form de la action (un objeto; ausente = `{}`). Sin `form` (`hasForm: false`), DEBE ser `{}`
  o no venir (cualquier clave extra en `data` → 422 en `data`).
- El `kind` de una custom sale de su definición; el de `restore`/`forceDelete`, del cuerpo (`id` → fila,
  `ids` → bulk; los dos o ninguno → 422; `builtinActionKind`).
- `:action` que no existe en el resource (o un built-in que no aplica, p. ej. `restore` sin soft deletes) →
  404. `create`, `view`, `edit` y `delete` no van por este endpoint → 404.

### 13.3 Orden en el servidor

1. `getUser` (401) y resolución de la action (404).
2. Envelope (`actionEnvelopeSchema(kind, codec, { hasForm })`) y comprobación `findNulPath` sobre el cuerpo
   (`data` sin `\u0000`, como §2) → 422 `validation` con `errors` en `id`, `ids`, `data` o `_form`.
3. El `scope` del resource (`operation: 'action'`) en **todos** los kinds, header incluido (desde wp/2.12,
   revisión WP2.2 S1): si lanza, la petición se aborta (como §11.2).
4. Dentro de **una** transacción interactiva (`RepeatableRead` en fila y bulk, como §11.3; header con el
   aislamiento por defecto de la base de datos, READ COMMITTED en Postgres: un handler de header que lee y
   luego escribe según lo leído no tiene snapshot):
   - fila: el registro por id dentro del scope (404 si no está; con soft deletes, una custom sobre un registro
     en la papelera también es 404, §18.5); bulk: los registros de `ids` dentro del scope (los que faltan no
     cuentan, como §10.3);
   - policy (`policy.actions` por `kind`, §12.2): header → `(user)`; fila → `(user, record)`; bulk → puerta
     `any(user)` (o `(user)`) y luego por registro `record(user, rec)` (o `(user)`). Una denegación sin
     registro o de fila → 403; en bulk, el registro denegado se salta;
   - `visible` (`isActionVisible`, la misma función que usa el cliente, falla cerrado): `false` → 403
     (header, fila); en bulk el registro se salta. `visible` NO es solo visual;
   - form: reglas de §14.2 sobre `data` (`operation: 'action'`, pasando `schema: action.form` para que los
     `.default()` participen) y después el `form` de la action; los errores van en `data.<campo>`
     (`prefixErrors`) → 422;
   - handler (§13.4), con los registros que pasaron. En bulk, si no queda ninguno no se llama: respuesta
     `{ count: 0, skipped }`.
5. Tras el commit, los efectos encolados con `afterCommit` (§13.4).
6. Respuesta 200 `ActionResponse`.

### 13.4 Handler y respuesta

- `ActionHandlers<R, TUser, TWhere?>` exige un handler por action custom (falta uno → error al arrancar).
  Recibe el contexto de hook (`user`, `tx`, `operation: 'action'`, …) más `action`, `data` (`z.output` del
  form), `scope`, `afterCommit` y `record` (fila) o `records` (bulk). Corre dentro de la transacción; una
  `HttpException` aborta con su status.
- `scope` (todos los kinds; `TWhere`, `undefined` sin scope) es el `where` del scope del usuario. `record` y
  `records` ya se leyeron con él; el handler **DEBE** aplicarlo a cualquier otra lectura o escritura del
  resource (`where: scope ?? {}`): una action de header no lee ningún registro por el scope y, sin él, ve filas
  de otros tenants. No excluye los registros en la papelera (añadir el filtro de soft deletes si aplica).
- `afterCommit(efecto)` encola un efecto externo (email, webhook, cola) que se ejecuta **después del
  commit**, en orden y antes de la respuesta; si la transacción hace rollback (una excepción del handler, un
  resultado inválido, P2034 al commit) no se ejecuta ninguno. Un efecto que lanza se registra en el log y no
  cambia la respuesta (la action ya está confirmada). Todo lo que el handler hace fuera de `tx` sin
  `afterCommit` ocurre aunque luego haya rollback.
- Lo que el handler escribe con `tx` **no** pasa por las garantías de escritura de `POST`/`PATCH`/`DELETE`:
  ni hooks (`beforeCreate`/`beforeUpdate`/`afterSave`/`beforeDelete`…), ni `policy.fields`, ni la
  comprobación de FKs contra el scope del destino (§11.2), ni "el registro escrito sigue en el scope" (en
  fila, salir del scope es `record: undefined`, no 403), ni las reglas de form del resource. La policy y
  `visible` de la action son su autorización; lo demás es responsabilidad del handler (`docs/usage.md`,
  §Custom actions, explica cómo mantenerlo).
- Devuelve opcionalmente `{ notification?, redirect? }`. `redirect` es una página del panel
  (`{ resource, view, id? }`), nunca una URL (sin open redirects); `redirect.id` debe ser un string no vacío
  (≤ `MAX_ID_LENGTH`, sin `/`, `?`, `#`, `\`, caracteres de control ni `.`/`..`) o un número finito, y el
  cliente DEBE validarlo con el `id.codec` del resource destino y codificar el segmento en la URL. En una
  action de fila, el servidor vuelve a leer el registro por el scope y lo devuelve serializado (§2) con
  `$abilities` (incluyendo `fields`, §12.4) **solo si el usuario puede `view` ese registro** (revisión WP2.2
  S2: la policy puede dejar ejecutar la action y no ver el registro); si la action borró el registro, lo
  movió a la papelera, lo sacó del scope del usuario o el usuario no puede verlo, responde `200` sin
  `record` (permitiendo `redirect` a `list`; en la página del registro, el cliente vuelve a la lista). Lo
  mismo vale para `restore` de fila (§18.4).
- `ActionResponse`: `{ count, skipped, notification?, redirect?, record? }` (`actionResponseSchema`).
  `notification` es texto plano (`status: success|info|warning|danger`, `title`, `body?`): el cliente NUNCA
  la renderiza como HTML. Sin notificación, el cliente usa la `successNotification` de la definición o una
  por defecto; con `skipped > 0`, avisa de cuántos se saltaron.
- Errores: §9. Un 422 de action separa `data.*` (van al form del modal, `splitActionErrors`) del resto
  (nivel de form).

### 13.5 Cliente

- Botones de `resolveActions`; cada uno se muestra si su ability lo permite (`_me` para header/bulk,
  `$abilities.actions` para fila — o fallback optimista de §12.4 si `listRecordAbilities: false` omitió
  `$abilities` en la lista) y, con soft deletes, según `appliesTo` (`active`/`trashed`).
- Confirmación y modal con el form (`fields`, reglas de §14, `fillForm` para los valores iniciales). El
  modal valida con el mismo resolver que `ResourceForm` (§14.2): zod solo sobre los campos escribibles,
  `Required` e `Invalid option` como el servidor.
- Una action sin diálogo no se envía dos veces sobre el mismo destino mientras corre (el botón queda
  ocupado: spinner, deshabilitado; `useActionHost().isRunning(name, target)`), y cada fila va por su cuenta.
- Tras el éxito: notificación, invalidar la lista (y el registro), seguir `redirect`. Tras un 403, 404 o 409
  (la página está obsoleta: la action ya no aplica, el registro ya no existe, un cambio concurrente) también
  se invalida la caché; un 422 no (el usuario corrige y reintenta).
- El foco vuelve al disparador al cerrar el diálogo o terminar la action; si la action lo quitó (ya no
  aplica), al enlace de su fila, o a la tabla.

## 14. Schemas de form y reactividad

Contratos: `packages/core/src/resource/schema.ts` (layouts, contextos) y `resource/form-rules.ts` (motor de
reglas). Implementan: **WP2.3** (render de layouts), **WP2.4** (reglas en cliente y servidor).

### 14.1 Layouts

- `form.fields` (lista plana, v0) sigue valiendo. `form.schema` admite nodos de layout: `section` (heading,
  description, icon, collapsible, collapsed, aside, columns), `grid` (columns), `fieldset` (label, columns),
  `tabs` (cada tab con label, icon, visible, columns) y `wizard` (steps). Nunca los dos a la vez.
- `columns` es un número 1…`MAX_GRID_COLUMNS` o uno por breakpoint (`{ default: 1, md: 2 }`); cada hijo
  PUEDE fijar `columnSpan` (número, `'full'` o por breakpoint).
- El wizard solo puede ser el **único nodo raíz** de un form (de resource o de action), nunca anidado ni en un
  infolist. La validación por pasos es del cliente; el envío lleva el form entero y el servidor lo valida todo.
- Las tabs ocultas por la UI (no activas) siguen siendo parte del form: se validan y se envían.
- `resource.form.fields` es siempre la lista plana de campos en orden de documento (`flattenSchema`), así el
  código de Fase 1 sigue funcionando; `resource.form.schema` es el layout. Un nombre de campo aparece una
  sola vez en todo el árbol.

### 14.2 Reglas en el servidor (WP2.4)

En `POST`, `PATCH` y en el `data` de una action, **después** de la policy (§12.2) y **antes** de validar con
`input`/`update`/`form`:
1. `values`: el cuerpo (create, action) o `{ ...registroGuardado, ...cuerpo }` (update: una clave ausente
   conserva su valor, y las reglas DEBEN verlo; si no, omitir una clave saltaría un `required` o unas
   `options` dinámicas). En `POST`/`PATCH`, **solo las claves que acepta el schema de escritura** (`input` en
   create, `update` en update; `writeSchemaKeys`) llegan a las reglas (desde wp/2.12, revisión WP2.4 F2):
   cualquier otra clave la descartaría el schema después, así que es un campo nunca escribible y una closure
   nunca debe leer un valor falsificado de ella; en update esas claves salen del registro guardado. Un
   campo del form que no está en `update` no es escribible en update (como en la UI, que lo deshabilita).
   Las demás claves siguen yendo al schema (un `z.strictObject` las sigue rechazando con 422). Un schema
   que acepta claves desconocidas (`looseObject`, `catchall`) no se filtra. En una action, `action.form`
   es estricto o descarta claves (§13.1). En `create` y `action`, pasar `schema: resource.input` / `action.form` para que los
   valores `.default()` / `.prefault()` del schema rellenen claves ausentes en `values` antes de evaluar las
   reglas (así omitir un campo con default no salta `visible`, `required` ni `options`).
2. Policy de campos: `field.<campo>` por cada regla declarada en `policy.fields` (sin registro en create,
   con él en update).
3. `applyFormRules(form.schema, cuerpo, { operation, values, record, schema, can, canWriteField })`:
   - Un campo oculto (él o un contenedor: section, grid, fieldset, tab, step), deshabilitado o denegado por
     la policy de campos **no es escribible**: su clave se quita del cuerpo y, para las reglas, su valor se
     revierte (al valor guardado de `record` en `edit`, o al default del schema / ausente en `create` y
     `action`). Así un cliente nunca puede falsificar un campo bloqueado para desbloquear o suprimir reglas
     de otro campo.
   - **Punto fijo sobre el conjunto bloqueado** (desde wp/2.12, revisión WP2.4 F1): `bloqueados₀ = ∅`; en
     cada pasada los valores efectivos son `values` (con los defaults del schema) con los campos de
     `bloqueados_k` revertidos, y `bloqueados_{k+1}` = los campos no escribibles con esos valores. Para cuando
     `bloqueados_{k+1} = bloqueados_k`. Un campo que vuelve a ser escribible recupera el valor del cuerpo
     (ningún valor se pierde por haber estado bloqueado en una pasada intermedia).
   - Si los conjuntos entran en un ciclo (A oculta a B y B oculta a A) o se alcanza la cota de
     `2·campos + 2` pasadas, **falla cerrado**: se bloquea la unión de los conjuntos del ciclo (o de todas las
     pasadas), se amplía mientras quede un campo no escribible fuera de ella, y todos sus campos se informan
     `disabled` y no escribibles.
   - Invariantes: todo campo informado `writable` cuya clave venía en el cuerpo sigue en `data`; toda clave
     quitada de `data` es de un campo informado no escribible.
   - un campo escribible con `required` y valor resultante vacío (`undefined`, `null`, `''` o solo espacios,
     `[]`) → `Required`;
   - un `select` escribible con `options` explícitas rechaza cualquier otro valor (`===`) → `Invalid option`.
     Si `options` es dinámica (`typeof field.options === 'function'`) o proviene de un `.default()` aplicado
     en `create`/`action`, se valida contra el valor resultante (`effectiveValues[field.name]`) **aunque la
     clave se omita en `PATCH`**; si `options` es estática en `PATCH`, solo se valida cuando la clave viene
     en el cuerpo.
4. Se valida el cuerpo resultante (`result.data`) con el schema; los errores de los dos pasos se unen en un
   422.
- Las claves de `input` sin campo en el form no se tocan: su única regla es el schema (como en Fase 1).
- Consecuencia: un campo que puede ocultarse DEBE ser opcional en `input` (`.nullish()`); la obligatoriedad
  condicional se expresa con `required`, no con el schema.
- Cliente: el estado de los campos se obtiene con `resolveFormState(nodes, input)` (el mismo punto fijo
  que `applyFormRules`; un valor no escribible no cuenta para sus dependientes), no con
  `evaluateFormState`, que evalúa una sola pasada sobre los valores crudos y puede mostrar un campo que el
  servidor descarta (re-check R-I2). El `default` de un campo no escribible en create es solo visual: el
  servidor usa el `.default()` del schema. `ResourceForm` y el modal de actions validan con el mismo
  resolver (`createFormRulesResolver`, `@fila-ts/react`): zod solo sobre los campos escribibles (los errores
  de un campo no escribible se descartan) y `Required`/`Invalid option` como el servidor; en edit, un campo
  fuera de `update` tampoco es escribible para las reglas.
- Desde WP2.4, `visible`, `disabled`, `required` y `options` se **imponen** en el servidor mediante
  `applyFormRules` (cierra la condición Gate F1 Gemini I5), y `defineResource` avisa en desarrollo si
  un campo ocultable o deshabilitable en `create` es obligatorio en `input`.

### 14.3 Closures

- Contexto (`FormContext`): `operation` (`create` | `edit` | `action`), `get(campo)` (valor actual, **sin
  validar**: en el servidor, el valor crudo del cuerpo para las claves del schema de escritura — cualquier
  JSON —, el valor guardado para el resto de claves en edit, y el valor revertido para un campo no
  escribible; nunca una clave que el schema descartaría), `record` (edit, action de fila: el estado
  **guardado**, la fuente recomendada cuando la regla depende de lo que hay en la base de datos y no de lo
  que el usuario está editando) y `can(ability)` (cliente: `_me`/`$abilities`; servidor: la policy ya
  evaluada).
- Los defaults que cuentan para las reglas son los de `.default()`/`.prefault()` del schema leídos de su
  definición (el valor de **entrada**: un `.default('a').transform(...)` cuenta como `'a'`; un `.catch()` no
  es un default). Un default dado como función se calcula en cada extremo (p. ej. `() => new Date()` difiere
  entre cliente y servidor): los defaults de los que dependa una regla deben ser estáticos. `afterStateUpdated` añade
  `state`, `old` y `set` y solo corre en el cliente.
- Las closures son **puras y síncronas** (sin I/O, DOM, globals ni mutaciones): el mismo código corre en los
  dos extremos. Una closure que lanza **falla cerrado** (oculta, deshabilitada, requerida, sin opciones);
  solo `=== true` cuenta como verdadero.

| Prop | Cliente | Servidor |
|---|---|---|
| `visible`, `disabled`, `required`, `options` de campo; `visible` de layout, tab y step | render | se imponen (WP2.4) |
| `visible` de una action | oculta el botón | se impone (WP2.2) |
| `default`, `afterStateUpdated`, `fillForm`, `label`, `placeholder`, `helperText`, `columnSpan` | sí | nunca (solo UI) |
| Todo lo de un infolist (`visible`, `formatState`…) | sí | nunca (presentación, §15) |

## 15. Infolist (página view)

Contrato: `packages/core/src/resource/infolist.ts`. Implementa: **WP2.3**.

- `infolist.schema`: entradas y layouts (los de §14.1 menos el wizard). Una entrada es una columna de tabla
  (`text`, `badge`, `boolean`, `date`, `datetime`, `number`, `money`) sin `sortable`/`alignment`, más
  `helperText`, `hiddenLabel`, `copyable`, `link` (solo paths de relación: enlaza a la view del relacionado),
  `formatState`, `visible` y `columnSpan`. Los mismos renderers que la tabla formatean el valor.
- Sin `infolist`, la view muestra una entrada por columna de la tabla, en orden.
- Datos: `GET /:resource/:id` (§2). Los paths `relación.campo` de las entradas se añaden al `select` de esa
  relación (como una columna), así que salen también en las listas.
- Todo es **presentación**: el registro ya está en el navegador; ocultar una entrada no oculta nada. Lo que
  sale de la API lo deciden el `schema` del record y la policy (`view`).
- Página view: cabecera con `resolveActions(resource, 'view')` y, debajo, los relation managers con
  `pages` que incluyan `view` (§16).

## 16. Relation managers

Contrato: `packages/core/src/resource/relation-managers.ts` (`hasMany`) y
`WhitelistRelationManager`. Implementa: **WP2.5**.

- `relationManagers: { orders: hasMany(() => orders, { inverse: 'customer' }) }`: tabla de los registros del
  resource destino cuya relación `belongsTo` `inverse` apunta a este. `deriveWhitelist` comprueba que
  `inverse` es un `belongsTo` del destino hacia **esta misma instancia** (`===`) del resource padre y, con
  metadata, que el modelo tiene el lado lista de esa relación. Igual que `belongsTo` (§11.2), el resource
  destino DEBE estar registrado en `FilaModule` con la misma instancia (`===`, comprobado en `buildRegistry`).
- `GET /:resource/:id/relations/:relation` con el query string de §4 validado contra la whitelist **del
  destino** (columnas, filtros, búsqueda, orden y `trashed` del destino):
  1. el padre por id dentro de **su** scope (404; con soft deletes, **admite un padre en la papelera**, como
     `GET /:id`, §18.5, para que la View de un registro borrado pueda mostrar sus relation managers) y `view`
     del padre (403);
  2. `viewAny` del destino (403);
  3. lista del destino con su scope **y** `foreignKey = id del padre`, combinados con AND con los filtros
     del query. El cliente no puede quitar esa condición.
  Respuesta `{ data, total }` como §4, cada registro con sus `$abilities` (del destino, salvo que el destino
  tenga `listRecordAbilities: false`, §12.4).
- Escrituras: por los endpoints del destino, con su policy y su scope. Crear desde el manager abre el form de
  create del destino con la FK del padre rellena (`?<foreignKey>=<id>` en la URL del panel); el servidor no
  añade nada: valida la FK como cualquier otra (§11.2). La URL lleva también `returnTo=<página del padre>`
  (su View o su Edit): al guardar, y en "Cancel", el form vuelve ahí en vez de a la lista del destino
  (revisión WP2.5 M1). El panel solo acepta como `returnTo` una página `show`/`edit` de un resource del
  propio panel y reconstruye la URL desde la ruta parseada (`resolveReturnPath`); cualquier otro valor se
  ignora (sin redirección abierta).
- Un padre **en la papelera** muestra sus managers en solo lectura en todas las páginas (nada se puede
  escribir bajo él: una FK a un registro en la papelera es 422, §18.2), y su Edit no se abre (§12.4). Si el destino está registrado con `controller: false`,
  el relation manager es de **solo lectura** en todas las páginas (sin botones de crear, editar, ver ni
  actions, porque el destino no expone rutas propias).
- `pages` (por defecto `view` y `edit`) y `readOnlyOnView` (por defecto `true`: en la view solo lectura, como
  Filament; en edit, las actions del destino según su policy).

## 17. Búsqueda global

Contratos: `GlobalSearchDefinition` en el resource, `WhitelistGlobalSearch` y
`protocol/global-search.ts`. Implementa: **WP2.6**.

- Participan los resources con controlador generado (`controller !== false`) que declaran `globalSearch`
  (`true` o `{ fields?, details?, limit? }`), lo que exige `recordTitle`. Los resources con
  `controller: false` quedan excluidos (sus resultados no tienen página a la que navegar). `fields` por
  defecto: `table.search`, o `[recordTitle]` si la tabla no busca. Los `fields` pueden ser paths de relación
  (solo con el scope del padre, como §11.2) y DEBEN ser strings.
- `GET /_search?q=…`: `q` obligatorio, mismas reglas que `search` (§6: ≤ `MAX_STRING_LENGTH`, sin NUL, ≤
  `MAX_SEARCH_TERMS` términos), otro parámetro o array → 400 (`parseGlobalSearchQuery`, acotado a 20 errores
  como `parseListQuery`). El cliente no busca con menos de `MIN_GLOBAL_SEARCH_LENGTH` caracteres.
- Por cada resource que participa y cuyo `viewAny` permite: hasta `limit` registros dentro de su scope (sin
  los de la papelera) que casen con `q` según el `splitSearchTerms` del resource (§6), ordenados por
  `recordTitle` asc y luego `id`.
- Cada resultado pasa además por la regla `view` de la policy con el registro tal como lo devuelve la API:
  los que deniega se omiten, así que un resultado nunca enlaza a una View que responde 403 (revisión WP2.6
  M6). Un grupo puede tener entonces menos de `limit` resultados; un resource "solo lookup" (§12.2, `view:
  () => false`) con `globalSearch` no aporta ninguno. Sin `policy` (y sin `strictPolicies`) todos pasan.
- Respuesta `{ data: [{ resource, label, results: [{ id, title, details }] }] }`: grupos en el orden de la
  navegación, sin los vacíos; `title` = `String(recordTitle)` (`#<id>` si está vacío); `details` = etiqueta →
  valor en texto plano de cada path de `details` (los `null` se omiten). El servidor **DEBE truncar** `title`
  y cada valor de `details` a `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` (1 020 caracteres) para que la respuesta
  siempre pase `globalSearchResponseSchema`. Dos `details` con la misma etiqueta se pisan (sale el último):
  darles columnas con `label` distinto.
- **Coste**: cada búsqueda es un `ILIKE '%…%'` por resource y campo, en serie, acotado por los límites de §6
  y `limit`. El mínimo de `MIN_GLOBAL_SEARCH_LENGTH` caracteres es del cliente; el servidor acepta 1. En
  tablas grandes, un índice GIN de `pg_trgm` sobre las columnas buscadas (SQL en una migración:
  `CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE INDEX … USING gin ("name" gin_trgm_ops)`) evita el
  escaneo completo. Un `scope` o una regla `viewAny`/`view` que lanza aborta toda la búsqueda (§11.2), no
  solo su grupo.

## 18. Soft deletes

Contratos: `softDeletes` en el resource, `WhitelistSoftDeletes`, `TRASHED_MODES` y los hooks
`beforeRestore`/`afterRestore`. Implementa: **WP2.6** (hasta entonces `buildRegistry` rechaza resources con
`softDeletes` al arrancar para no ejecutar borrados definitivos en silencio).

### 18.1 Modelo

`softDeletes: true` (columna `deletedAt`) o `{ field }`: una columna DateTime nullable que el `schema` del
record DEBE incluir (el cliente la necesita) y que `input`/`update` NO PUEDEN incluir (solo delete y
restore la escriben). Un registro está **en la papelera** cuando no es `null`.

### 18.2 Listas: `trashed`

- `GET /:resource?trashed=without|with|only` (y en listas de relation managers): por defecto `without`.
  `parseListQuery` solo lo acepta si `whitelist.softDeletes` existe (si no, 400) y lo devuelve en
  `ParsedListQuery.trashed`; `serializeListQuery` omite `without`.
- `getMany` (§10.2) pide `trashed=with` **solo cuando `resource.softDeletes` está definido**, para que una
  referencia a un registro en la papelera se resuelva sin provocar un 400 en resources sin soft deletes.
- `options/:relation` de un destino con soft deletes: `?search=` excluye los de la papelera; `?ids=`
  (etiquetas de valores actuales) los incluye. Escribir una FK que apunte a un registro en la papelera → 422
  en ese campo, como fuera del scope.

### 18.3 Borrar

`DELETE /:id` y `POST /bulk/delete` hacen soft delete: ponen la columna a la hora actual (solo registros
activos: uno en la papelera es 404 o no cuenta). Hooks `beforeDelete`/`afterDelete` y `scope` reciben
`operation: 'delete'` en `DELETE /:id` y `operation: 'bulkDelete'` en `POST /bulk/delete` (conservando la
semántica de Fase 1); abilities `delete`/`deleteAny`.
Los mismos hooks vuelven a ejecutarse en `forceDelete` (§18.4) con `operation: 'forceDelete'`: un hook
escrito para el borrado físico (limpieza, revocar accesos) mira `ctx.operation` para no correr dos veces en
la vida del registro.

### 18.4 Restaurar y borrar definitivamente

`POST /:resource/actions/restore` y `POST /:resource/actions/forceDelete` con `{ id }` o `{ ids }` (§13):
- solo registros en la papelera (uno activo es 404 o no cuenta);
- abilities `restore`/`restoreAny` y `forceDelete`/`forceDeleteAny` (§12.2);
- `restore` pone la columna a `null` (hooks `beforeRestore`/`afterRestore`, `operation: 'restore'`); si
  choca con un índice único parcial (`P2002`), `FilaExceptionFilter` lo mapea a 422 `validation` sobre el
  campo escribible en conflicto (o `errors._form` si no es escribible / compuesto; un host que prefiera
  409 `conflict` puede vetarlo en `beforeRestore`); `forceDelete` borra la fila (hooks
  `beforeDelete`/`afterDelete` con `operation: 'forceDelete'`; P2003 → 409);
- respuesta `ActionResponse` (`count` = filas cambiadas).

**Índices únicos** (revisión WP2.6 M4): con un índice único completo, un registro en la papelera sigue
ocupando su clave (crear otro con el email de uno borrado es 422 por una fila que la lista no muestra). Un
resource con soft deletes DEBERÍA usar índices únicos **parciales** sobre los activos. Prisma 7 no los
expresa en el schema, así que van en SQL en una migración, conservando el `@unique` del schema y el nombre
que Prisma da al índice (así `prisma migrate diff` no ve deriva y la metadata de fila sigue asignando el
P2002 al campo):

```sql
DROP INDEX "Customer_email_key";
CREATE UNIQUE INDEX "Customer_email_key" ON "Customer"("email") WHERE "deletedAt" IS NULL;
```

Con el índice parcial, `restore` de un registro cuya clave ya usa uno activo es el 422 de arriba. No buscar
por esa clave con `findUnique`: puede haber duplicados en la papelera. El ejemplo lo hace con
`Customer.email` (migración `20261207220000_customer_email_unique_active`).

### 18.5 El resto de operaciones

`GET /:id` y `GET /:id/relations/:relation` (como padre, §16) admiten también registros en la papelera (la
view muestra restaurar, borrar definitivamente y sus relation managers); `PATCH`, `DELETE` y las actions
custom sobre uno en la papelera → 404. Las relaciones embebidas no filtran por papelera.

## 19. Campos virtuales, campo password y scope de options por relación

Contratos: `ResourceDefinition.virtual` y `PasswordField` (`packages/core/src/resource/types.ts`),
`packages/core/src/resource/virtual.ts` (comprobaciones, separación y confirmaciones),
`ResourceServerOptions.relations` y el contexto `virtual` de los hooks
(`packages/nest/src/contracts.ts`). Implementa: **WP2.9** (2026-12-07).

### 19.1 Campos virtuales (solo escritura)

Un **campo virtual** es una clave del `input` (o del `update`) que **no es una columna**: un `password`
que un hook convierte en `passwordHash`, un `sendWelcomeEmail` que decide un efecto. Se declaran en el
resource compartido con la lista de sus nombres:

```ts
defineResource('users', {
  input: z.object({ name: …, email: …, password: z.string().min(8).max(128).optional() }),
  virtual: ['password'],
  …
});
```

Decisión de diseño (WP2.9): una **lista en el resource** que nombra claves del `input`, no un segundo
schema ni un flag del campo del form:
- el `input` sigue siendo el **único** schema de escritura: las claves virtuales se validan con él
  (cliente y servidor, mismos mensajes), el `update` derivado (§2) las hace opcionales y sin default
  (ausente = sin cambios) y las refinements que comparan claves siguen viendo todo el cuerpo;
- un campo del form es UI (§14.3): un flag en él no cubriría una clave virtual sin campo (un cliente
  de API) ni un form con layout; y un segundo schema duplicaría la validación;
- los nombres viajan como literales: el `data` de los hooks se tipa **sin** las claves virtuales
  (`InferCreateColumns`/`InferUpdateColumns`, una clave virtual es `never`). `context.virtual` se tipa
  `Readonly<Record<string, unknown>>` y se estrecha con `InferVirtualCreateData<R>`/`…UpdateData<R>`:
  un contexto tipado por resource rompería la asignabilidad de un servidor tipado a
  `AnyResourceServer` (el registro de servidores), y los valores ya llegan validados por el schema.

Reglas al arrancar (`ResourceDefinitionError`):
- cada nombre DEBE ser una clave de `input` o de `update`, válido como campo (§1) y sin repetir;
- NO PUEDE ser `id`, una clave del `schema` del record, el nombre de una relación ni (con metadata) un
  campo del modelo de Prisma, columna o relación: un virtual que choca con algo real es un error;
- NO PUEDE ser un campo `file` (§ WP2.7: sus claves se ligan a una columna) ni un `belongsTo` (una FK
  es una columna);
- una clave de `input`/`update` que no es columna y **no** está en `virtual` sigue siendo un error de
  arranque (§3), como antes.

Como las rutas de lectura, la whitelist (§3), las columnas, filtros, búsqueda, orden, query builder,
infolist, búsqueda global y relation managers solo admiten claves del `schema` del record, un virtual
**nunca** es filtrable, ordenable ni buscable, nunca sale en un `select` y nunca es columna ni entrada:
nombrarlo en un query → 400 `invalid_query` (no está en la whitelist), en la definición → error de
arranque.

**Escritura** (`POST`, `PATCH`; mismo orden que §12.2):
1. policy (403) y `policy.fields`: una regla `fields.<virtual>` funciona igual que en una columna (la
   clave denegada se quita del cuerpo antes de validar, §12.6);
2. `applyFormRules` (§14.2) y validación con `input`/`update` (422);
3. confirmaciones de password (§19.2) y **separación**: las claves virtuales presentes en los datos
   validados salen de `data` y van a `context.virtual` (objeto congelado; `{}` si no hay ninguna). Una
   clave ausente del cuerpo está **ausente** en `virtual` (`Object.hasOwn`), nunca `undefined`;
4. hooks dentro de la transacción: `beforeCreate(data, { …, virtual })`,
   `beforeUpdate(data, { …, record, virtual })` y `afterSave(record, { …, virtual })`. `data` solo trae
   columnas. Lo que devuelve un `before*` se escribe tras quitarle **otra vez** las claves virtuales:
   aunque un hook las devuelva (`{ ...data, password }`), nunca llegan a Prisma (tampoco a sus mensajes
   de error ni a su log);
5. la respuesta es el record (§2): sin virtuales.

**Nunca se devuelven** por ninguna ruta de lectura: list, get, getMany, options, relation managers,
búsqueda global, respuesta de una action, `$abilities` (solo nombres de campo con booleanos), el
cuerpo de un 422 (los mensajes de validación PUEDEN nombrar el campo pero el servidor nunca copia el
valor enviado; un host que escriba mensajes propios en zod NO DEBE interpolar `input`), el mapeo de
errores de Prisma (§9; los virtuales no llegan a Prisma) ni el log del servidor (el filtro de
excepciones registra el error, nunca el cuerpo; de un error de Prisma solo registra el nombre, el código
y la pila, nunca su mensaje, que puede citar los argumentos de la llamada: revisión WP2.9 N4).

**Actions**: todas las claves del `form` de una action son, por naturaleza, virtuales (no hay columnas):
llegan solo al handler (`data`) y nunca se devuelven. No se declaran en `virtual`.

### 19.2 Campo `password`

`{ type: 'password', name, autoComplete?, confirm?, revealable? }` en forms de resource y de action. Su
clave DEBE ser string en el schema (`text`), y en un resource lo normal es que sea virtual.

- Input enmascarado con un botón mostrar/ocultar (`revealable`, por defecto `true`): `type="button"`
  (nunca envía el form), nombre accesible fijo "Show password" (el de la confirmación, "Show <su label>")
  y el estado en `aria-pressed`; `aria-controls` apunta al input. Vuelve a enmascarar cuando el form lo
  vacía (tras guardar o resetear).
- `autoComplete`: `'new-password'` (por defecto: crear, fijar) o `'current-password'` si se declara.
- **Nunca se rellena**: en edit el valor inicial es `''` (el record no lo trae) y tras guardar vuelve a
  `''`; ni el `default` del campo ni un `.default()` de zod lo rellenan en create (se ignoran). Un valor
  vacío (`''`) no se envía: en edit significa "sin cambios" (§19.1) y en create deja que el schema decida
  (opcional, o `Required`).
- **Antes de hidratar** (revisión WP2.9 S1): los `<form>` del panel son `method="post"`, el botón de
  enviar está deshabilitado y los inputs de password y de confirmación no llevan `name` hasta que React
  hidrata. Un envío nativo (Enter antes de que carguen los chunks) nunca pone un valor en la URL ni manda
  el password.
- **Sin copias en el cliente** (revisión WP2.9 M2): tras guardar, el form quita los passwords y sus
  confirmaciones de las `variables` de la mutación y la mutación sale de la caché de React Query
  (`gcTime: 0`).
- `confirm`: un segundo input que debe coincidir.
  - `confirm: true` o `{ label? }`: confirmación **solo de cliente**; su valor vive en el form bajo
    `<name>Confirmation` y nunca se envía.
  - `confirm: { name: 'passwordConfirmation', label? }` con esa clave **en el schema** (el `input` del
    resource, declarada en `virtual`, o el `form` de la action): se envía y el servidor la comprueba.
    Tras validar, si el password está en los datos la confirmación DEBE ser igual (si no, 422
    `Passwords do not match` en la clave de confirmación, junto con los demás errores); después la
    clave de confirmación se **quita** siempre: no llega a `virtual`, a los hooks, al handler ni a la base
    de datos. Si el password no está (ausente en un `PATCH`, o quitado por las reglas o la policy), la
    confirmación se descarta sin error.
  - La clave de confirmación no puede ser otro campo del form ni el propio `name` (arranque).
  - En un resource, si la clave de confirmación es una clave de `input`/`update` (confirmación de
    servidor) DEBE estar declarada en `virtual`; si no, `ResourceDefinitionError` (revisión WP2.9 M3:
    una columna real usada como confirmación dejaría de escribirse). Una clave fuera del schema es una
    confirmación solo de cliente. En una action no aplica: todo su `form` es virtual.
- El cliente comprueba la coincidencia antes de enviar con el mismo mensaje.

### 19.3 Scope de options por relación

Por defecto (§10.4, §11.2) las options de un `belongsTo` y la FK aceptada en una escritura usan el
`scope` del resource **destino**. El servidor del resource **padre** PUEDE declarar, por relación, un
scope propio:

```ts
defineResourceServer(sales, {
  relations: {
    rep: {
      // `where` de Prisma sobre el modelo destino (como `scope`), o `undefined` (sin restricción).
      scope: ({ user, operation, record }) => ({ role: { in: ['REP', 'ADMIN', 'SUPER_ADMIN'] } }),
      targetScope: 'replace', // 'and' (por defecto): además del scope del destino
    },
  },
});
```

- `scope(ctx)` recibe `{ user, resource, relation, operation, record?, execution }`: `operation` es
  `'options'` (endpoint de options), `'create'` o `'update'` (comprobación de la FK); `record` es el
  registro **guardado** del padre en `update` (no los valores nuevos del mismo `PATCH`). En `options`
  no hay `record` (el endpoint no sabe desde qué registro se pide, revisión WP2.9 N6): un scope que
  depende del registro del padre debe ser también válido sin él, o el picker del edit ofrecerá ids que
  el `PATCH` rechaza con 422. El endpoint tampoco distingue el picker de un form del desplegable de un
  filtro (los dos son `operation: 'options'`). El resultado pasa por `assertWhere` (falla cerrado como un
  `scope`, §11.2). Es código del servidor: el cliente no puede aportar ni cambiar nada (el query de
  options sigue siendo solo `search`/`ids`, cualquier otro parámetro → 400) y la respuesta sigue siendo
  `{ value, label }` del `titleAttribute` (los atributos de la whitelist de la relación).
- Conjunto **elegible** `P`: `targetScope: 'and'` → scope del destino (`operation: 'options'`, como
  hoy) AND scope de la relación; `'replace'` → solo el de la relación (el host del padre decide qué
  registros del destino se pueden elegir desde aquí, p. ej. "todo usuario que haya vendido" aunque el
  scope de `users` le muestre solo REPs). En los dos casos se excluyen los registros en la papelera
  (§18.2).
  - **Cuidado con `'replace'`** (revisión WP2.9 N1): descarta **todo** el scope del destino, también
    la condición de tenant o de pertenencia que ese scope impone. Un host multi-tenant DEBE repetirla
    en el scope de la relación (`{ AND: [{ tenantId: user.tenantId }, …] }`). Y con `'replace'` un
    scope que devuelve `undefined` ofrece **todos** los registros del modelo destino (activos).
- `?search=` (y la lista sin `search`) devuelve registros de `P`.
- **Escritura**: una FK de esa relación en `POST`/`PATCH` DEBE estar en `P`; si no — o si no existe —
  422 en ese campo con el **mismo** mensaje (`The selected <label> does not exist`), así que no es un
  oráculo de existencia. Se comprueba dentro de la transacción, después de 401 → 404 → 403 y con los
  demás errores de validación (§12.2). Se comprueba siempre que la FK esté en el cuerpo, aunque no
  cambie: un registro cuya FK guardada ya no es elegible se puede editar mientras no se reenvíe (el
  panel solo envía los campos modificados, §2).
- `?ids=` (etiquetas de valores ya guardados) resuelve los ids que estén en el scope del destino **o**
  en `P` (con papelera incluida, §18.2): con `'and'` es exactamente el comportamiento anterior; con
  `'replace'` también resuelve los elegibles fuera del scope del destino (el filtro "Rep" muestra el
  nombre de un ADMIN que vendió). Con `'replace'` puede etiquetar más que lo que devuelve `search`
  (registros del scope del destino que no son elegibles, y elegibles en la papelera), pero nunca algo
  que el usuario no pueda ver ya por otra vía: el scope del destino o el conjunto elegible (revisión
  WP2.9 N2).
- **Filtros de la lista del padre** sobre esa relación (`select` con `relation`, o el query builder
  sobre la FK): sus **opciones** salen del mismo endpoint (`P`); el **valor** del filtro solo pasa el
  codec del id (§5.1, §11.2: las lecturas por una relación aplican el scope del padre), así que filtrar
  por un id fuera de `P` solo estrecha filas que el usuario ya ve. Decisión: el scope de options no
  restringe los valores de filtro.
- Arranque: cada clave de `relations` DEBE ser una relación `belongsTo` del resource, con `scope`
  función y `targetScope` `'and'`/`'replace'`; cualquier otra clave → `ResourceDefinitionError`.
- Las actions no tienen `belongsTo` (§13.1): su handler valida las FKs de su `form` con `tx`.

## 20. Exportación CSV y tope de página configurable

Implementa: **WP2.10** (Fase 3.3, mitad de exportación, adelantada). Contratos: `protocol/export.ts` y
`protocol/csv.ts` de `@fila-ts/core` (query, nombre de fichero, codificador CSV), la ability `export`
(§12) y `ResourceServerOptions.export` / `FilaModuleOptions.export` de `@fila-ts/nest`
(`packages/nest/src/export/`).

### 20.1 Endpoint

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/:resource/export/csv` | 200 `text/csv; charset=utf-8`, en streaming (§20.5) |
| `HEAD` | `/:resource/export/csv` | 200 con las mismas cabeceras y sin cuerpo (§20.7) |

- **Ruta de dos segmentos** (como `options/:relation` y `uploads/:field`): un id es siempre **un**
  segmento (§8), así que `export/csv` no puede ocultar nunca `GET /:resource/:id`, con ningún codec
  (`stringId()` admite `export.csv` como id; `export/csv` no). Deja sitio a otros formatos.
- **Opt-in por resource**: solo existe si el servidor del resource declara `export`
  (`defineResourceServer(resource, { export: true | { … } })`) y tiene controlador generado. Si no,
  404 `not_found`, como un built-in que no aplica (§13.2).
- **Query**: exactamente los parámetros de la lista menos la paginación: `sort`, `search`, `filters`
  y `trashed` (§4, §6, §18.2), validados por `parseExportQuery(params, whitelist)`, que rechaza `page`
  y `perPage` (400 `invalid_query`, "un export no tiene páginas") y delega todo lo demás en
  `parseListQuery` con la whitelist del resource. Mismo parser, misma whitelist, mismo compilador:
  un parámetro desconocido, repetido o fuera de la whitelist → 400, igual que la lista.
  `serializeExportQuery` lo construye en el cliente (el orden y la normalización de §4).
- **Filas**: las de `GET /:resource` con el mismo query string, sin paginar: `scope` del resource
  llamado con **`operation: 'list'`** (el mismo valor que la lista, para que un `scope` que distingue
  operaciones no pueda dejar el export sin acotar), papelera según `trashed`, filtros y búsqueda
  compilados por el mismo compilador, y el mismo orden (`sort` o `defaultSort`, más `id asc` como
  desempate).

### 20.2 Orden y abilities

`getUser` (401) → resource sin `export` o sin controlador (404) → `viewAny` (403) → `export` (403) →
columnas permitidas (403 si no queda ninguna, §20.3) → query (400) → tope de filas (422, §20.6) → 200.

- **`export`** es una ability de resource (sin registro) nueva, con las reglas de §12.2: sin `policy`
  se permite (salvo `strictPolicies: true`); **con `policy` y sin regla `export`, se deniega** (fail
  closed). `before` la intercepta como cualquier otra (`check === 'export'`). Exportar exige
  `viewAny` **y** `export`.
- `GET /_me` incluye `export: boolean` en `ResourceAbilities` **solo** en los resources con export
  declarado (como `restoreAny` con soft deletes), calculado como `viewAny && export`. El cliente
  solo muestra el botón con `export === true` (no es optimista: un resource sin export no tiene
  ruta). Una regla `policy.export` en un resource sin export es un `ResourceDefinitionError`.
- El 404 de un resource sin export es el mismo que el de una ruta inexistente
  (`Cannot GET /api/admin/products/export/csv`), sin un mensaje propio.

### 20.3 Columnas

- Por defecto, las **columnas de la tabla** (`resource.table.columns`), en orden, con su etiqueta
  (`label` o `fieldLabel(field)`; las `money` añaden la moneda: `Total (EUR)`). `export.columns`
  las sustituye: `{ field, label?, values?, decimals?, format?, visible?, formulaGuard? }`.
- Un `field` es una clave del **schema del record** (`whitelist.select`) o `relación.campo` de un
  `belongsTo` declarado cuyo `campo` es una clave del schema del record del resource **destino**.
  Nada más: ni columnas de la base de datos fuera del schema, ni campos de input (los "virtuales"
  de escritura no existen en el record), ni rutas de más de un salto. Se comprueba al arrancar
  (`ResourceDefinitionError`). Igual que en la lista (§11.2), una ruta de relación aplica solo el
  scope del padre.
- **Acceso al destino**: una columna `relación.campo` cuyo `campo` **no** está en el
  `relation.select` del resource (lo que la lista ya devuelve de esa relación, normalmente el
  título) solo se incluye si el usuario tiene `viewAny` en el resource **destino** (su policy, con
  `before`; un destino sin policy lo permite, como su `GET`). Si no, la columna se **quita**, como una
  `visible` denegada: el resto del fichero es legítimo, así que no se responde 403 (salvo que no
  quede ninguna columna). Se evalúa una vez por petición y destino. El scope del destino no se
  aplica (como en la lista); una regla más fina va en `visible`.
- `visible(user)` es la regla de **lectura** por columna del export: solo `=== true` la incluye (un
  `undefined` o un valor *truthy* que no sea `true` la quita); si
  lanza, aborta la petición (como una regla de policy). Las columnas denegadas no aparecen ni en la
  cabecera ni en las filas. Si no queda ninguna → 403. (`policy.fields` decide quién **escribe** un
  campo, no quién lo lee: la lista ya devuelve todo el schema del record a quien tiene `viewAny`.)
- **Sin N+1**: cada lote es un único `findMany` con el `select` del record más un `select` anidado
  por relación (los atributos de las columnas `relación.campo` se añaden al `select` de esa relación
  solo para el export), es decir, un `JOIN`/subconsulta por lote, nunca una consulta por fila.

### 20.4 Formato

Cada celda sale del valor **serializado** del record (§2) y del tipo de la columna en la metadata:

| Tipo | Celda |
|---|---|
| `null`, ausente, relación sin registro | vacía |
| `String`, id | el texto tal cual |
| `Int`, `Float` | `String(n)` (sin separador de miles, punto decimal; un `Float` enorme o diminuto puede salir con exponente, `1e+21`) |
| `Decimal`, `BigInt` | el string canónico de §2 (`"49.9"`); con `decimals: n`, redondeo decimal exacto (mitad lejos de cero) a `n` cifras, sin pasar por `number` |
| columna `money` de la tabla | como `Decimal` con las cifras de la moneda (`Intl`: EUR 2, JPY 0), sin símbolo ni separadores |
| `Boolean` | `true` / `false` (o `export.booleans: ['Sí', 'No']`) |
| `DateTime` | ISO 8601 UTC (`2026-12-07T10:30:00.000Z`) |
| `DateTime @db.Date` | `YYYY-MM-DD` |
| enum | el valor crudo; con `values: 'label'`, la etiqueta (`labels` de la columna `badge` o `fieldLabel(valor)`) |
| `Json`, listas | `JSON.stringify` |

- `format(value, record)` sustituye la tabla anterior para su columna; recibe el valor serializado y
  el record (con sus relaciones) y devuelve `string | number | boolean | null | undefined`.
- **RFC 4180**: separador `,`; una celda con `"`, `,`, CR o LF va entre comillas dobles y sus `"` se
  duplican; cada fila (también la cabecera y la última) termina en **CRLF**.
- **Cabecera**: una fila con las etiquetas de las columnas (codificadas igual que las celdas).
- **BOM UTF-8** (`﻿`) al principio: **activado por defecto** (Excel no detecta UTF-8 sin él);
  `bom: false` en el módulo o en el resource lo quita.
- **Inyección de fórmulas** (OWASP *CSV Injection*): una celda (cabecera incluida) que empieza por
  `=`, `+`, `-`, `@`, sus formas de ancho completo (`＝`, `＋`, `－`, `＠`, que algunas hojas
  convierten a ASCII al teclear), tabulador (`\t`) o CR (`\r`) se prefija con `'`, **salvo** que la
  celda entera sea un número decimal literal (`/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/`): un
  literal numérico no puede contener una fórmula ni una llamada DDE, y así los negativos siguen
  siendo números en la hoja (`-12.5`), vengan de una columna numérica o de texto. Se aplica a la
  salida de `format` también. Después se aplica el entrecomillado RFC 4180.
- **La `'` se ve**: es el prefijo de texto de Excel al **teclear**, pero al abrir un CSV Excel,
  LibreOffice y Numbers la muestran como parte del valor (`'+1 801 555 0100`). Es el precio de no
  evaluar nunca la celda. Una columna puede renunciar a la protección con `formulaGuard: false`
  (sus celdas solo se entrecomillan): **solo** para valores validados al escribir que no pueden
  empezar una fórmula (un teléfono E.164 comprobado por el schema de input), porque una celda como
  `=HYPERLINK(…)` se evaluará en la hoja de quien abra el fichero. La cabecera siempre se protege.
  Los espacios (o los de ancho cero) antes de `=` no se neutralizan: las hojas habituales no
  evalúan esa celda.

### 20.5 Streaming

- **Lotes por keyset**: `findMany` con `take: batchSize` (por defecto 500) sobre el orden de §20.1
  y, desde el segundo lote, la condición "estrictamente después de la última fila" sobre todas las
  claves de orden con el desempate por `id`. Respeta la semántica de `NULL` de §4 (al final en
  `asc`, al principio en `desc`; una relación ausente cuenta como `NULL`). Los booleanos se comparan
  con `false < true` y los enums por su orden **en Postgres** (`pg_enum.enumsortorder`, el del
  `ORDER BY`), porque Prisma no tiene `gt`/`lt` para ellos. Los strings se comparan con la collation
  de la base de datos (la misma del `ORDER BY`).
- **Claves verificadas contra el catálogo**: el keyset solo es exacto si el cursor es el valor
  guardado y la comparación es la del `ORDER BY`. Para cada clave que el schema de Prisma no
  garantiza el servidor consulta una vez por proceso y columna `information_schema.columns` (y
  `pg_enum`): un enum cuyas etiquetas son las del schema usa el orden de Postgres; un `DateTime` debe
  tener precisión ≤ 3 (un `Date` de JS guarda milisegundos; `date` siempre vale) y un `Float` debe
  ser `double precision`. Si una clave no cumple (un `timestamptz` de microsegundos, un enum con
  `@map`, un `real`) o el catálogo no se puede leer, ese export usa **lotes por `OFFSET`** (`skip`),
  que siguen al `ORDER BY` sea cual sea el valor, y se escribe un aviso en el log una vez por
  motivo. Un fallo al leer el catálogo no se recuerda: el siguiente export vuelve a preguntar.
- **Sin snapshot**: cada lote es una sentencia (no se mantiene una transacción ni una conexión
  mientras un cliente lento descarga). Una fila que cambia su clave de orden durante el export, o
  (con `OFFSET`) una inserción o un borrado anterior a la posición, puede hacer que una fila salga
  dos veces o ninguna. Dos comprobaciones convierten eso en un export **fallido** en lugar de un
  fichero incorrecto: un lote que repite un `id` del lote anterior, y un total de filas enviadas
  distinto del `count` inicial que un segundo `count` al final no confirma. Ambas abortan la
  respuesta (§20.5, auditoría `failed`). No detectan todo (una fila que se mueve y otra que se
  inserta se compensan); el desempate por `id` garantiza que el bucle termina y el tope de §20.6
  que nunca se envían más de `maxRows` filas.
- **Backpressure**: el siguiente lote solo se pide cuando el socket ha aceptado el anterior (un
  `Readable` en modo bytes sobre un generador, conectado con `pipeline` a la respuesta): con un
  cliente parado, el servidor deja de consultar.
- **Desconexión**: si el cliente cierra la conexión, `pipeline` destruye el stream, el generador
  termina (`finally`) y no se lanza ninguna consulta más; la auditoría recibe `aborted`.
- **Error con las cabeceras ya enviadas** (la base de datos falla, una columna `format` lanza, la
  auditoría de `completed` lanza, o aparecen más filas que el tope): la respuesta se **aborta**
  destruyendo el socket, sin el chunk final de `Transfer-Encoding: chunked`. El cliente ve un error
  de red (fetch rechaza al leer el cuerpo; el navegador marca la descarga como fallida), nunca un
  fichero truncado con un 200 limpio. El error se registra en el log de Nest y la auditoría recibe
  `failed`. Un error **antes** de la primera fila sigue siendo una respuesta JSON de §9, salvo en
  una petición navegada (§20.9).

### 20.6 Tope de filas

- `maxRows`: `FilaModuleOptions.export.maxRows` (por defecto **10 000**) y, por resource,
  `export.maxRows`; entero entre 1 y `MAX_EXPORT_ROWS` (1 000 000).
- **Se rechaza por adelantado**, no se trunca: antes de enviar nada el servidor cuenta las filas
  (el `count` de la lista) y, si superan el tope, responde **422 `export_too_large`** con un mensaje
  que dice cuántas hay y cuál es el tope, y las cabeceras `X-Fila-Export-Rows` y
  `X-Fila-Export-Limit`. Truncar produciría un fichero que parece completo y no lo es.
- Si durante el streaming aparecen más filas que el tope (inserciones entre el `count` y los
  lotes), la respuesta se aborta (§20.5): nunca se envía un fichero de más de `maxRows` filas.
- **Sin límite de concurrencia**: el módulo no limita cuántos exports corren a la vez por usuario o
  proceso (cada uno usa una conexión por lote, no una por export). El *throttling* es del host
  (`@nestjs/throttler` sobre la ruta, un proxy). Cada `HEAD` hace el `count` completo sin auditoría,
  así que el modo `navigate` cuenta dos veces por descarga.

### 20.7 Cabeceras y `HEAD`

- `Content-Type: text/csv; charset=utf-8`, `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, `X-Fila-Export-Rows` (filas contadas al empezar) y
  `Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<pct>` (RFC 6266 + RFC 5987).
- Nombre: `<base>-<YYYY-MM-DD>T<HH-mm-ss>Z.csv` en UTC (`orders-2026-12-07T10-30-00Z.csv`), con
  `base` = `export.filename` o el nombre del resource. `filename` lleva solo ASCII seguro
  (`[A-Za-z0-9._-]`, el resto `_`); `filename*` lleva el nombre completo en UTF-8 codificado
  (`exportFilename`, `contentDisposition` de core).
- `HEAD` ejecuta **todas** las comprobaciones del `GET` (401 → 404 → 403 → 400 → 422, incluido el
  `count`) y responde con las cabeceras, sin cuerpo y sin auditoría. El cliente lo usa como
  comprobación previa antes de navegar a la URL (§20.9). Un host con CORS DEBE exponer
  `Content-Disposition`, `X-Fila-Export-Rows` y `X-Fila-Export-Limit` (`exposedHeaders`).

### 20.8 Auditoría

`FilaModuleOptions.export.onExport(event)` recibe `{ user, resource, query, columns, rows,
outcome, error?, execution }`: `query` es el `ParsedListQuery` validado (`sort`, `search`,
`filters`, `trashed`), `columns` los paths exportados (tras `visible`) y `rows` las filas enviadas.
`outcome`:
- `completed`: se llama **antes** de cerrar la respuesta; si lanza, la respuesta se aborta (§20.5),
  así un host que exige auditoría nunca entrega un fichero completo sin su registro;
- `too_large` (el 422 de §20.6), `aborted` (el cliente se fue) y `failed` (error tras las
  cabeceras, incluidas las comprobaciones de consistencia de §20.5): sus errores se registran en el
  log y no cambian la respuesta.
Cada export recibe **un único** resultado: si el cliente se va después de auditado `completed`, no se
añade `aborted`.
`HEAD` y las respuestas 401/403/404/400 no llaman a la auditoría.

### 20.9 Cliente

- `FilaDataProvider.exportCsv({ resource, filters, sorters })` construye el query con `toListQuery`
  (el mismo `$search`, `$trashed` y saneado que `getList`) y `serializeExportQuery`. Modo
  (`dataProviderOptions.exportMode`):
  - `navigate` (por defecto si el data provider no tiene `headers` ni `fetch` propios: la sesión va
    en cookies): `HEAD` con las credenciales del data provider; si responde 200, el panel navega a
    la URL del `GET` con un `<a>` (misma pestaña; `Content-Disposition: attachment` hace que el
    navegador descargue sin salir de la página). El fichero va del socket al disco sin pasar por la
    memoria de la página. Solo lleva cookies: una navegación no puede añadir cabeceras. Un `HEAD`
    fallido **es** el error, sin una segunda petición (un `GET` podría pasar donde el `HEAD` falló y
    descargar el fichero entero solo para leer un error): el 422 se redacta como el del servidor con
    `X-Fila-Export-Rows`/`-Limit`, y el resto con mensajes por estado (400, 401, 403, 404, 5xx). Un
    servidor o proxy sin `HEAD` (405/501) pasa directamente a la descarga.
  - **Errores del `GET` navegado**: si el `GET` falla antes de la primera fila (entraron filas y ya
    supera el tope, la base de datos falla, el usuario perdió el permiso), un JSON reemplazaría el
    panel. Con `Sec-Fetch-Mode: navigate` el servidor responde **200** `text/plain` con
    `Content-Disposition: attachment; filename="<base>-export-error.txt"`, el mensaje del error en el
    cuerpo y `X-Fila-Export-Error: <estado> <code>` (`422 export_too_large`); el navegador descarga
    ese fichero y la pestaña se queda en el panel (verificado en Chrome y en WebKit/iPad). Es 200
    porque Chrome no descarga un `attachment` con un estado de error: sustituye la pestaña por su
    página "No se puede acceder a este sitio". Se descartó un `<iframe>` oculto: la página no puede
    leer el error de un iframe de otro origen (la API), así que no sabría qué mostrar, y la misma
    pestaña con un `attachment` es el camino que ya funciona en Safari de iPad. Los errores que el host lanza antes de
    llegar a `FilaModule` (un guard global, un proxy) quedan fuera; las peticiones de script
    (`fetch`, el `HEAD`) siguen recibiendo el JSON de §9.
  - `fetch` (por defecto con `headers` o `fetch` propios, p. ej. un bearer token): `GET` con las
    cabeceras y credenciales del data provider, el cuerpo completo en un `Blob` (acotado por
    `maxRows`) y un `<a download>` sobre una URL `blob:` que se revoca un minuto después (Safari
    cancela la descarga si se revoca antes).
  Ninguno de los dos usa `window.open` (Safari en iPad bloquea los popups abiertos tras un `await`).
  `exportCsv` rechaza fuera de un navegador (`invalid_request`); `exportCsvUrl(params)` da la URL
  del export para otros usos, y `canExportCsv(provider)` dice si un data provider lo implementa.
- El botón **Export CSV** de la cabecera de la lista (`ResourceTable`, `ExportCsvButton`) usa los
  filtros, la búsqueda, el query builder, el orden y la papelera **actuales** de la tabla (todas las
  páginas), solo aparece con `_me` `export: true` (no es optimista: un resource sin export daría
  404) y con un data provider que implementa `exportCsv`, se deshabilita mientras dura la petición y
  notifica el resultado o el error (p. ej. el 422 del tope, con su mensaje). Aparece también en una
  tabla de solo lectura (exportar no escribe), pero no en las tablas embebidas de un relation
  manager (listan otro endpoint).

### 20.10 Tope de página configurable

- `MAX_PER_PAGE` (100) pasa a ser el tope **por defecto**. Se configura por módulo/panel
  (`FilaModuleExtras.maxPerPage`; en el cliente `FilaPanel maxPerPage`, o `maxPerPage` de
  `createFilaDataProvider` si se usa sin `FilaPanel`) y por
  resource (`table.maxPerPage`, que gana), siempre entre 1 y **`HARD_MAX_PER_PAGE` (1 000)**: una
  página se serializa entera en memoria (con `$abilities` por fila, §12.4) y la UI la pinta entera;
  1 000 filas son unos cientos de KB de JSON. El `OFFSET` máximo es `MAX_PAGE × perPage` (100 M
  filas con 1 000): acotado solo nominalmente, una página profunda es cara con cualquier tope. Para
  más filas está el export (§20).
- El servidor rechaza `perPage` por encima del tope efectivo del resource con el 400 de siempre
  (`whitelist.perPage.max`, que `parseListQuery` aplica). `perPageOptions` y `defaultPerPage` DEBEN
  caber en el tope efectivo (`ResourceDefinitionError` al arrancar el módulo, y el mismo error en el
  cliente al derivar la whitelist del panel); el cliente acota el `perPage` de la URL, el de las
  listas sin paginar y el de `getMany` (cuyos trozos de ids nunca superan una página) al mismo tope.
- **Los bulk siguen a la página**: `MAX_BULK_IDS`/`MAX_ACTION_IDS` (100) son el tope por defecto, y el
  tope efectivo de ids de `POST /bulk/delete` y de una action bulk es el tope de página efectivo del
  resource (una selección es como mucho una página, §10.3). Quien sube el tope de página debe
  dimensionar `transaction.timeout`: un bulk corre en una sola transacción.
- El tope del cliente DEBE coincidir con el del servidor: el resource compartido lleva su
  `table.maxPerPage`; el valor por módulo se pasa igual a `FilaModule` y a `FilaPanel`.
