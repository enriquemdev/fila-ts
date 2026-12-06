# Revisión WP2.8 · Filtros avanzados (query builder)

- **Alcance**: `5586674` ... `origin/wp/2.8-query-builder` (`d06bc5e`), 14 archivos (+3 863 / -37).
- **Revisor**: revisión cruzada independiente (otra cuenta). Fecha: 2026-12-06.
- **Veredicto**: **MERGE**. Ningún bloqueante ni importante. Los nits se pueden arreglar en la propia
  lane o pasar como carry-over a 2.2 (dueña de `table/**` en la Ola B); el más útil es **N1**
  (no reescribir a medias un enlace válido).

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --force` (rama) | ✅ **27/27** tareas (0 en caché). Unit: core **562**, nest **315**, react **485** (+108 del query builder en 4 archivos), example-resources **29**, contract-tests **3**, example-api **1**. |
| `pnpm e2e` (rama; DBngin :5432, BD `fila_test_wp28rv`, puertos 4728/3728, `.next-e2e-wp28rv`) | API: nest **68/68**, example-api **161/161**. Playwright **37/38**: los 2 de `query-builder.spec.ts` ✅; falla `admin-smoke › users` (strict mode: dos enlaces "New user", header + estado vacío). Es previo a la lane y está arreglado en `main` por WP2.1 N6 (`73aba32`); pasa tras integrar `main` (fila siguiente). |
| Integración con `main` (`ddf1c25`, WP2.1) | ✅ `git merge --no-commit --no-ff origin/main`: **sin conflictos**. Sobre el árbol integrado: turbo **27/27** (core 562, nest 322, react **492**, contract-tests 4, example-resources 29, example-api 1); e2e: nest 68/68, example-api **195/195**, Playwright **42/42** (incluidos `query-builder.spec.ts` y `policies.spec.ts` de WP2.1). Merge descartado (`git merge --abort`), no se ha pusheado. |
| Choque con 2.3 (`origin/wp/2.3-infolist-layouts`) | Solo `docs/usage.md` (las dos lanes insertan una sección en el mismo punto, tras "Filters"): conflicto textual trivial, conservar ambas. `index.ts` y `orders.ts` sin solape. Ver **N8**. |
| Mutaciones (revertidas) | Sin poda combinada en `boundCombinedFilters` → **3 tests fallan**; números sin validar en `parseScalarForField` → **8+**; `canNestGroup` siempre `true` → **2**. Sin detectar (huecos de test, **N5**): quitar `fitsCombinedFilterLimits` de `commitDraft`, quitar el filtro `allowedFields` de `sanitizeQueryBuilderNode`, quitar la comprobación `parseListQuery` de `compileQueryBuilderDraft`. |
| Probe del modelo (test temporal, borrado) | Ida y vuelta URL → estado → URL estable para todos los operadores (`between` abierto, `in` decimal canónico `"1.50"`→`"1.5"`, `datetime` día e instante con offset → `Z`, `ne false`, subgrupo); borrador → compilado da la misma clave. 1 filtro rápido + árbol de 49 hojas → poda a 48 y la URL pasa `parseListQuery`. Confirma **N1** (dos casos). |
| `page-header.test.tsx` (timeout 5 s intermitente) | Ver **N7**: no es una carrera, es carga. El único test lento es `exports FilaPageScope…`, que hace `await import('../index.ts')` y transforma todo el barrel dentro del test: **872 ms** aislado, ~3,3 s el archivo bajo `turbo` en paralelo. |

Limpieza: BD `fila_test_wp28rv` borrada, `.env` temporal de `apps/example-api` borrado, `.next-e2e-wp28rv`
y `test-results` borrados, `apps/example-web/tsconfig.json` revertido.

---

## 2. Lo revisado y correcto

- **Toda condición construible pasa `parseListQuery`.** Cada valor se valida con los schemas exactos de
  core (`protocolString`, `protocolNumber(kind)`, `protocolDecimal`, `protocolBoolean`, `protocolDate`,
  `protocolDateTime`, `codec.filterSchema`, valores del enum) en `parseScalarForField`; después
  `compileQueryBuilderDraft` normaliza y comprueba el árbol completo con
  `parseListQuery(serializeListQuery(...))`, y `commitDraft` exige además los límites combinados con los
  filtros rápidos (`fitsCombinedFilterLimits`). Una fila inválida muestra su error y no se emite; un
  cambio que pasaría un límite se rechaza con aviso y revierte el borrador.
- **Operador por tipo**: los operadores salen de `whitelist.fields.get(path).operators` (la misma
  `operatorsFor` del servidor, con `null`/`nnull` solo si es nullable); el test de UI recorre los 15 de
  `FILTER_OPERATORS` y comprueba la cobertura. Solo se ofrecen los paths de `table.queryBuilder` que la
  whitelist marca `filterable` (`getQueryBuilderFields`).
- **Valores**: decimales como string canónico (nunca `number`), `int`/`bigint`/`float` según
  `numberKind`, booleanos como `true`/`false`, `date` solo días, `datetime` día o instante con offset
  (normalizado a `toISOString()`), `between` con un lado abierto (`[null, x]`), `in`/`nin` con
  duplicados evitados, sin elementos vacíos y tope `MAX_IN_VALUES` en los tres editores de lista
  (texto/número, enum, relación). `null`/`nnull` sin valor; el valor ficticio de Refine (`value: true`)
  solo existe en el estado de Refine y `normalizeFilters` lo quita.
- **Límites combinados (Gate F1 Gemini I4)**: `MAX_FILTER_DEPTH` en tres sitios coherentes
  (`canNestGroup` en UI: raíz = 1, subgrupo = 2, hojas = 3; `compileGroup`; `groupToDraft`);
  `MAX_FILTERS` contando filtros rápidos + raíz + subgrupos + hojas; `MAX_FILTERS_PARAM_LENGTH` sobre el
  JSON combinado. Además, al leer y al escribir la URL, `boundCombinedFilters` poda el árbol de forma
  determinista para que una URL a mano nunca produzca un 400. El cambio de un filtro rápido también
  comprueba el árbol (`ResourceTable.setFilter` y la toolbar).
- **URL**: `readTableQuery` sigue acotando el parámetro antes de `JSON.parse` y valida cada entrada de
  primer nivel con `parseListQuery`; los filtros rápidos reclaman primero las condiciones planas
  (comportamiento WP1.5 intacto) y lo demás va al árbol, filtrado a los campos de `queryBuilder`. El
  árbol siempre se escribe como **un** grupo de primer nivel después de las condiciones rápidas, así que
  nunca lo reclama un filtro rápido y la ida y vuelta es estable. La clave `$queryBuilder` solo vive en
  Refine. Cambiar el árbol pasa por `update()`, que resetea la página a 1 y conserva orden, búsqueda y
  filtros rápidos; el Reset de la toolbar limpia también el borrador local (`resetToken`).
- **Sin cambios en servidor**: confirmado. `products.ts` añade `queryBuilder` y eso hace filtrables
  `price` y `createdAt` con todos los operadores de su tipo; `resources.test.ts` lo fija (desviación
  necesaria y declarada).
- **Desviaciones de propiedad**: fuera de `query-builder*` solo el montaje y el estado de URL
  (`table-query.ts`, `use-resource-table.ts`, `resource-table.tsx`, `table-toolbar.tsx`), cambios
  pequeños y localizados (+119/-37) que 2.2 tendrá que rebasar sin dificultad. Nada en
  `react/src/{infolist,schema,form}/**`, `panel/default-views.ts` ni `orders.ts`. El botón interno
  "Clear conditions" evita chocar con el "Reset" de la toolbar (lo usan los e2e con `exact: true`).
- **Accesibilidad**: popover con `aria-labelledby`/`aria-describedby`, grupos como `fieldset` con
  nombre, todos los controles con nombre accesible (axe sin violaciones, incluido WCAG 2.5.3), errores
  con `role="alert"` y avisos con `role="status"`, Enter/blur aplican el texto, Escape cierra y aplica lo
  pendiente (`flushDebounced`).
- **Docs**: `docs/usage.md` explica cómo activarlo, qué abre en el servidor y los límites.

---

## 3. Hallazgos

### Bloqueantes (B)

Ninguno.

### Importantes (I)

Ninguno.

### Nits (N)

**N1 · Un enlace válido se reescribe a medias y cambia de significado en silencio.**
[`query-builder-model.ts:540-572`](../../packages/react/src/table/query-builder-model.ts#L540-L572) y
[`:619-631`](../../packages/react/src/table/query-builder-model.ts#L619-L631).
`sanitizeQueryBuilderNode` quita hijos sueltos de un grupo, y al envolver varias entradas sueltas en un
`and` las baja un nivel, así que se pierden las hojas que quedaban a profundidad 4. Comprobado con el
probe (las dos URLs las acepta el servidor):
- `[{or:[price>1, sku='X']}]` (`sku` es filtrable por su filtro rápido, pero no está en `queryBuilder`)
  → árbol `or:[price>1]`: **menos** filas de las que pedía el enlace.
- `[{or:[price>1, stock<2]}, {or:[stock=3, {and:[price<9, active=true]}]}]` → el segundo grupo queda
  `or:[stock=3]`: también menos filas.

El builder muestra lo que se aplica y la URL se reescribe, así que no engaña, pero `docs/usage.md` dice
"a hand-edited tree that the whitelist rejects is **dropped**", y esto no es descartar sino mutar. Le
afectará a cualquier enlace generado fuera del builder (widgets o relation managers que enlacen a una
lista filtrada).
**Arreglo**: todo o nada por entrada de primer nivel. Si `sanitizeQueryBuilderNode` tiene que quitar
algo dentro de un grupo, o si envolverlo lo pasaría de `MAX_FILTER_DEPTH`, se descarta esa entrada
entera. Test con los dos casos de arriba.

**N2 · Filas indistinguibles para lector de pantalla.**
[`query-builder.tsx:681-749`](../../packages/react/src/table/query-builder.tsx#L681-L749).
Todas las filas tienen los mismos nombres ("Field: Price", "Operator: …", "Value", "Remove condition"),
así que en la lista de controles no se sabe qué fila se borra. Además el nombre incluye el valor
("Field: Price"), y el lector lo anuncia dos veces ("Field: Price, Price").
**Arreglo**: envolver cada condición en `role="group"` con `aria-label="Condition N"` (o "N of M") y usar
nombres fijos ("Field", "Operator", "Value", "Remove condition N").

**N3 · Error de fila sin asociar y foco tras añadir/quitar.**
[`query-builder.tsx:744-748`](../../packages/react/src/table/query-builder.tsx#L744-L748),
[`:1008-1022`](../../packages/react/src/table/query-builder.tsx#L1008-L1022),
[`:734-742`](../../packages/react/src/table/query-builder.tsx#L734-L742).
El `<p role="alert">` no está enlazado con `aria-describedby` al input. El input de texto de un instante
`datetime` hidratado no recibe `aria-invalid`. Al pulsar "Remove condition" con teclado se elimina el
elemento enfocado y el foco cae a `body` (sin verificar si el foco de Base UI lo devuelve al popup). Al
añadir una condición el foco se queda en el botón, no en la fila nueva.
**Arreglo**: `aria-describedby` con el id del error y `aria-invalid` en todos los editores; tras quitar,
mover el foco a la fila anterior (o al botón "Add condition"); tras añadir, al selector de campo de la
nueva fila.

**N4 · Relación con `eq`/`ne` usa casillas para una selección única.**
[`query-builder.tsx:1362-1392`](../../packages/react/src/table/query-builder.tsx#L1362-L1392).
Con `multiple=false` marcar una casilla desmarca la anterior, que es semántica de radio.
**Arreglo**: `RadioGroup` (o `role="radio"`) cuando `!multiple`.

**N5 · Huecos de test (mutaciones que no detecta la suite).**
(a) Quitar `fitsCombinedFilterLimits` de `commitDraft`
([`query-builder.tsx:166-170`](../../packages/react/src/table/query-builder.tsx#L166-L170)): ningún
test de UI cambia el árbol con filtros rápidos activos hasta pasar `MAX_FILTERS` (la poda posterior lo
salva, pero en silencio y sin aviso). (b) Quitar `allowedFields` en `sanitizeQueryBuilderNode`: el test
"drops a tree for fields outside table.queryBuilder" usa un campo no filtrable, que ya descarta
`parseListQuery`; con un campo filtrable fuera de `queryBuilder` (`sku`), el borrador mostraría la fila
con el primer campo (`ConditionRow` cae a `fields[0]`). (c) Quitar la comprobación `parseListQuery` de
`compileQueryBuilderDraft`. (d) Ningún test comprueba que cambiar el árbol vuelve a la página 1.
**Arreglo**: un test por caso (son cortos).

**N6 · `commitDraft` diferido captura el closure del momento de la tecla.**
[`query-builder.tsx:204-215`](../../packages/react/src/table/query-builder.tsx#L204-L215).
El `setTimeout` llama al `commitDraft` de ese render (con su `tableFilters` y `valueKey`). Hoy no se
nota porque cerrar el popover (único camino para tocar otro filtro) hace `flushDebounced`, pero es
frágil si el builder se monta fuera de un popover.
**Arreglo**: guardar `commitDraft` en un ref y llamar a `commitRef.current(...)` desde el timer.

**N7 · `page-header.test.tsx`: timeout intermitente por carga, no por lógica.**
[`page-header.test.tsx:273-288`](../../packages/react/src/panel/page-header.test.tsx#L273-L288).
`await import('../index.ts')` transforma todo el grafo del barrel dentro del test (872 ms aislado; bajo
`turbo` con todas las suites en paralelo se acerca a 5 s). WP2.8 añade ~2 200 líneas a ese grafo
(`resource-table` → `table-toolbar` → `query-builder`), así que lo hace más probable, pero el test no es
de esta lane. **Arreglo**: import estático de `FilaPageScope` desde `../index.ts` al principio del
archivo (se transforma fuera del timeout) o `{ timeout: 15_000 }` en ese `it`.

**N8 · Avisos de integración.**
- Con **2.3**: `docs/usage.md` choca textualmente (las dos secciones van tras "Filters"). Se resuelve
  conservando ambas.
- Con **2.2** (dueña de `table/**` en la Ola B): `table-toolbar.tsx` y `resource-table.tsx` cambian
  aquí. 2.2 debe mantener `queryBuilder`/`onQueryBuilderChange` al migrar los botones a
  `resolveActions`, y `fitsCombinedFilterLimits` en `setFilter`.
- `QueryBuilder` no se exporta del barrel (`packages/react/src/index.ts`). Está bien mientras solo lo
  monte la toolbar, pero una página personalizada no puede reutilizarlo. Exportarlo cuando haga falta.
