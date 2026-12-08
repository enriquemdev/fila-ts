# Revisión WP2.6 · Búsqueda global y soft deletes (`@fila-ts/nest` + `@fila-ts/core` + `@fila-ts/react` + ejemplo)

- **Alcance**: el código de WP2.6 tal como está en `main` (`d8adb16`), después de WP2.7 (file upload),
  WP2.9 (campos virtuales, scope de options por relación) y WP2.12 (fixes de 2.2/2.4). Merge original:
  `d766035` (commits `66af58a`, `2d94529`, `0752ee9`, `4d255bf`; después `dbcb474`). Archivos:
  `packages/nest/src/search/**`, `restore`/`forceDelete` en `packages/nest/src/actions/actions.service.ts`,
  la papelera en `packages/nest/src/module/resource.service.ts` y en `packages/nest/src/query/compile.ts`
  (`activeWhere`, `trashedWhere`, `compileTrashed`, `globalSearch`, `compileOptionsQuery`),
  `packages/core/src/protocol/global-search.ts`, `trashed` de `query-string.ts`, `softDeletes`/`globalSearch`
  de `define-resource.ts`/`derive-f2.ts`, `packages/react/src/search/**`, la papelera de `ResourceTable` y
  `action-access.ts`, `getMany` del data provider, el ejemplo (`Customer.deletedAt`, `customers`) y sus tests.
- **Revisor**: revisión independiente (otra lane, sin contexto de la implementación). Fecha: 2026-12-07.
  Reviewer: independent review lane.
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún Blocker. Un Serious (**S1**: `forceDelete` no borra los
  archivos del registro, que siguen descargables por su URL de capacidad) debe corregirse antes de que Prime
  D2D combine soft deletes con campos `file`. El núcleo resistió los ataques: la búsqueda global respeta
  `viewAny`, scope, papelera y whitelist, escapa `LIKE` y está acotada; la papelera se trata según §18 en
  todas las rutas (show, update, delete, actions, relaciones, options, getMany, búsqueda) y `restore`/
  `forceDelete` comprueban scope, policy (falla cerrado) y estado. Los Minor son de abilities en la
  papelera, accesibilidad/UX del Cmd+K, índices únicos y documentación.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --concurrency=2` | ✅ **27/27** tareas. Unit: core **613**, nest **368**, react **612 + 3 expected fail** (615, los 3 de este review), example-resources **31**, contract-tests **4**, example-api **6**. |
| `pnpm e2e` (DBngin :5432, `fila_test_rv256`, puertos 4830/3830, `.next-e2e-rv256`) | ✅ nest integración **68/68**; API (supertest) **340 + 3 expected fail** (343, 26 archivos); Playwright **63/63**. |
| API manual (`fila_dev_rv256`, seed estándar, puerto 4840) | 61 ataques HTTP de una petición (26 de búsqueda global, 35 de papelera/restore/forceDelete/`trashed`). Resultados en §5. |
| Tests nuevos | 3 archivos, 13 tests: 6 `it.fails` (hallazgos) + 7 que fijan lo verificado. Cada `it.fails` se ejecutó también como `it` para comprobar que falla **en la aserción del hallazgo** (archivo guardado, fila borrada; `update: true`; `tabIndex` 0; `aria-required-children`; `go` llamado), no por otra causa. |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **S1** | Serious | `packages/nest/src/actions/actions.service.ts:266-276` (fila), `:340-346` (bulk); compárese `packages/nest/src/module/resource.service.ts:348-350` | `forceDelete` borra la fila pero nunca los archivos de sus campos `file`: quedan en el storage para siempre y siguen descargables por su URL de capacidad (`GET /api/uploads/:key` en el ejemplo, URLs prefirmadas en un adapter S3). "Borrar definitivamente" no borra. |
| **M1** | Minor | `packages/nest/src/policy/policy.ts:126` (`recordAbilities`); `packages/react/src/routing/route-access.tsx:30-31` | `$abilities` es solo la policy: un registro en la papelera dice `update`/`delete: true` (PATCH/DELETE → 404, §18.5) y uno activo `restore`/`forceDelete: true` (→ 404). El panel oculta los botones por `appliesTo`, pero la ruta Edit (que mira `$abilities.update`) se abre para un registro en la papelera, con sus relation managers en modo escritura (WP2.5 M2), y guardar da 404. |
| **M2** | Minor (a11y) | `packages/react/src/search/global-search.tsx:280-301`, `:326-337`; `global-search.test.tsx` (último test) | Cmd+K: (a) las opciones son `<button>` en el orden de Tab (el patrón combobox deja el foco en el input; `tabIndex` debe ser -1); (b) los estados "Type at least…", "Searching…", "No results", error son `<p>` dentro de `role="listbox"` → axe `aria-required-children`; (c) el test de axe existente analiza `container`, pero el diálogo está en un portal: no comprueba nada del palette. |
| **M3** | Minor (UX) | `global-search.tsx:157`, `:201-207` | Enter durante el debounce abre un resultado de la **consulta anterior**: con "ada" en pantalla, escribir "z" y Enter antes de 200 ms navega a Ada Lovelace aunque "adaz" no case con nada. |
| **M4** | Minor (doc/ejemplo) | `apps/example-api/prisma/schema.prisma:51` (`email @unique`); `docs/protocol.md:1000-1004` (§18.4) | Con un índice único completo, un registro en la papelera bloquea su clave: crear un customer con el email de uno borrado → 422 "Has already been taken" por una fila que la lista por defecto no muestra; y el 422 de `restore` (§18.4) nunca puede darse en el ejemplo. Ni el protocolo ni `usage.md` recomiendan índices únicos parciales (`WHERE "deletedAt" IS NULL`, que Prisma no expresa en el schema: SQL en la migración). |
| **M5** | Minor (doc) | `docs/usage.md` (sin secciones); `docs/protocol.md:466-470` (§11.2); `packages/nest/src/contracts.ts:115-126` | `usage.md` no explica `softDeletes` (columna, hooks `beforeRestore`/`afterRestore`, abilities `restore`/`forceDelete*`, filtro Trash, `getMany` con `trashed=with`) ni `globalSearch` (`recordTitle` obligatorio, `fields`/`details`/`limit`, Cmd+K). §11.2 y `ResourceScope` no listan las operaciones nuevas `search`, `restore`, `forceDelete` (ni `relation`/`action`). |
| **M6** | Minor (diseño) | `packages/nest/src/search/search.service.ts:65-74`; `global-search.tsx:176-186` | Los resultados no llevan ability por registro: uno cuyo `view` niega la policy enlaza a una View que responde 403 (en las listas ese enlace se deshabilita, §12.5). Y un resource "solo lookup" (`navigation.hidden`, §12.2) con `globalSearch` aparece en el Cmd+K. |
| N1 | Nit (mantenimiento) | `search.service.ts:84-98`, `:203-216`, `:162-201` | Reimplementa `resolveScope` y `delegateOf` (los helpers comunes de `runtime-helpers.ts`, objetivo de WP2.2 M6) y duplica el orden de `navigationFromResources` de React. Hoy equivalentes; mover el orden a `@fila-ts/core` y usar los helpers. |
| N2 | Nit | `search.service.ts:125-134` | Dos `details` con la misma etiqueta (`email` y `customer.email` → "Email") se pisan: sale solo el último. Comprobarlo al arrancar o prefijar con la relación. |
| N3 | Nit (rendimiento) | `search.service.ts:62-80`; `packages/core/src/protocol/global-search.ts:26` | El servidor acepta `q` de 1 carácter (el mínimo de 2 es solo del cliente) y ejecuta un `ILIKE '%…%'` por resource, en serie, sin timeout de sentencia. Acotado (≤ 8 términos, ≤ 255 caracteres, `limit` por resource), pero cada pulsación son N escaneos completos en tablas grandes: documentar `pg_trgm` (GIN) y valorar el mínimo en el servidor. |
| N4 | Nit | `search.service.ts:65-68` | Un `scope` o `viewAny` que lanza en un resource tumba toda la búsqueda (conforme a "si lanza, la petición se aborta", pero un resource mal configurado deja sin Cmd+K a todos). |
| N5 | Nit (tests) | `apps/example-api/test/fila-global-search.e2e-spec.ts:199-201` | Crea un `User` que nadie borra y `seedFila` no trunca `User`: re-ejecutar esa suite (o cualquier subconjunto sin las suites posteriores que truncan `User`) en la misma BD falla con P2002 (`User_email_key`). El `pnpm e2e` completo pasa porque `fila-uploads`/`fila-virtual-fields`/`users` truncan después. |
| N6 | Nit (tests) | `packages/nest/src/query/compile.ts:406` | El `?? 'without'` de `compileTrashed` es código muerto desde HTTP (`parseListQuery` ya pone el default, `query-string.ts:151`): su mutación sobrevive a todo. Bien como defensa en profundidad; el test unitario pasa siempre por `parseListQuery`. |
| N7 | Nit (doc) | `resource.service.ts:331-346`; `actions.service.ts:266-276` | `beforeDelete`/`afterDelete` corren en el soft delete (`operation: 'delete'`) y otra vez en el `forceDelete` (`'forceDelete'`): un hook escrito para borrado físico (limpieza, revocar accesos) se ejecuta dos veces en la vida del registro. Documentarlo con `operation`. |
| N8 | Nit | `actions.service.ts:312-319` | Un `restore` bulk que choca con un índice único parcial devuelve 422 `unique` con el error en el campo (`errors.phone`) sin decir qué registro: en bulk, mejor `_form`. |
| N9 | Nit | `global-search.tsx:231-233` | El atajo se muestra como `⌘K` también en Windows/Linux (donde es Ctrl+K). |

### S1 · `forceDelete` deja los archivos del registro (Serious)

- **Código**: `softDeleteRow` (`actions.service.ts:266-276`) y `softDeleteBulk` (`:340-358`) hacen
  `delete`/`deleteMany` y los hooks, pero no llaman a `FilaUploadService.deleteKeysForRecord` (el servicio ni
  siquiera se inyecta en `FilaActionsService`). `remove` sí lo hace para resources sin soft deletes
  (`resource.service.ts:348-350`), y el soft delete los conserva a propósito (un `restore` los necesita), así
  que en un resource con soft deletes **ninguna** operación borra nunca sus archivos.
- **Reproducción** (`apps/example-api/test/fila-force-delete-files.review-wp2.6.e2e-spec.ts`, 2 `it.fails`):
  resource con `softDeletes: true` y un campo `file`; subir un PNG, crear el registro, `DELETE` (soft: el
  archivo sigue, correcto) y `POST /actions/forceDelete` con `{ id }` o `{ ids }` → la fila desaparece y
  `storage.read(key)` sigue devolviendo el archivo.
- **Impacto**: el usuario cree haber borrado definitivamente (p. ej. una foto o un documento de un cliente
  de D2D) y el archivo sigue en el storage indefinidamente, accesible sin sesión para quien conserve la URL
  (historial, logs, un enlace compartido; el `UploadsController` del ejemplo sirve por clave sin auth, que
  es el modelo documentado de "clave = capacidad"). Coste de almacenamiento aparte. Es un cruce WP2.6 × WP2.7
  (WP2.7 se mergeó después y no cableó `forceDelete`).
- **Fix sugerido**: inyectar `FilaUploadService` (`@Optional()`) en `FilaActionsService`, juntar los
  registros borrados de verdad (los `deletedRecords` que ya calcula el bulk; el `record` de la fila) y,
  **después del commit**, `deleteKeysForRecord` para cada uno (best effort, como `remove`). Para la lane de
  revisión de WP2.7: el `bulkDelete` físico (`resource.service.ts:435-449`) tampoco limpia archivos.

### M1 · Abilities que ignoran la papelera (Minor)

- **Reproducción** (test `it.fails` en `fila-search-soft-deletes.review-wp2.6.e2e-spec.ts`): soft-delete el
  customer 1; `GET /customers/1` → `$abilities: { update: true, delete: true, restore: true, forceDelete: true }`;
  `PATCH /customers/1` → 404. `GET /customers/2` (activo) → `restore: true, forceDelete: true`; las dos
  actions → 404. En el panel: `/admin/customers/1/edit` se abre (route-access solo mira `update`).
- **Impacto**: sin fuga ni escritura indebida (el servidor responde 404), pero la API miente a sus clientes
  (§12.4 promete "lo que el usuario puede hacer") y el panel ofrece una página Edit que no puede guardar.
- **Fix sugerido**: en `recordAbilities`, con `resource.softDeletes`, combinar la policy con el estado:
  en la papelera `update`/`delete`/actions custom de fila `false`; activo `restore`/`forceDelete` `false`.
  Documentarlo en §12.4/§18.5. Alternativa mínima en el panel: `edit` prohibido si `isTrashed(record)`.

### M2 / M3 · Cmd+K (Minor)

- Tests `it.fails` en `packages/react/src/search/global-search.review-wp2.6.test.tsx`. Con resultados, axe
  sobre el diálogo pasa; en el estado vacío falla `aria-required-children`.
- **Fix sugerido**: `tabIndex={-1}` en las opciones (o `<div role="option">` con `onMouseDown`), los
  mensajes de estado fuera del `role="listbox"` (un `role="status"` hermano, con el listbox vacío oculto o
  con `aria-expanded=false`), axe sobre `document.body`/el diálogo; y en `Enter`: si `draft` no es la
  consulta aplicada (`normalize(draft) !== query`), hacer `flush(draft)` y no seleccionar.

---

## 3. Lo revisado y correcto (el siguiente revisor puede saltarlo)

**Búsqueda global (§17)**
- `parseGlobalSearchQuery`: `q` obligatorio, recortado, ≤ 255 caracteres (contados como zod), sin NUL,
  ≤ 8 términos distintos (los repetidos se deduplican antes de contar), cualquier otro parámetro, arrays
  (`q[]`) o repetidos → 400, errores acotados a 20.
- Participan solo `controller !== false` con `globalSearch` (y `recordTitle`); `viewAny` por resource antes
  de consultar (un denegado no cuesta nada ni deja grupo: sin oráculo entre "denegado" y "sin resultados");
  scope con `operation: 'search'` (pasa por `assertWhere`); papelera excluida; `splitSearchTerms` de cada
  resource; orden `recordTitle` asc + `id`; `take: limit` (1…`MAX_GLOBAL_SEARCH_LIMIT`, comprobado al
  definir).
- `LIKE` escapado: `%`, `_`, `\` y `%%%…` (255) casan literalmente (verificado por HTTP y en el test nuevo:
  `%` solo encuentra "Percent 100% Real", `_` solo "Under_score Person"); emoji, acentos y RLO sin error.
- Solo campos de la whitelist: `fields` y `details` pasan por `entry`/`describe`, que exigen una clave del
  `schema` (propio o del destino de la relación) y, con metadata, una columna real; un virtual (§19.1) o
  `passwordHash` no pueden ser campo ni detalle. Respuesta: exactamente `{ id, title, details }` con las
  etiquetas declaradas, `null` omitidos, truncado a 1 020 unidades UTF-16 sin partir surrogates, validada
  por `globalSearchResponseSchema` (test nuevo).
- Controlador bajo `FilaGuard` (401) y `FilaExceptionFilter`; `_search` no choca con un resource.

**Soft deletes (§18)**
- `trashed`: solo `without|with|only`, una vez, sin arrays ni mayúsculas ni espacios; 400 en resources sin
  soft deletes (también en listas de relation managers) y en `options`; vacío = `without` (§5.2).
- Lista por defecto sin papelera; `with`/`only` correctos; `getMany` con `trashed=with` solo para resources
  con soft deletes.
- `GET /:id` y padre de relation manager admiten la papelera **dentro del scope**; `PATCH`, `DELETE`,
  actions custom → 404; una action custom que manda el registro a la papelera responde sin `record`.
- `DELETE`/bulk delete: soft delete solo de activos (repetir → 404 / no cuenta), `operation`
  `delete`/`bulkDelete`, hooks con el registro ya sellado, archivos conservados.
- `options/:relation`: `?search=` y sin parámetros excluyen la papelera; `?ids=` la incluye (etiquetas);
  FK a un destino en la papelera → 422 "does not exist" (mismo mensaje que fuera del scope: sin oráculo).
- Búsqueda global sin papelera; relaciones embebidas sin filtrar (§18.5).
- `restore`/`forceDelete`: envelope estricto (`{ id }` o `{ ids }`, ids con el codec, `ids: []` → 422);
  404 en resources sin soft deletes; scope + papelera antes que la policy (activo o fuera del scope → 404 /
  no cuenta, **ahora con test**); abilities `restore`/`forceDelete` (fila) y `restoreAny`/`forceDeleteAny`
  + la de registro (bulk, `skipped`); con policy, una regla ausente **deniega** (falla cerrado, §12.2; sin
  policy y sin `strictPolicies`, permitido como todo built-in); `RepeatableRead`; hooks
  `beforeRestore`/`afterRestore` (`restore`) y `beforeDelete`/`afterDelete` (`forceDelete`), `afterRestore`
  solo para lo restaurado; P2002 → 422 (fila y bulk: el bulk no restaura nada, test nuevo), P2003 → 409
  (verificado por HTTP con customers con pedidos). La respuesta de `restore` solo trae el registro si el
  usuario puede verlo.
- Arranque: la columna de soft delete debe ser `DateTime?` del `schema` y no puede estar en `input`/`update`.

**Cliente**
- Filtro Trash sincronizado en `?trashed=`, filas atenuadas (`data-trashed`), `restore`/`forceDelete` en fila,
  bulk (según la selección) y cabecera de View, con confirmación; edit/delete ocultos en la papelera por
  `appliesTo`.
- Cmd+K: solo se monta si algún resource con `globalSearch` tiene `viewAny`; mínimo de 2 caracteres; respuesta
  validada con el schema; flechas circulares, Enter, Escape; `combobox` con `aria-controls`/
  `aria-activedescendant`; grupos `role="group"` etiquetados; axe sin violaciones con resultados.

---

## 4. Mutaciones (revertidas localmente, nunca commiteadas)

Misma suite que WP2.5 (unit de `packages/nest`, 289 tests; 5 suites e2e, 71 tests) más los archivos nuevos.
Nota: la primera pasada dio falsos "muertos" por N5 (la suite de búsqueda falla al re-ejecutarse); se repitió
borrando ese `User` antes de cada e2e.

| Mutación | Unit | e2e existentes | Archivos nuevos |
|---|---|---|---|
| M3 quitar `viewAny` de la búsqueda | 1 falla | 1 falla | — |
| M8 quitar el scope de la búsqueda | sobrevive | 1 falla | — |
| M9 quitar "sin papelera" de la búsqueda | 1 falla | 1 falla | — |
| M4 default `trashed` → `with` en el compilador | sobrevive | **sobrevive** (N6, código muerto) | — |
| M4b default `trashed` → `with` en `parseListQuery` (el real) | 1 falla | 2 fallan | — |
| M5 quitar el scope de `restore`/`forceDelete` (fila) | sobrevive | **sobrevive** | 1 falla |
| M5b quitar el scope de `restore`/`forceDelete` (bulk) | sobrevive | **sobrevive** | 1 falla |
| M6 aceptar FK a un destino en la papelera | sobrevive | 1 falla | — |
| M7 `options ?search=` incluye la papelera | 1 falla | 1 falla | — |
| M10 `PATCH` sobre la papelera | sobrevive | 1 falla | — |

---

## 5. Ataques

61 peticiones manuales (API en `fila_dev_rv256`, puerto 4840) + 3 archivos de tests (≈60 peticiones).

| Ataque | Resultado |
|---|---|
| `q=%`, `_`, `\`, `%%%%`, `a%b`, 255 × `%` | 200, sin resultados (literal) |
| sin `q`, `q=`, `q=  `, `q=a&q=b`, `q[]=a`, `limit=1000`, `trashed=with`, `q=%00` | 400 |
| `q` de 256 caracteres / de 255 | 400 / 200 |
| 10 y 11 términos iguales / 5 distintos | 200 (deduplicados) / 200 |
| 200 emoji, `é`, RLO (U+202E) | 200 |
| rol `viewer` | 200 (customers `viewAny`); `users` (sin `globalSearch`, `viewAny: false`) nunca aparece |
| buscar un customer en la papelera ("Myra") | `{ data: [] }` |
| `DELETE` → `GET` → lista `only` → `PATCH` → `DELETE` otra vez | 200 sellado → 200 → aparece → 404 → 404 |
| `trashed=bogus`, `WITH`, ` with`, repetido, `trashed[]=`; `orders?trashed=with`; `options?trashed=with` | 400 |
| `trashed=` | 200 (default) |
| `restore`/`forceDelete` como `viewer` (fila y bulk) | 403 |
| `restore` de un activo / de uno ya restaurado | 404 |
| `restore` con `id: "5"` / `ids: []` | 422 / 422 |
| bulk delete [5,7,8] con 5 ya en la papelera | `count: 2` |
| bulk restore [5,7,9,999999] | `count: 2, skipped: 0` (activos e inexistentes no cuentan) |
| `forceDelete` de un customer con pedidos (fila y bulk) | 409 |
| `options/customer?ids=5` (en la papelera) / `?search=Theo` (en la papelera) | etiqueta / vacío |
| `POST orders` con `customerId` en la papelera | 422 "does not exist" |
| `POST customers` con el email de uno en la papelera | 422 `unique` (M4) |
| `GET` de uno en la papelera | 200 con `update: true` (M1) |
| e2e: restore/forceDelete fuera del scope (fila y bulk), bulk restore con P2002, `trashed` whitelist, búsqueda literal/scope/`viewAny`/claves, archivos tras `forceDelete` | ver tests |

---

## 6. Calidad de los tests existentes

- `fila-soft-deletes.e2e-spec.ts` es completo en semántica (listas, options, FK, hooks con `operation`,
  P2002/P2003, abilities y `skipped`), pero su usuario `scoped` nunca restaura ni fuerza el borrado: el scope
  de `restore`/`forceDelete` no tenía ningún test (M5/M5b sobrevivían). Cubierto ahora.
- `fila-global-search.e2e-spec.ts`: buena cobertura (orden de navegación, `controller: false`, `viewAny`,
  scope, `limit`, truncado); ver N5 (no re-ejecutable aislada).
- `global-search.test.tsx`: el test de axe no analiza el diálogo (M2c).
- Playwright `search-soft-deletes.spec.ts`: Cmd+K → borrar → papelera → restaurar, con reintento por la
  carrera de hidratación (`dbcb474`).

---

## 7. Notas para la lane de fixes

1. **S1** primero (antes de soft deletes + archivos en D2D); de paso, el `bulkDelete` físico (WP2.7).
2. M1 junto con WP2.5 M2 (Edit de un registro en la papelera).
3. M2/M3: tres `it.fails` listos para voltear.
4. M4/M5: documentación (`usage.md` con secciones de soft deletes y búsqueda global; índices únicos
   parciales en el ejemplo o al menos en la doc; operaciones del scope en §11.2/`ResourceScope`).
5. Para la lane G (visibilidad de campos en lectura): la búsqueda global construye su propio resultado
   (`title`/`details`): cuando exista una policy de lectura por campo, debe aplicarse ahí también, y en
   las listas de relation managers.

Archivos de este review: `apps/example-api/test/fila-search-soft-deletes.review-wp2.6.e2e-spec.ts`,
`apps/example-api/test/fila-force-delete-files.review-wp2.6.e2e-spec.ts`,
`packages/react/src/search/global-search.review-wp2.6.test.tsx`.

---

## Fixes (wp/2.15)

Rama `wp/2.15-relations-search-fixes` (desde `a8eabaa`), junto con los de WP2.5 (`docs/reviews/wp2.5.md`).
**S1** (`forceDelete` y archivos) lo corrige la lane paralela WP2.14; su archivo
`fila-force-delete-files.review-wp2.6.e2e-spec.ts` sigue con sus `it.fails`.

| Hallazgo | Fix | Commit | Test |
|---|---|---|---|
| **M1** abilities que ignoran la papelera | `evaluateRecordAbilities` recibe `trashed` (nuevo en `RecordAbilityOptions`; sin definir = solo la policy, como antes) y `isTrashedRecord(resource, record)` (nuevo en `@fila-ts/core`). En la papelera `update`, `delete` y las actions custom de fila son `false` y `restore`/`forceDelete` según la policy; activo, `restore`/`forceDelete` son `false`; las reglas que no aplican no se llaman. `recordAbilities` de nest y el checker de las actions lo pasan. El panel cierra Edit de un registro en la papelera | `6580159` | `it.fails` → `it` en `fila-search-soft-deletes.review-wp2.6.e2e-spec.ts`; `abilities.test.ts` (estados, reglas no llamadas, compatibilidad); `fila-soft-deletes.e2e-spec.ts` actualizado (los asserts que fijaban el bug); Playwright `search-soft-deletes.spec.ts` |
| **M2** Cmd+K a11y | (a) opciones `tabIndex={-1}` y `onMouseDown` sin foco: el foco queda en el input, la opción activa es `aria-activedescendant` y se desplaza a la vista; (b) el estado vacío ya era válido desde WP2.11 (el `role="listbox"` solo con opciones; `aria-expanded` sigue ahora a ese listbox); (c) el test de axe analiza el diálogo (portal) en sus tres estados, no el `container` | `27b90ff` (axe vacío, igual que `main`), `8a6cd73` | `it.fails` → `it` (2) en `global-search.review-wp2.6.test.tsx`; `global-search.test.tsx`: axe del diálogo en "type at least" / vacío / resultados, foco y clic |
| **M3** Enter durante el debounce | Si el término escrito no es el aplicado, Enter lo busca ya (`flush`) y no abre nada; el siguiente Enter abre su resultado | `8a6cd73` | `it.fails` → `it`; test nuevo (Enter → búsqueda inmediata → Enter abre) |
| **M4** índices únicos y papelera | Migración `20261207220000_customer_email_unique_active`: `Customer_email_key` pasa a ser parcial (`WHERE "deletedAt" IS NULL`). El schema conserva `email @unique` y el índice el nombre de Prisma: `prisma migrate diff` queda vacío (verificado) y el P2002 sigue cayendo en `email`. Patrón documentado en §18.4 y `usage.md` | `f8e5118`, `8ff5966` | `fila-soft-deletes.e2e-spec.ts`: crear con el email de uno en la papelera → 201, segundo activo → 422, `restore` → 422 en `email` |
| **M5** documentación | `usage.md`: secciones "Soft deletes (trash)" y "Global search (Cmd+K)"; §11.2 y `ResourceScope`: todas las operaciones del scope; §12.4 abilities en la papelera; §17 y §18 ampliados | `8ff5966` | — |
| **M6** resultados que enlazan a un 403 | Elegido **filtrar** en el servidor: cada resultado pasa por `view` con el registro de la API y los denegados se omiten (un grupo puede quedar con menos de `limit`). Cubre también los resources "solo lookup" con `globalSearch`. Sin cambio de contrato (`globalSearchResponseSchema` igual). Documentado en §17 | `763e64f` | `search.test.ts` (registro recibido, grupo vacío omitido), `fila-global-search.e2e-spec.ts` (usuario sin `view` de Ada) |
| N5 suite no re-ejecutable | La suite borra el `User` que crea (antes de crearlo y en `afterAll`) | `763e64f` | re-ejecutada dos veces seguidas en la misma BD |
| N7 hooks de delete dos veces | Documentado (§18.3, `usage.md`): mirar `ctx.operation` | `8ff5966` | — |
| N8 bulk restore con P2002 | 422 `unique` con el mensaje en `_form` ("Nothing was restored…"); la fila sigue en el campo | `02173c1` | `fila-search-soft-deletes.review-wp2.6.e2e-spec.ts` (bulk) |
| N9 `⌘K` en Windows/Linux | `Ctrl K` fuera de plataformas Apple (leído tras montar, sin desajuste de hidratación) | `8a6cd73` | — |
| N3 coste | Documentado en §17 y `usage.md` (`pg_trgm` GIN) | `8ff5966` | — |
| N2 etiquetas de `details` repetidas | Documentado en §17 (dar `label` distinto) | `8ff5966` | — |

**Abiertos**

- **S1**: lane WP2.14.
- **N1** (reutilizar `resolveScope`/`delegateOf` en `search.service.ts`) y la comprobación al arrancar de **N2**: se dejan para después de WP2.13, que reescribe la construcción de `title`/`details` en ese archivo (evitar conflictos).
- **N3**: el mínimo de 2 caracteres sigue siendo solo del cliente; imponerlo en el servidor rompería la búsqueda literal de `%`/`_` de un carácter que fija el propio review (cambio de protocolo; decidir en el Gate F2).
- **N4** (un scope que lanza tumba toda la búsqueda): conforme a §11.2; documentado en §17.
- **N6** (`?? 'without'` del compilador): defensa en profundidad, se deja.
