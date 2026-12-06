# fila-ts — Protocolo admin (v0)

> Especificación **normativa** del protocolo HTTP entre el data provider (`@fila-ts/react`) y los endpoints
> generados (`@fila-ts/nest`). La implementan `@fila-ts/core` (tipos, parser, límites, errores, ids), WP1.1
> (compilador a Prisma), WP1.2 (`FilaModule`) y WP1.3 (data provider). Si el código y este documento no
> coinciden, es un bug de uno de los dos: se corrige el que esté mal y se añade un test.
>
> "DEBE", "NO DEBE" y "PUEDE" tienen el sentido de RFC 2119. Fecha: 2026-12-04 (WP1.0).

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

Fuera de Fase 1: `POST /:resource/bulk/:action`, `POST /:resource/:id/actions/:action`, `GET /_search`,
`GET /_me` (PLAN §4).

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
- Un campo es **filtrable** si algún filtro de `table.filters` lo usa; entonces admite *todos* los
  operadores de su tipo (§5.5), más `null`/`nnull` si es nullable. El tipo de filtro (select, ternary…) es
  UI: no restringe operadores.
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
| `perPage` | Entero canónico entre 1 y `MAX_PER_PAGE`. Cualquier valor del rango vale (las `perPageOptions` son solo UI) | `table.defaultPerPage` |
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
| `MAX_PER_PAGE` | 100 | `perPage` |
| `MAX_PAGE` | 100 000 | `page` (acota el `OFFSET`) |
| `MAX_SORTERS` | 3 | Claves de `sort` |
| `MAX_FILTERS` | 50 | Nodos de `filters` |
| `MAX_FILTER_DEPTH` | 3 | Anidamiento de `filters` |
| `MAX_IN_VALUES` | 100 | Valores de `in`/`nin`, e `ids` de `options/:relation` |
| `MAX_BULK_IDS` | `MAX_PER_PAGE` | `ids` de un bulk |
| `MAX_STRING_LENGTH` | 255 | Valores string de filtros y `search` |
| `MAX_SEARCH_TERMS` | 8 | Palabras de `search` |
| `MAX_FILTERS_PARAM_LENGTH` | 10 000 | Caracteres del parámetro `filters` (antes de parsearlo) |
| `MAX_OPTIONS` | 50 | Opciones por petición de `options/:relation?search=` (con `ids` el límite es `MAX_IN_VALUES`) |
| `MAX_ID_LENGTH` | 255 | Ids `string` |
| `INT32_MIN`/`INT32_MAX` | ±2³¹ | Ids `int` y números `int` |
| `MIN_DATE`/`MAX_DATE` | `0001-01-01`/`9999-12-31` | Fechas y date-times |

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
- Las opciones del selector de tamaño salen de `whitelist.perPage.options` (todas ≤ `MAX_PER_PAGE`).

### 10.2 getMany

`getMany(ids)` es una lista con `filters=[{"field":"id","operator":"in","value":[…]}]` y
`perPage=MAX_PER_PAGE`; como mucho `MAX_IN_VALUES` ids por petición (el provider trocea si hay más). El
orden de la respuesta no está garantizado; el cliente reordena por id.

### 10.3 Bulk delete

- `POST /:resource/bulk/delete` con `{ ids }`: `bulkRequestSchema(codec)` exige un objeto estricto con
  1…`MAX_BULK_IDS` ids válidos para el codec (sin coerción) y quita repetidos.
- Borra los registros de esos ids que estén dentro del `scope`, ejecutando `beforeDelete`/`afterDelete`
  por registro, todo en una transacción. Responde `{ count }` con los que se borraron de verdad (los ids
  inexistentes o fuera del scope no cuentan ni son error).
- La selección es por página y se resetea al cambiar el query (I5): `MAX_BULK_IDS = MAX_PER_PAGE`.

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
  en el módulo.
- **Una clave foránea solo se escribe a través de un `belongsTo` declarado** (estructural, Gate F1 I1): con
  metadata, una clave de `input`/`update` que sea la FK de una relación del modelo sin `belongsTo` que la
  declare es un `ResourceDefinitionError` al arrancar ("declare `belongsTo` o quítela del input"). Así toda
  FK aceptada en una escritura pasa por la comprobación del scope del destino (arriba).
- `undefined` = sin restricción. Si lanza, la petición se aborta.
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
páginas de Filament). Se ejecutan dentro de la transacción de la escritura, después de validar. Los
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
