# Revisión WP1.5 · `ResourceTable`

- **Alcance**: `origin/main...origin/wp/1.5-resource-table` (`8637e4d..c507689`, 19 archivos, +3247 / −12):
  `packages/react/src/table/**` (`ResourceTable`, `useResourceTable`, `table-query`, `filters`, `format`,
  `column-cell`, `table-toolbar`, `table-pagination`, `delete-actions`, `relation-options`,
  `use-debounced-input` y tests), registro como vista `list` por defecto en `panel/default-views.ts`,
  exports en `packages/react/src/index.ts`, `apps/example-web/e2e/resource-table.spec.ts`, actualización de
  `apps/example-web/e2e/panel.spec.ts`, `packages/react/README.md` y `docs/WORKPLAN.md`.
- **Revisor**: revisor adversarial nuevo de otra familia de modelos (Gemini; implementación hecha por
  Claude). Fecha: 2026-12-05.
- **Veredicto**: **merge tras arreglar I1–I6 e I8** (I7 recomendado antes de WP1.7 o tablas densas). No hay
  bloqueantes (**B**) en el flujo principal: el estado en URL en formato del protocolo, el acotado de
  `perPage` (WP1.3 I2), el reset de selección (F0 I5), la separación error ≠ vacío (F0 I6), `null`/`nnull`,
  `DateOnly` en `dateRange`, la protección contra respuestas fuera de orden (`AbortSignal` + React Query),
  el bulk delete con `count` real y 409, y el build/exports sin `any` funcionan bien y pasan toda la suite.
  Sin embargo, los probes adversariales sacaron ocho problemas reales (**I1–I8**): un crash por bucle
  infinito en `RelationFilter` (`setState` durante el render), un 400 en vivo al pegar >255 caracteres en
  filtros `text` más divergencia URL↔API en búsqueda, un crash `TypeError` por lookup en prototipo en
  badges, una carrera en `useDebouncedInput` que resucita búsquedas tras pulsar Reset, un tercer clic muerto
  en columnas con `defaultSort: desc`, fuga de parámetros de otra ruta en `useResourceTable`, sobrecarga de
  100 diálogos/hooks por página y una violación WCAG 2.1 A (`label-content-name-mismatch`) + `locale`
  ignorado en `DateRangePicker`.

## 1. Verificación ejecutada

BD aislada `fila_test_wp15rev` en Postgres nativo `:5432` (sin `migrate reset`, sin tocar `fila_dev` ni
`fila_test`), puertos dedicados API `4640` / web `3640`, `.env` y `playwright.lane.config.ts` locales
borrados al terminar junto con la BD temporal.

| Qué | Resultado |
|---|---|
| `pnpm i --frozen-lockfile` | ✅ lockfile al día, supply-chain OK |
| `CREATE DATABASE fila_test_wp15rev` + `prisma migrate deploy` | ✅ migración `20261203223101_init` aplicada |
| `pnpm turbo build typecheck lint test --force` | ✅ 25/25 tareas. Tests: core 463, nest 290, react 320, example-api 73, example-resources 26, example-web 11 |
| `pnpm --filter @fila-ts/nest test:e2e` (contra `fila_test_wp15rev`) | ✅ 68/68 (compile 43, mapped 21, errors 4) |
| `pnpm --filter @fila-ts/example-api test:e2e` (contra `fila_test_wp15rev`) | ✅ 110/110 (fila 53, fila-scope 20, customers 30, fila-prefix 5, health 2) |
| Playwright con `playwright.lane.config.ts` local (API `:4640`, web `:3640`, `NEXT_DIST_DIR=.next-e2e-wp15rev`, `E2E_API_PORT=4640`) | ✅ 32/32 (`customers` 11, `panel-shell` 4, `panel` 6, `resource-table` 11) |
| Probes adversariales en Vitest/jsdom + MSW (24 escenarios: prototipos, límites, debounce, carreras, SSR, 100 filas, borrados al terminar) | Hallazgos I1–I8, N1–N9 (§2) |
| Probes adversariales en Chrome real vía Playwright contra API Nest + Postgres real (6 escenarios, borrados al terminar) | Confirmados I2 (400 en vivo), I5 (3.er clic muerto + refetch), I8 (`label-content-name-mismatch` con `wcag21a`), y verificados `&`/`#` + reload y Back/Forward con `<Activity>` |
| Inspección de `packages/react/dist/index.d.ts` y `dist/table/*.{js,d.ts}` | ✅ sin `any`; `"use client"` preservado por módulo (módulos puros sin directiva) |

Al terminar se borraron `.env`, `playwright.lane.config.ts`, `.next-e2e-wp15rev`, los probes temporales,
los reportes de Playwright y la BD `fila_test_wp15rev`, y se revirtió el cambio de `next build` en
`apps/example-web/tsconfig.json`.

## 2. Hallazgos

No hay hallazgos bloqueantes (**B**).

### I1 · `RelationFilter`: `setState` durante el render causa bucle infinito (`Too many re-renders`) y peticiones duplicadas para ids ausentes

- **Dónde**: `packages/react/src/table/table-toolbar.tsx:403-429`.
- **Causa**:
  1. `remember(labels.data)` (`:419`) y `remember(results.data)` (`:429`) llaman a `setKnown(...)`
     **síncronamente durante el render**. Si el título de un registro relacionado cambia entre la consulta
     `labels` (`staleTime: 60_000`) y la apertura del popover (`results`, `staleTime: 30_000`), ambas
     respuestas discrepan sobre el `label` del mismo `id` y se sobreescriben en cada render.
  2. `missing` (`:411`) se calcula como `values.filter((v) => !known.has(String(v)))`. Si la URL trae un id
     válido y uno inexistente/fuera de scope (`[1, 999999]`), la primera respuesta añade `1` a `known`,
     `missing` pasa de `[1, 999999]` a `[999999]`, cambia la `queryKey` y dispara inmediatamente una
     segunda petición `GET /options/customer?ids=999999`.
- **Escenario (probes)**:
  - URL `/admin/orders?filters=[{"field":"customerId","operator":"in","value":[1]}]`: `options?ids=1`
    devuelve `{ value: 1, label: 'Alice Old' }`; al abrir el popover, `options` devuelve `{ value: 1,
    label: 'Alice New' }` → React lanza **`Error: Too many re-renders. React limits the number of renders to
    prevent an infinite loop`** y desmonta la vista (sin ErrorBoundary en `FilaPanel`).
  - URL con `customerId in [1, 999999]` donde `999999` no existe → dispara dos peticiones consecutivas:
    `?ids=1&ids=999999` y luego `?ids=999999`.
- **Arreglo**:
  - Mover la sincronización de `known` a `useEffect` (por separado para `labels.data` y `results.data`, de
    modo que solo la nueva respuesta actualice el mapa, nunca ambos a la vez en render) — o usar un `Map`
    derivado donde `results.data` tiene prioridad sobre `labels.data` sobre el cache en estado actualizado
    en `useEffect`.
  - Recordar también los ids ya consultados aunque el servidor no los devuelva (p. ej. guardando el fallback
    `#${id}` o un `Set` de ids resueltos) para no repetir `?ids=999999`.

### I2 · Filtros `text` sin acotar (`MAX_STRING_LENGTH` / `\u0000`) devuelven 400 en vivo, y `SearchBox` diverge entre URL y API por encima de los límites

- **Dónde**: `packages/react/src/table/table-toolbar.tsx:102-145, 180-212`,
  `packages/react/src/table/filters.ts:98-100`, `packages/react/src/table/table-query.ts:62-66, 90-92, 124-134`,
  `packages/react/src/table/use-resource-table.ts:175-195`.
- **Causa**:
  1. `TextFilterInput` y `toFilterCondition` no eliminan `\u0000` ni acotan a `MAX_STRING_LENGTH` (255 code
     points), y `data-provider.ts` (`toFilters`) tampoco lo hace. En `docs/protocol.md §7`: *"el cliente
     las usa para acotar la UI y validar antes de enviar"*.
  2. `SearchBox` tampoco acota al hacer commit (`writeTableQuery` escribe el string sin acotar en la URL),
     y `readTableQuery` solo acota a 255 code points (`boundSearchInput`), sin aplicar `MAX_SEARCH_TERMS`
     (8 términos) cuando `resource.table.splitSearchTerms` es `true`.
- **Escenario (probes en Chrome real y Vitest)**:
  - **Chrome real** contra `/panel/products`: pegar 260 `'A'` en el filtro `SKU` y pulsar Enter → envía
    `GET /api/admin/products?page=1&perPage=10&filters=[{"field":"sku","operator":"startswith","value":"AAA…(260)"}]`
    → el servidor responde **HTTP 400 `invalid_query`** (`Too big: expected string to have <=255 characters`)
    y la tabla entera cae en `<ErrorState>`. Si ya había un filtro previo en `SKU`, el cambio de `urlKey`
    borra silenciosamente el input a `""` dejando la URL atascada con los 260 caracteres.
  - Pegar 300 `'B'` en `SearchBox`: el input se trunca a 255 por el rebote del efecto de URL, pero
    `window.location.search` se queda con 300 caracteres (porque `synced.current` se igualó antes de
    reescribir la URL).
  - Escribir 9 palabras (`w1 w2 w3 w4 w5 w6 w7 w8 w9`) en `SearchBox`: la URL guarda las 9 palabras
    (**falla `parseListQuery(urlParams, whitelist)`**), mientras el data provider envió solo 8 al servidor
    (`w1 … w8`), desalineando UI/URL y resultado real.
- **Arreglo**:
  - Acotar y limpiar `\u0000` en `toFilterCondition` (para `type: 'text'`, usando `truncateCodePoints` a
    `MAX_STRING_LENGTH`) y fijar `maxLength` / acotado en `TextFilterInput` y `SearchBox`.
  - Usar `boundSearch(raw, resource.table.splitSearchTerms)` (de `src/data/list-query.ts`) tanto en
    `readTableQuery` como en `writeTableQuery` / `onSearchChange`, garantizando que la URL siempre pasa
    `parseListQuery` y coincide con lo que pide la API.

### I3 · Lookup en prototipo en `badgeColor` / `badgeLabel` (crash `TypeError` en `<ColumnCell>`) y en `fromFilterConditions`

- **Dónde**: `packages/react/src/table/format.ts:133-140`, `packages/react/src/table/column-cell.tsx:58`,
  `packages/react/src/table/filters.ts:208-213`.
- **Causa**:
  - `column.colors?.[String(value)]` y `column.labels?.[key]` buscan en la cadena de prototipos de
    `Object.prototype`. Si una columna `badge` renderiza un campo `string` libre con valor `"toString"`,
    `"constructor"` o `"valueOf"`, `badgeColor` devuelve la función `Object.prototype.toString` (truthy),
    `BADGE_CLASSES[fn]` es `undefined` y `column-cell.tsx:58` lanza `TypeError` al desestructurar
    `{ variant, className }`.
  - En `filters.ts:213`, `if (key in values) continue` comprueba la cadena de prototipos sobre `{}`: un
    filtro con `name: 'toString'` o `name: 'constructor'` nunca se hidrata desde la URL.
- **Escenario (probes)**:
  - `<ColumnCell column={statusBadgeCol} record={{ id: 1, status: 'toString' }} locale="en-US" />` →
    lanza **`TypeError: Cannot destructure property 'variant' of 'BADGE_CLASSES[...]' as it is undefined`**.
  - Recurso con filtro `{ type: 'text', field: 'name', name: 'toString' }`: `fromFilterConditions` devuelve
    `{}` (filtro descartado en silencio).
- **Arreglo**:
  - Usar `Object.hasOwn(column.colors, key)` y `Object.hasOwn(column.labels, key)` en `format.ts:135,139`
    (y fallback `BADGE_CLASSES[color] ?? BADGE_CLASSES.gray` en `column-cell.tsx:58`).
  - Usar `Object.hasOwn(values, key)` en `filters.ts:213`.

### I4 · `useDebouncedInput`: carrera con Reset (el texto tecleado resucita 300 ms después) y `.trim()` rompe `TextFilterInput`

- **Dónde**: `packages/react/src/table/use-debounced-input.ts:12-42`,
  `packages/react/src/table/table-toolbar.tsx:111, 199`.
- **Causa**:
  1. Cuando el usuario tiene un filtro activo (botón **Reset** visible) y `search` está vacío (`value === ''`),
     teclea `"ghost"` en el buscador (`draft = "ghost"`, timer de 300 ms en marcha) y pulsa **Reset** antes
     de 300 ms: `onReset` deja `search` en `''`, por lo que `value !== previous` (`'' !== ''`) es `false`,
     `draft` no se limpia y el timer no se cancela. A los 300 ms `commitRef.current('ghost')` dispara una
     búsqueda después del Reset. Ocurre lo mismo con `TextFilterInput`.
  2. `useDebouncedInput` compara `draft.trim() === value.trim()` (`:21, :30`), pensado para `search` (que
     recorta espacios), pero `TextFilterInput` **no** recorta espacios (`toFilterCondition` envía `value`
     tal cual). Si el valor actual es `"ORD "` (por URL o por Enter) y el usuario borra el espacio final
     hasta `"ORD"`, `draft.trim() === value.trim()` impide hacer commit; tampoco se puede añadir un espacio
     final por debounce (`"Ada "` para distinguir de `"Adaline"`), aunque pulsar Enter sí lo envía.
- **Escenario (probes)**:
  - Filtro `active=false` activo; teclear `"ghost"` en `Search orders` → pulsar `Reset` inmediatamente →
    esperar 450 ms → la URL pasa a `?search=ghost` y el input muestra `"ghost"`.
  - URL con filtro `reference startswith "ORD "` → pulsar Backspace en el input `Reference` (queda `"ORD"`)
    → esperar 400 ms → la URL sigue atascada en `"ORD "`.
- **Arreglo**:
  - Pasar un contador `resetKey` (incrementado en `onReset` y en navegaciones externas) o cancelar el timer
    y limpiar `draft` cuando `onReset` se invoque (p. ej. un `resetToken` en `TableToolbar` →
    `useDebouncedInput`).
  - Hacer el `.trim()` opt-in en `useDebouncedInput` (`trim = true` para `SearchBox`, `trim = false` para
    `TextFilterInput`), y normalizar consistencia entre debounce y `Enter` en `TextFilterInput`.

### I5 · `nextSort` tiene un tercer clic muerto en columnas con `defaultSort: 'desc'`

- **Dónde**: `packages/react/src/table/table-query.ts:163-175`.
- **Causa**: cuando `defaultSort` es `desc` (como `Created` en `customers` y `orders`), el primer clic
  cambia de `desc` (default) a `asc` (explícito); el segundo clic cambia de `asc` a `desc` (explícito,
  `?sort=-createdAt`); y el tercer clic devuelve `[]` (default = `desc`), quitando `?sort=-createdAt` de la
  URL **sin ningún cambio visible** (`aria-sort="descending"`, icono `↓` y orden de filas idénticos) pero
  lanzando una petición HTTP redundante. Con `defaultSort: 'asc'` (`products.name`), en cambio, el ciclo es
  limpio en 2 clics (`asc` default → `desc` explícito → `asc` default).
- **Escenario (probe en Chrome real sobre `/panel/customers`)**:
  - Carga inicial: `Created` con `aria-sort="descending"` (`?page=1&perPage=25`).
  - Clic 1: `ascending` (`?sort=createdAt`).
  - Clic 2: `descending` (`?sort=-createdAt`).
  - **Clic 3**: sigue `descending`, la URL quita `?sort=-createdAt` y dispara una 4.ª petición
    `GET /api/admin/customers?page=1&perPage=25` con los mismos resultados.
- **Arreglo**: en `nextSort`, si el siguiente orden calculado coincide con `defaults` (cuando `defaults` es
  una sola columna sobre `field` con el mismo `order`), devolver `[]` directamente en el clic 2 en lugar de
  emitir `[{ field, order: 'desc' }]` explícito. Así tanto `asc` como `desc` por defecto alternan limpiamente
  en 2 clics sin clic muerto ni petición duplicada.

### I6 · `useResourceTable`: la rama de navegación externa no comprueba `sameListPath` ni canonicaliza la URL

- **Dónde**: `packages/react/src/table/use-resource-table.ts:175-195`.
- **Causa**:
  1. `writeUrl` comprueba `sameListPath(location.pathname, listPath)` (`:161`), pero la rama
     `else if (urlKey !== synced.current)` (`:181-194`) **no** lo comprueba. En Next 16 con `<Activity>` los
     efectos de páginas ocultas se desmontan y no salta, pero si `useResourceTable` se reutiliza fuera de
     su propia ruta de lista —como propone `docs/WORKPLAN.md` (*"Para WP1.7/Fase 2: relation managers pueden
     reutilizar `useResourceTable` + `ColumnCell`"*)— o montado sin `<Activity>`, adopta los query params de
     otra ruta (`/admin/customers?search=ada&page=2`) y dispara peticiones contra su propio resource
     (`GET /api/admin/orders?page=2&perPage=10&search=ada`).
  2. Cuando se navega en cliente a una URL no canónica de la misma lista (`/admin/orders?perPage=500&sort=-nope`)
     estando el componente ya montado, `:192-193` fija `synced.current = urlKey` y llama a `setState(urlState)`,
     por lo que en el siguiente render `stateKey === synced.current` y `writeUrl` **no se ejecuta**: la
     URL queda sin canonicalizar (`?perPage=500&sort=-nope`) aunque la tabla ya use `perPage=100`.
- **Escenario (probes)**:
  - Con `orders` montado, navegar a `/admin/customers?search=ada&page=2` → `orders` dispara
    `GET /orders?page=2&perPage=10&search=ada` y luego `GET /orders?page=1&perPage=10&search=ada`.
  - Con `orders` montado en `/admin/orders`, navegar a `/admin/orders?perPage=500&sort=-nope` →
    `window.location.search` permanece `?perPage=500&sort=-nope` (no se reescribe a `?perPage=100`).
- **Arreglo**:
  - Comprobar `if (typeof window !== 'undefined' && !sameListPath(window.location.pathname, listPath)) return;`
    al inicio de la rama `else if` (y permitir una opción `syncUrl?: boolean` en `useResourceTable` para
    relation managers / tablas embebidas).
  - Llamar `writeUrl(urlState)` tras `setState(urlState)` (o comparar `window.location.search` contra la URL
    canónica) para que las navegaciones a URLs sucias también se canonicalicen.

### I7 · Rendimiento con muchas filas (`perPage=100`): 100 `<AlertDialog>` + 100 `useDelete()` montados y recreación de `columns`

- **Dónde**: `packages/react/src/table/resource-table.tsx:135-232`,
  `packages/react/src/table/delete-actions.tsx:51-106`.
- **Causa**:
  1. Cada fila monta su propio `<DeleteRecordButton>`, que instancia un `<AlertDialog>` completo y un hook
     `useDelete()` de Refine (~15 hooks internos de React/React Query/Refine por fila = ~1 500 hooks con
     `perPage = 100`, además de re-renderizar todos al cambiar cualquier estado de la tabla).
  2. `columns` (`useMemo`, `:135-232`) depende de `update` (`:113-117`), que depende de `state` completo.
     Cualquier cambio de página, búsqueda o filtro recrea todo el array `columns`.
- **Escenario (probe con 100 filas)**:
  - En jsdom, el montaje de 100 filas tarda ~157 ms y **marcar un solo checkbox tarda ~83 ms** al
    re-renderizar las 100 instancias de `DeleteRecordButton` con sus `AlertDialog` y `useDelete()`.
- **Arreglo**:
  - Elevar un único `<AlertDialog>` + un único `useDelete()` a `ResourceTable` con estado
    `deleting: { id: RecordId; title: string } | null`, dejando en cada fila un simple `<Button>` sin hooks
    de mutación ni portal.
  - Mantener `stateRef` para `update` (o pasar un callback estable) para no invalidar el `useMemo` de
    `columns` cuando `sort` no ha cambiado.

### I8 · `DateRangePicker` en el toolbar: violación WCAG 2.1 A (`label-content-name-mismatch`), oculta el rango seleccionado a lectores de pantalla e ignora `locale`

- **Dónde**: `packages/react/src/table/table-toolbar.tsx:44-52, 168-178`,
  `packages/react/src/table/resource-table.tsx:306-314`.
- **Causa**:
  1. `<DateRangePicker aria-label={filterLabel(filter)} placeholder={filterLabel(filter)} … />` fija
     `aria-label="Created"` permanentemente. Cuando hay un rango seleccionado, el texto visible del botón es
     `"Dec 1, 2026 – Dec 4, 2026"` mientras su nombre accesible sigue siendo `"Created"`: incumple WCAG 2.1
     2.5.3 (*Label in Name*) e impide que usuarios de lector de pantalla sepan qué rango está activo. El test
     axe de `resource-table.spec.ts:317` no lo detectó porque omitió el tag `wcag21a` y ejecutó axe sin
     filtros activos.
  2. `ResourceTable` acepta `locale` (p. ej. `locale="es-ES"`, el ejemplo del propio README), pero no lo
     pasa a `TableToolbar` ni a `DateRangePicker` (`formatDate={createDateOnlyFormatter(locale)}`), por lo
     que el botón de filtro sigue mostrando fechas en `en-US` mientras la tabla formatea en `es-ES`.
- **Escenario (probe en Chrome real)**:
  - Abrir `/panel/orders?filters=[{"field":"createdAt","operator":"between","value":["2026-12-01","2026-12-04"]}]`
    y ejecutar `axe.run(main, { runOnly: { type: 'tag', values: ['wcag21a'] } })` →
    **`label-content-name-mismatch`** en el botón `popover-trigger` de `Created`.
  - Con `<ResourceTable locale="es-ES" />`, el botón muestra `"Dec 1, 2026 – Dec 4, 2026"` en lugar de
    formato español.
- **Arreglo**:
  - Mostrar el nombre del filtro dentro del botón como `MultiTrigger` / `LabeledSelect` (o construir
    `aria-label` incluyendo el texto visible cuando hay valor, o eliminar `aria-label` y renderizar
    `<span className="text-muted-foreground">{label}</span>` junto al rango formateado).
  - Pasar `locale` a `TableToolbar` y pasar un `formatDate` memoizado (`createDateOnlyFormatter(locale)`) a
    `DateRangePicker`. Añadir `wcag21a` al test axe de `resource-table.spec.ts` y cubrir un estado con
    filtros activos.

---

### Menores (N)

- **N1 · Gramática y alcance del toast de bulk delete parcial (`packages/react/src/table/delete-actions.tsx:138`).**
  Al seleccionar 2 clientes y devolver el servidor `{ count: 1 }`, el toast muestra
  `"1 of the selected customer no longer existed."` (`plural(resource, count - deleted)` da singular tras
  `"of the selected"`). Debería usar `lower(resource.pluralLabel)` (y reflejar que también pudieron quedar
  fuera de scope según `docs/protocol.md §10.3`, p. ej. `"no longer existed or could not be deleted"`).
- **N2 · `readTableQuery` sin cota previa en URLs hostiles (`packages/react/src/table/table-query.ts:83-109`).**
  No comprueba `rawFilters.length > MAX_FILTERS_PARAM_LENGTH` ni limita `list.length` a `MAX_FILTERS` antes
  de iterar con `JSON.stringify` + `parseListQuery`; en `sort`, tampoco hace `break` al alcanzar
  `MAX_SORTERS` ni acota el número de segmentos en `?sort=bad,bad,…`. Añadir cotas baratas al inicio evita
  trabajo O(N) en el hilo principal con URLs abusivas.
- **N3 · i18n: ~40 cadenas en inglés hardcoded sin prop `labels` (`packages/react/src/table/**`).**
  A diferencia de `AdminShell`, `ThemeToggle`, `PanelLayout` y los primitivos de WP1.4c (que exponen `labels`
  parciales), `ResourceTable` no ofrece un `labels?: Partial<ResourceTableLabels>`, chocando con el ejemplo
  `<ResourceTable locale="es-ES" />` del README (números/fechas en español con UI en inglés). Aceptable como
  alcance de Fase 1 mientras Fase 3 (`3.5 i18n`) lo complete, pero conviene exponer o documentar la limitación
  en el README.
- **N4 · `"Showing 12–12 of 12"` durante 1 frame si `page > pages` (`packages/react/src/table/table-pagination.tsx:36-37`, `resource-table.tsx:297`).**
  Al cargar `?page=99` con `total = 12`, durante el frame anterior al `useEffect` que corrige `currentPage`
  a `2`, se pinta una tabla sin filas con `"Showing 12–12 of 12"` y `"Page 99 of 2"`. Ocultar el rango (o
  tratar `page > pages` como estado de transición) evita ese parpadeo.
- **N5 · `clearSelection` dispara un re-render extra y `useResourceTable` expone el tipo interno de Refine (`packages/react/src/table/use-resource-table.ts:251`, `packages/react/src/index.ts:154`).**
  `clearSelection` pone `{ key: '', rows: {} }`, lo que dispara el reset de render en `:202` siempre que
  `stateKey !== ''`; usar `{ key: stateKey, rows: {} }`. Además, `useResourceTable` expone
  `useTableReturnType` de `@refinedev/core` en `dist/table/use-resource-table.d.ts` (y `index.ts` no exporta
  `ResourceTableController` ni `RowSelection`).
- **N6 · Detalles de UX en filtros (`packages/react/src/table/table-toolbar.tsx:214, 398-400, 456-486`).**
  - `LabeledSelect` usa el sentinel `ALL = '__all__'` (colisionaría si una opción real valiera `'__all__'`).
  - `RelationFilter` no hace `flush` con `Enter`, no limpia su `query` local al pulsar Reset del toolbar, y
    en modo single-select (`multiple: false`) renderiza checkboxes y deja el popover abierto al elegir.
  - Con `multiple: true`, no limita la selección a `MAX_IN_VALUES` (100): superar 100 combinando búsquedas
    provocaría un 400 en el servidor.
- **N7 · `formatDateValue` en SSR / hidratación y `locale` inválido (`packages/react/src/table/format.ts:36-45, 74-75, 96-103`).**
  `datetime` (e instantes en `date`) formatean sin `timeZone`: hoy no genera mismatch en `ResourceTable`
  porque las filas se cargan en cliente, pero sí lo generaría si un host usa `HydrationBoundary` (SSR
  prefetch) o renderiza `<ColumnCell>` en SSR. Además, un `locale` mal formado en `<ResourceTable>` lanza
  `RangeError` sin fallback.
- **N8 · `resource-table.spec.ts` y comentario obsoleto en `panel.spec.ts`.**
  - `apps/example-web/e2e/resource-table.spec.ts:317` excluye `wcag21a` en `axe.run` y solo audita la tabla
    sin filtros activos ni diálogos abiertos; en jsdom, `<search>` (`table-toolbar.tsx:68`) emite warning de
    React (`The tag <search> is unrecognized in this browser`).
  - `apps/example-web/e2e/panel.spec.ts:5` sigue diciendo `"and the default (placeholder) views"` cuando
    `list` ya es `ResourceTable`.

## 3. Evaluación de las decisiones de la desviación (WP1.5)

| Decisión | Evaluación | Notas |
|---|---|---|
| **`syncWithLocation: false`** (URL en formato del protocolo + `history.replaceState` + `NEUTRAL_META`) | ✅ **Acertada** (cerrando I2 e I6) | Verificado en `@refinedev/nextjs-router@7.0.5`: `stringifyConfig` usa `encode: false` (rompe `&` y `#`) y navega con `router.replace` en cada cambio. El formato propio sobrevive a `&`, `#`, `%`, `+` y reload en Chrome real, conserva foco, evita dobles GET y convive bien con `<Activity>` de Next 16. **Tradeoff aceptable**: `replaceState` hace que Atrás salga de la lista en vez de deshacer cambios de página/filtro, pero evita contaminar el historial por tecleo. Conviene cerrar I2 (URL siempre válida para `parseListQuery`) e I6 (`sameListPath` + canonicalización al navegar). |
| **Botón "New …" en el `PageHeader` de la vista** (no en `<FilaPageHeaderActions>`) | ✅ **Acertada** | Coherente con la nota *"Para WP1.5/WP1.6"* de `Desviación WP1.3b` y con `getHeaderActions()` de Filament: mantiene la barra superior libre para breadcrumbs y acciones globales, y el prop `header?: ReactNode` (`null` para ocultarlo) deja escapatoria limpia para vistas custom o relation managers. |
| **Badges con tintes Tailwind** (`info`, `success`, `warning`) | ⚠️ **Aceptable con matiz** | `gray`/`primary`/`danger` siguen los tokens del host; `sky`/`emerald`/`amber` con variantes `dark:` pasan contraste AA en light y dark (verificado con axe en Chrome). Matiz: no son personalizables vía CSS variables del host (tampoco el `text-emerald-700` del booleano `true` en `column-cell.tsx:68`). Razonable en Fase 1; en Fase 2/3 valorar tokens opcionales con fallback a Tailwind. |
| **Cambio en `apps/example-web/e2e/panel.spec.ts`** | ✅ **Justificado** | Los ajustes responden directamente al reemplazo de `PlaceholderList` por `ResourceTable`: omitir `sort` cuando aplica `defaultSort` del servidor, nuevo texto/botón de paginación (`Showing 1–25 of N`, `Next page`) y aceptar `EmptyState` (`No products yet`) cuando `fila_test` no tiene filas. Solo actualizar el comentario de línea 5 (N8). |

## 4. Cumplimiento de criterios WP1.5 y gate F0

| Requisito / hallazgo heredado | Estado | Notas |
|---|---|---|
| Gate F0 I5: reset de selección al cambiar query | ✅ | Probado en cambio de página, tamaño, sort, búsqueda, filtros y tras borrar; volver a la página anterior no la restaura |
| Gate F0 I6: estado de error distinto de "sin resultados" | ✅ | `<ErrorState>` con mensaje del protocolo y "Try again" en 4xx/5xx/red; no reintenta 4xx; distingue "No … yet" vs "No … found" |
| Revisión WP1.3 I2: acotar `perPage` a `MAX_PER_PAGE` | ✅ | `?perPage=500` → petición y URL con `perPage=100` y selector en `100` (ver I6 para navegación ya montado) |
| Desviación WP1.4c: `dateRange` con `DateOnly`, nunca `new Date` | ✅ | `isDateOnly` estricto; `formatDateValue` mantiene `DateOnly` idéntico en `America/Managua` y `Asia/Tokyo` |
| Una sola petición por cambio | ⚠️ | Cumplido en paginación, sort, filtros normales y URL sync (`NEUTRAL_META`), pero roto en el 3.er clic de `defaultSort: desc` (I5) y en `RelationFilter` con id ausente (I1) |
| Bulk delete (`count < selección`, 409) | ✅ | `count` real llega vía `useDeleteMany` al toast y 409 informa "Nothing was deleted"; pulir singular/plural del texto (N1) |
| `null`/`nnull` con `value` ficticio | ✅ | `value: true` solo vive en Refine; ni la URL ni la petición HTTP lo filtran (`[{"field":"phone","operator":"null"}]`) |
| Carreras de respuestas fuera de orden | ✅ | Probado: búsqueda lenta abortada (`signal.aborted === true`) y nunca sobrescribe a la rápida |
| Accesibilidad (axe, teclado, `aria-sort`) | ⚠️ | `aria-sort`, roles y contraste light/dark bien en tabla base; fallo WCAG 2.1 A `label-content-name-mismatch` en `DateRangePicker` activo (I8) |

## 5. Qué hacer antes del merge

1. **I1**: sacar `remember()` del render de `RelationFilter` a `useEffect` (o estado derivado sin colisión entre `labels.data` y `results.data`) y registrar ids consultados para no re-pedir ids inexistentes.
2. **I2**: acotar `TextFilterInput` y `toFilterCondition` a `MAX_STRING_LENGTH` sin `\u0000`, y usar `boundSearch` (longitud + `MAX_SEARCH_TERMS`) en `SearchBox`/`readTableQuery`/`writeTableQuery` para que la URL siempre pase `parseListQuery`.
3. **I3**: usar `Object.hasOwn` en `badgeColor`/`badgeLabel` (`format.ts:135,139`) y en `fromFilterConditions` (`filters.ts:213`), con fallback defensivo a `BADGE_CLASSES.gray`.
4. **I4**: cancelar/limpiar el draft de `useDebouncedInput` en Reset (`resetToken`) y hacer `.trim()` opcional (`false` en `TextFilterInput`).
5. **I5**: evitar el tercer clic muerto en `nextSort` cuando `defaultSort` es `desc`.
6. **I6**: comprobar `sameListPath` en la rama de navegación externa de `useResourceTable` y llamar `writeUrl` cuando la URL navegada no sea canónica.
7. **I8**: arreglar el nombre accesible de `DateRangePicker` en `TableToolbar` (pasar `wcag21a` con rango activo) y propagar `locale` al picker.
8. **Recomendado (en este commit o antes de WP1.7)**: **I7** (elevar un solo `<AlertDialog>` + `useDelete()` por tabla para no montar 100 instancias con `perPage=100`) y nits N1–N2.

## 6. Correcciones

Rama `wp/1.5-review-fixes` (sobre `origin/review/wp1.5` @1c99ad8). Cada arreglo lleva un test que falla
sin él (comprobado devolviendo el código anterior; ver «Tests»).

| Hallazgo | Commit | Qué se hizo | Tests |
|---|---|---|---|
| **I3** | `e00be42` | `badgeColor`/`badgeLabel` solo leen claves propias (`Object.hasOwn`), `ColumnCell` cae a `gray` si el color no existe, `fromFilterConditions` usa `Object.hasOwn` y escribe con `setFilterValue` (propiedad propia: `__proto__` ya no cambia el prototipo; también en `setFilter` de `ResourceTable`) | `column-cell.test.tsx` (`toString`, `constructor`, `__proto__`, `valueOf`, `hasOwnProperty`), `table-query.test.ts` |
| **I5** | `1628510` | `nextSort`: un sort explícito igual al default cuenta como «sin sort», y si el siguiente sort coincide con el default devuelve `[]`. `desc` por defecto: asc → default en 2 clics | `next-sort.test.ts`, e2e `resource-table.spec.ts` (orders/Created) |
| **I1, I2, I4, I8** | `f0e4015` | **I1** `RelationFilter`: `known`/`asked` se rellenan desde `useEffect` (nunca durante el render) y un id consultado no se vuelve a pedir aunque la API no lo devuelva. **I2** nuevo `boundTableSearch` (= `boundSearch` del data provider: NUL, 255 code points, `MAX_SEARCH_TERMS` con `splitSearchTerms` del resource) usado en `readTableQuery`, `writeTableQuery`, `toCrudFilters` y `SearchBox`; `toFilterCondition` (text) acota sin recortar espacios; el draft de ambos inputs se acota al teclear/pegar y, tras confirmar, muestra lo confirmado si se recortó contenido. **I4** `useDebouncedInput` con `normalize` (sustituye al `.trim()` fijo) y `resetToken` (Reset en el toolbar descarta draft y timer, también de `RelationFilter`). **I8** `DateRangeFilter`: nombre accesible `«Created at: <rango visible>»` cuando hay rango (contiene el texto visible, WCAG 2.5.3) y `formatDate` memoizado con `locale`, que `ResourceTable` pasa al toolbar | `table-toolbar.test.tsx` (8 tests; el de axe activa `label-content-name-mismatch`, experimental por defecto), `table-query.test.ts`, e2e axe con `wcag21a` y rango activo |
| **I6** | `9be645f` | La rama de navegación externa comprueba `sameListPath` y, tras aplicar una URL sucia, llama a `writeUrl(urlState)` para canonicalizarla | `resource-table.test.tsx` (otra ruta no dispara peticiones; `?perPage=500&sort=-nope` → `?perPage=100`) |
| **I7** | `9d4283e` | Un único `DeleteRecordDialog` (+ un `useDelete`) por tabla; cada fila solo tiene `DeleteRowButton` sin hooks. `update` lee el estado por ref y `effectiveSort` se memoiza por contenido, de modo que `columns` ya no se recrea con cada cambio de estado | `resource-table.test.tsx` (1 instancia de `useDelete` con 5 filas + flujo de borrado de fila) |
| N1, N5, N8 | `9cee8c8` | N1 texto del toast de bulk delete parcial; N5 `clearSelection` conserva la clave (sin render extra) y es estable; N8 comentario de `panel.spec.ts` y e2e axe con `wcag21a` + estado con filtros | e2e |

**Verificación** (BD aislada `fila_test_wp15fix` en el Postgres nativo `:5432`, borrada al terminar):
`pnpm turbo build typecheck lint test --force` 25/25 (core 463, nest 290, react 345, example-api 73,
example-resources 26, example-web 11); `test:e2e` de nest 68/68 y de example-api 110/110; Playwright
(API `:4670`, web `:3670`) 33/33 (los 32 anteriores + el ciclo de sort de `orders`).

**Pendiente / no cambiado**
- N2 (cotas baratas en `readTableQuery` para URLs hostiles), N3 (`labels` i18n de `ResourceTable`), N4
  (frame con `page > pages`), N7 (`datetime` en SSR y `locale` inválido) y el resto de N6 (sentinel
  `__all__`, Enter en `RelationFilter`, selección única y tope de `MAX_IN_VALUES`): sin tocar; ninguno
  bloquea el merge. N5 solo en lo de `clearSelection`: el tipo de Refine sigue expuesto en
  `useResourceTable` y `ResourceTableController`/`RowSelection` no se exportan.
- `DateRangePicker` recibe el `locale` de `ResourceTable` solo para el texto del botón
  (`formatDate`); el calendario (nombres de mes) sigue en inglés porque el picker espera un `Locale` de
  date-fns y la tabla solo tiene un string BCP 47.
- Los ids cuyo label no se pudo resolver se muestran como `#id` hasta que aparezcan en una búsqueda del
  popover (no se reintenta la petición `?ids=`).
- `src/ui/date-picker.test.tsx` («DatePicker in Asia/Tokyo … shows the value’s day») falló una vez de
  tres con `turbo` en paralelo (carga); es de WP1.4c, pasa en aislamiento y no se ha tocado.
