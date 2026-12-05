# Revisión WP1.3c · Endurecimiento del data provider

- **Alcance**: `origin/main...review/wp1.3c` (base `origin/wp/1.3c-data-hardening` en `aac4385`):
  `2967d72` (acotado de listas, relation options, provider), `f4c7101` (tests MSW), `aac4385` (docs).
  Archivos: `packages/react/src/data/**`, `packages/react/{README.md,package.json}`, `src/index.ts`,
  `pnpm-lock.yaml` y la "Desviación WP1.3c" de `docs/WORKPLAN.md`.
- **Revisor**: revisor nuevo de otra familia (Claude Opus), que no implementó WP1.3c (lo hizo Gemini).
  Fecha: 2026-12-04.
- **Veredicto**: **merge**. No hay B. El I1 puede ir en WP1.6 (o en WP1.2 si se resuelve en el servidor);
  los N son opcionales.

## 1. Qué ejecuté

| Qué | Resultado |
|---|---|
| `pnpm i` (sin `.env` en el checkout principal; creé `apps/example-api/.env` local apuntando a `fila_test_wp13crev`, puertos 4140/3140) | ✅ lockfile al día, supply-chain OK |
| `CREATE DATABASE fila_test_wp13crev` + `prisma migrate deploy` en :54320 | ✅ (no se tocó `fila_dev`; sin `migrate reset`) |
| `pnpm turbo build typecheck lint test --force` | ✅ 25/25 tareas. Tests: core 452, nest 242, react 153, example-api 73, example-resources 26, example-web 11 |
| `pnpm --filter @fila-ts/example-api test:e2e` (contra `fila_test_wp13crev`) | ✅ 32 tests |
| Playwright con un `playwright.lane.config.ts` local, sin commitear (API :4140, web :3140, `NEXT_DIST_DIR=.next-e2e-wp13crev`) | ✅ 17 tests |
| Lectura del chunk de producción de Next (`.next-e2e-wp13crev/static/chunks/*`) | `process.env?.NODE_ENV === 'development'` se reemplaza y se pliega (`validateQueries??(void 0!==…&&!1)`): el default de `validateQueries` funciona con el encadenamiento opcional |
| `zod` 4: `z.string().max(255)` con 255 y 256 emojis | ✅ 255 emojis (510 unidades UTF-16) pasan, 256 no: `.max()` cuenta code points, como dice la desviación |
| Probe temporal (vitest, borrado antes del commit) | Hallazgos I1, N1–N5 (§2) |
| Lectura de `msw@3.0.8` (`onUnhandledFrame`) | ✅ es la opción de MSW 3; una petición sin handler hace fallar el test |
| `dist/` de `@fila-ts/react` y `files`/`publishConfig` | ✅ sin `msw` ni tests en `dist`; `files` excluye `*.test.*` (incluye `*.msw.test.ts` y `*.property.test.ts`) |

Al terminar borré el probe, `.next-e2e-wp13crev` y el config de Playwright de la lane, y revertí el
`tsconfig.json` que reescribe `next build`.

## 2. Hallazgos

### I1 · `relationOptionsParams` no acota `search` a `MAX_SEARCH_TERMS`

- **Dónde**: `packages/react/src/data/relation-options.ts:76-78`.
- **Causa**: §10.4 dice que `?search=` tiene la "misma semántica que §6", y §6 parte el texto en
  palabras y responde 400 si hay más de `MAX_SEARCH_TERMS` (8). `relationOptionsParams` quita NUL y acota
  la longitud (lo que pedía I4), pero no el número de términos. `boundSearch` sí lo hace en `getList`.
- **Escenario** (probe): `relationOptionsParams({ resource: 'orders', relation: 'customer', search:
  'w0 w1 … w19' })` envía las 20 palabras. Si WP1.2 implementa §10.4 tal como está escrito, al pegar una
  frase de 9 palabras o más en el combobox de WP1.6 se recibe un 400 en lugar de opciones. Es el mismo
  tipo de fallo que cerró I3 en `getList`.
- **Arreglo**: elegir una de estas dos:
  - En el cliente, recortar a `MAX_SEARCH_TERMS` con `splitSearchTerms` (los primeros ganan). Hace falta
    saber el `splitSearchTerms` del resource destino: se puede aceptar un `splitTerms` opcional (por
    defecto `true`, como `boundSearch` sin `resources`) o resolverlo en WP1.6 con la definición del
    resource.
  - O fijar en el protocolo que el endpoint de options no da 400 por términos, sino que recorta.
  En cualquier caso, añadir un test con 9 palabras que pase el parser de options de WP1.2.

### N1 · Las condiciones sin `field` se descartan en silencio también en `custom`

`list-query.ts:234-241` y `data-provider.ts:414-416`. Para `getList` el descarte es razonable (la entrada
viene de una URL que se puede manipular) y está documentado. En cambio, `custom` usa el mismo `toFilters`.
Ahí los filtros vienen del código, y `custom` es la vía de las acciones futuras sobre un conjunto filtrado.
Una condición sin `field` dentro de un `and` desaparece y amplía el conjunto afectado por una mutación, sin
error en producción (`validateQueries` está apagado y `custom` no avisa nunca). La revisión WP1.3 (I3)
proponía lanzar `invalid_request`. **Arreglo**: en `custom`, lanzar `invalid_request` ante una condición
sin `field` (por ejemplo, con una opción `strict` en `toFilters`) y mantener el descarte en `getList`.

### N2 · `custom` envía `$search` dentro de `filters`

`data-provider.ts:414-416`. `custom({ filters: [{ field: '$search', … }] })` produce
`filters=[{"field":"$search",…}]` (probe), y §6 dice que eso es un 400. `getList` lo extrae con
`extractSearchFilter`, `custom` no. **Arreglo**: en `custom`, aplicar `extractSearchFilter` y enviar
`search=`, o rechazarlo con `invalid_request`.

### N3 · Los avisos "una sola vez" no son únicos y su número no tiene límite

`data-provider.ts:134-141` y `list-query.ts:160,167`. Hay dos problemas:
- El `Set` `warned` es de cada instancia del provider. Con `dataProviderOptions={{ headers: () => … }}`
  inline, `FilaPanel` crea un provider en cada render (N10 de WP1.3), así que cada render vuelve a avisar.
  En el probe, 3 instancias dieron 3 avisos iguales.
- Las claves incluyen el nombre del campo, que llega de la URL (`sort-invalid:${field}`,
  `sort-not-allowed:${field}`). 200 campos distintos en la URL dieron 200 avisos y 200 entradas del `Set`.
Solo pasa en dev, pero `validateQueries` ahora está activado por defecto en dev. **Arreglo**: claves por
categoría (el campo va en el mensaje, no en la clave) o un tope de entradas; y resolver N10 (`useLatest`
para las funciones), con lo que el dedupe sobrevive entre renders.

### N4 · `getMany` y `relationOptionsParams` envían ids que el codec rechaza

- `data-provider.ts:291-311`: con `resources`, `getMany` ya ejecuta `codec.filterSchema.safeParse` en
  `keyOf`, pero envía igualmente los ids que no pasan. En el probe, `getMany({ ids: [1, 'abc', 2 ** 40] })`
  da una URL que `parseListQuery` rechaza en `filters.0.value.1` y `.2`. Un solo id basura (una FK
  antigua en una columna de `useMany`) hace fallar con 400 todo el trozo de 100 ids, y la columna entera
  se queda sin etiquetas. **Arreglo**: si hay codec, descartar antes de trocear los ids que no lo pasan
  (no pueden existir).
- `relation-options.ts:73`: `ids: ['', 1]` da `?ids=,1`, que es un 400. Lo mismo pasa con un id string que
  contiene `,`, cuya codificación ya está pendiente (I5 de WP1.0). **Arreglo**: rechazar los ids vacíos
  con `invalid_request`.

### N5 · Aserciones débiles en dos tests

- `list-query.property.test.ts:299`: `expect(firstCount).toBeGreaterThanOrEqual(3)` no fija qué avisos
  salen: si se pierde uno o sale uno de más, el test no lo nota. Conviene comprobar el conjunto exacto
  de claves. (El NUL se quita dos veces, en `toListQuery:82-94` y en `sanitizeSearchText`; la segunda
  ya no hace nada.)
- El generador del property test solo crea filtros sobre campos de la whitelist y con valores bien
  tipados. Es coherente con el alcance de I3: el provider no valida campos de filtro ni valores, y
  `validateQueries` los avisa. Aun así, la frase "toda URL generada pasa `parseListQuery`" de la
  desviación se puede leer como más amplia de lo que es. Conviene precisarlo en el comentario del test.

## 3. Cumplimiento de los arrastres de WP1.3

| Arrastre | Estado |
|---|---|
| **I3** · `sort` ≤ `MAX_SORTERS` | ✅ `toSort` acota siempre (también sin `resources` y en `custom`); los primeros ganan |
| **I3** · campos no ordenables | ✅ con `resources`, `sortableFieldsOf` = columnas `sortable` + `defaultSort`, igual que `deriveWhitelist` (`whitelist.ts:182-194`) y §3 |
| **I3** · NUL en `$search` | ✅ eliminado y avisado |
| **I3** · `$search` en un resource sin búsqueda | ✅ omitido (solo con `resources`; sin ellos sigue el 400, documentado) |
| **I3** · condición sin `field` | ✅ en `getList` (se descarta, no lanza: desviación documentada; ver N1 para `custom`). `$search` anidado se descarta (§6) |
| **I3** · test "entradas hostiles → `parseListQuery` OK" | ✅ 250 casos con semilla sobre 3 resources (relación, `splitSearchTerms: false`, sin búsqueda), incluidos `__proto__`, `a,b`, NaN, ±∞ y páginas fuera de rango |
| **I4** · `ids: []` no pide nada | ✅ `relationOptionsParams` devuelve `null`; el tipo obliga al caller a tratarlo. El snippet de `useCustom` (`config.query`, `queryOptions.enabled`) se comprueba en tipos con `UseCustomProps` de Refine 5 |
| **I4** · `search` ≤ `MAX_STRING_LENGTH` | ✅ en code points, sin NUL. Falta el tope de términos (I1) |
| **I5** · MSW por método | ✅ `getList`, `getOne`, `getMany`, `create`, `update`, `deleteOne`, `deleteMany`, `custom`, options, y errores 400/401/403/404/409/422/500/502 HTML, red, abort y stream cortado, todo con el `fetch` global real |
| **I5** · `<Refine>` montado / contrato contra `FilaModule` | ⏳ aplazado a WP1.5/WP1.6 y WP1.2, anotado en WORKPLAN. Sigue abierto: el arreglo de B1 solo lo cubren unit tests con la forma de `qs` (`data-provider.test.ts:613`) y el test MSW de `custom`; no hay e2e con `?headers[…]` |
| **N1** `headers()` que lanza | ✅ `network`; conserva `FilaHttpError` y `AbortError` |
| **N2** concurrencia de `getMany` | ✅ 4 en paralelo (medido en MSW); en el probe, ante un 4xx los workers paran tras su petición en curso (4 llamadas, no 20) |
| **N3** `.`/`..`/`''` | ✅ en `resourceUrl` y en `relationOptionsParams` |
| **N4** `GET`/`HEAD` con cuerpo | ✅ `invalid_request` antes de `fetch` (el test MSW lo prueba: si llegara a `fetch`, undici daría `network`) |
| **N5** fallo al leer el cuerpo | ✅ 2xx → `network`; no 2xx → conserva el status |
| **N6** ids canónicos en `getMany` | ✅ `filterSchema` en `uniqueIds` y al reordenar (UUID en mayúsculas → minúsculas) |
| **N7** búsqueda partida sin `resources` | ✅ documentado (JSDoc + README) |
| **N9** `count` de `deleteMany` | ✅ `{ data, count }`, tipo `FilaDeleteManyResponse`; `FilaDataProvider` sigue siendo asignable a `DataProvider` (typecheck de `fila-panel.tsx`) |
| N8, N10, N11, N12 | Fuera de `src/data/**`, siguen abiertos según WORKPLAN |

## 4. Verificado y correcto

- **Protocolo**:
  - el orden de los parámetros sigue siendo el de `serializeListQuery`;
  - `search` se recorta a `MAX_STRING_LENGTH` code points, lo mismo que mide `protocolString()`, sin
    partir pares surrogate;
  - el reparto en términos usa el `splitSearchTerms` de core, que quita repetidos sin distinguir
    mayúsculas, igual que el servidor;
  - `extractSearchFilter` sigue siendo la única vía de `$search` en `getList`;
  - los operadores que no son del protocolo siguen lanzando `invalid_request`;
  - los grupos `and`/`or` conservan `key` solo si es string.
- **Errores**: los cuerpos del protocolo con 404, 409 y 422 (con `_form`) se reenvían tal cual, y
  `getFormErrors` separa los de campo de los del formulario. Un 502 HTML da un mensaje genérico sin
  filtrar el cuerpo ("Upstream 10.0.0.5" no aparece).
- **B1 sigue cerrado**: `request` no lee `meta.headers`. `custom` solo toma `params.headers`, que Refine
  saca de las props del hook. Comprobado en el test MSW con `meta.headers.authorization`.
- **SSR / `cacheComponents`**: ningún efecto a nivel de módulo. `isDevEnvironment()` se evalúa al crear el
  provider, con `typeof process` protegido, y Next lo pliega en el bundle cliente. `msw` es solo
  devDependency.
- **Exports**:
  - nuevos exports: `FilaDeleteManyResponse`, `GET_MANY_MAX_CONCURRENCY`, `ListQueryWarning` y
    `RelationOptionsParams`;
  - `toSort`/`toFilters` con opciones, `truncateCodePoints` y `sanitizeSearchText` no salen del índice;
  - el cambio de tipo de retorno de `relationOptionsParams` (`| null`) no afecta a nadie del repo, porque
    todavía no hay llamadores;
  - `publishConfig` no cambia.
- **README**: la tabla de métodos, las opciones, la sección de relation options y el snippet de
  `useCustom` corresponden al código.

## 5. Qué hacer antes del merge

Nada bloqueante. Recomendado:
1. I1: decidir en WP1.2 si options recorta los términos o da 400, y aplicarlo en
   `relationOptionsParams` (WP1.6 como tarde).
2. N1 y N4 son pocas líneas y se pueden hacer aquí o en WP1.5/WP1.6.
3. Mantener abierto en WORKPLAN el arrastre I5 (`<Refine>` montado + e2e de B1 con `?headers[…]`) para
   WP1.5/WP1.6.
