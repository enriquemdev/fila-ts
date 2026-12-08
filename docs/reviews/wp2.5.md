# Revisión WP2.5 · Relation managers (`@fila-ts/nest` + `@fila-ts/react` + ejemplo)

- **Alcance**: el código de WP2.5 tal como está en `main` (`d8adb16`), después de las Olas D–E y de WP2.9
  (soft deletes, file upload, campos virtuales y scope de options por relación). Merge original: `0841bea`
  (commits `5772b31`, `43a6349`). Archivos: `packages/nest/src/relations/relations.service.ts`, la ruta
  `GET :id/relations/:relation` de `packages/nest/src/module/controller.factory.ts`,
  `packages/core/src/resource/relation-managers.ts` y su parte de `derive-f2.ts`/`registry.ts`,
  `packages/react/src/relation-managers/**`, `listPath`/`FILA_LIST_PATH` de
  `packages/react/src/data/data-provider.ts`, `readCreatePrefill` (`packages/react/src/form/form-values.ts`),
  el ejemplo (`customers.relationManagers.orders`) y sus tests.
- **Revisor**: revisión independiente (otra lane, sin contexto de la implementación). Fecha: 2026-12-07.
  Reviewer: independent review lane.
- **Veredicto**: **LISTO**. Ningún Blocker ni Serious. El endpoint resistió todos los ataques de
  autorización (scope y policy del padre antes que nada, scope y `viewAny` del destino, condición de FK no
  eliminable, whitelist y topes del destino, orden 401 → 404 → 403 → 400) y las escrituras desde el manager
  pasan por los endpoints del destino con todas sus garantías. Quedan tres Minor (UX tras crear, la página
  Edit de un padre en la papelera, documentación) y Nits; ninguno bloquea a Prime D2D.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --concurrency=2` | ✅ **27/27** tareas. Unit: core **613**, nest **368**, react **612 + 3 expected fail** (615; los 3 son de WP2.6), example-resources **31**, contract-tests **4**, example-api **6**. |
| `pnpm e2e` (DBngin :5432, `fila_test_rv256`, puertos 4830/3830, `.next-e2e-rv256`) | ✅ nest integración **68/68**; API (supertest) **340 + 3 expected fail** (343, 26 archivos); Playwright **63/63**. |
| API manual (`fila_dev_rv256`, seed estándar, puerto 4840) | 21 ataques HTTP de una petición sobre `GET /:resource/:id/relations/:relation` y las escrituras del manager (§5). |
| Tests nuevos | `apps/example-api/test/fila-relations.review-wp2.5.e2e-spec.ts`: 6 tests (≈40 peticiones) que fijan lo verificado. Ningún `it.fails`: no hay Blocker/Serious, y los Minor son de UX/documentación (sin test barato que no prescriba la implementación). |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **M1** | Minor (UX) | `packages/react/src/form/resource-form.tsx:164` (`redirect = 'list'`); `packages/react/src/relation-managers/relation-managers.tsx:154-156` | Crear desde el manager abre el create del destino y, al guardar, redirige a la **lista del destino** (`/admin/orders`): el usuario pierde el padre y tiene que volver a buscarlo. |
| **M2** | Minor (UX, cruce con WP2.6) | `packages/react/src/routing/route-access.tsx:30-31`; `relation-managers.tsx:151` | La página Edit de un padre **en la papelera** se abre por URL (su `$abilities.update` es `true`, ver WP2.6 M1) y monta los relation managers en modo escritura: "New order" rellena la FK de un padre en la papelera (→ 422 siempre), y guardar el padre da 404. |
| **M3** | Minor (doc) | `docs/usage.md` (sin sección); `docs/protocol.md:466-470` (§11.2); `packages/nest/src/contracts.ts:115-126` (`ResourceScope`) | `usage.md` no explica los relation managers (ni `hasMany`, ni `inverse`, ni el TS7022 del ciclo, ni `readOnlyOnView`). §11.2 y el JSDoc de `ResourceScope` no listan `operation: 'relation'`: un host cuyo scope solo restringe `list`/`get` deja ver todos los hijos por el manager. |
| N1 | Nit (tests) | `packages/nest/src/relations/relations.test.ts:84-95,132-150` | El test unitario de "scope del padre primero" comprueba que se llama al scope, no que su `where` llegue a `findFirst` (el Prisma falso devuelve la fila igual): la mutación "quitar el scope del padre" sobrevive a los unit tests; solo la matan los e2e. |
| N2 | Nit (UX) | `relation-managers.tsx:166-187` | El manager reutiliza la tabla del destino tal cual: el filtro `customer` y la columna `customer.name` (la FK inversa, siempre el padre) son ruido dentro del manager. Filament oculta la columna inversa. |
| N3 | Nit | `relations.service.ts:66` | El 404 de un manager inexistente repite el nombre pedido (`"__proto__" is not a relation manager of customers`). JSON, sin XSS; igual que `options/:relation`. |
| N4 | Nit (diseño) | `relation-managers.tsx:154-156` + `docs/protocol.md` §19.3 | Con un scope de options por relación, un padre que no es elegible (customer con email `.invalid` en el ejemplo) sigue mostrando "New order": todo create desde ahí acaba en 422. |
| N5 | Nit (adelanto) | — | Para lanes futuras: el botón de export CSV de WP2.10 (aún sin merge) dentro de un manager debe exportar **la lista del manager** (con la condición del padre), no la lista entera del destino; la visibilidad de campos en lectura (lane G) debe aplicarse también a las listas de relation managers. |

**No implementado (no atacable)**: §16 solo define `hasMany`. No hay `belongsToMany` (attach/detach) ni
associate/dissociate; los ataques del brief sobre "attach de ids fuera del scope" no aplican. Cuando se
añadan, deben pasar por el scope del destino como la FK de un `belongsTo` (§11.2).

### M1 · Crear desde el manager pierde el contexto del padre (Minor, UX)

- **Reproducción**: `/admin/customers/1/edit` → "New order" → completar el wizard → "Create". La URL acaba en
  `/admin/orders` (lo fija el propio Playwright existente: `apps/example-web/e2e/relation-managers.spec.ts:178`,
  `toHaveURL(/\/admin\/orders$/)`, y luego navega a mano de vuelta al customer).
- **Impacto**: en un flujo de D2D ("añadir visita/venta a este cliente") el usuario sale del cliente en cada
  alta. Filament crea en un modal sin salir de la página.
- **Fix sugerido**: que `relationCreateHref` añada un retorno (`?<fk>=<id>&returnTo=<path del padre>`,
  validado como ruta interna del panel) y que `ResourceForm` lo use como destino tras crear; o un modal de
  create dentro del manager (más trabajo, más fiel a Filament).

### M2 · Edit de un padre en la papelera (Minor, UX; causa en WP2.6 M1)

- **Reproducción**: soft-delete el customer 1 y abrir `/admin/customers/1/edit`. `useRouteAccess` solo mira
  `$abilities.update`, que el servidor devuelve `true` para un registro en la papelera. El form y el manager
  de orders se montan en modo escritura (`page === 'edit'` → `readOnly = false`).
- **Impacto**: botones que siempre fallan (crear un hijo → 422 "The selected customer does not exist";
  guardar → 404). Sin fuga ni escritura indebida: el servidor rechaza todo.
- **Fix sugerido**: el de WP2.6 M1 (abilities que reflejan la papelera), o en el panel: `edit` prohibido si
  `isTrashed(resource, record)` y managers en solo lectura en la View de un registro en la papelera.

### M3 · Documentación (Minor)

- `docs/usage.md` es el documento de "cómo añadir un resource" que enlaza `CLAUDE.md`, y no menciona
  `relationManagers`. Falta: declarar `hasMany(() => target, { inverse })`, el ciclo ESM/TS7022
  (`(): AnyResource => orders` y `customerId: intId().schema` en `orders.ts`), que el destino debe estar
  registrado con la misma instancia (o `controller: false` = solo lectura), `pages`/`readOnlyOnView`, el
  prefill `?<fk>=<id>` y que las escrituras usan la policy/scope del destino.
- `docs/protocol.md` §11.2 y el JSDoc de `ResourceScope` describen las operaciones de Fase 1; Fase 2 añadió
  `relation` (scope del destino en la lista del manager), `search`, `restore`, `forceDelete` y `action`.
  Recomendar expresamente que un scope no dependa de `operation` salvo para **estrechar**, y listar todas.

---

## 3. Lo revisado y correcto (el siguiente revisor puede saltarlo)

**Servidor (`relations.service.ts`)**
- Orden exacto de §16: manager en la whitelist (404, propiedad propia: `__proto__`, `constructor`,
  `toString` → 404) → `:id` con el codec del padre (404 para `abc`, `007`, `-1`, ` 1`, `2147483648`) →
  padre dentro de **su** scope con `operation: 'get'` (404) → `view` del padre (403) → `viewAny` del destino
  (403) → query string contra la whitelist del destino (400). El scope del padre se evalúa antes que
  cualquier policy: un padre fuera del scope es 404 aunque la policy fuera a negar (nunca lo revela).
- Padre en la papelera aceptado (§18.5) **solo dentro de su scope** (fuera → 404; test nuevo).
- La condición `{ [foreignKey]: parentId }` se combina con AND con el scope del destino
  (`operation: 'relation'`) dentro del `where` compilado: ningún filtro la quita (`eq`/`ne`/`in`/`or` sobre
  `customerId`, filtro por `customer.name` → 400, parámetro crudo `?customerId=` → 400).
- Whitelist y topes del destino: `perPage=101` → 400, `page=100000` → `{ data: [], total }`, `sort=notes` y
  filtros no declarados → 400, `search` con `%`, `_`, `\` literal (§5.6), `trashed` solo si el destino tiene
  soft deletes (400 en `orders`), parámetros desconocidos (`select=`) → 400.
- `findMany` + `count` en una transacción `RepeatableRead` (total coherente). Sin N+1: 3 sentencias por
  petición (padre, página, count) más la relación embebida de Prisma; los `$abilities` son llamadas a la
  policy en memoria, no consultas.
- `$abilities` del destino por fila; `listRecordAbilities: false` los omite; destino `controller: false` →
  todos `false` (solo lectura) y sigue exigiendo `viewAny`.
- Respuesta: solo claves del `schema` del destino + la relación embebida (`customer: { id, name }`) +
  `$abilities` (test nuevo). Los virtuales (§19.1) no pueden estar en el `schema`, así que nunca salen.

**Escrituras desde el manager** (todas por los endpoints del destino)
- Crear un hijo bajo un padre fuera del scope (prefill `?customerId=` forjado): 422 en `customerId`.
- Mover un hijo a otro padre: fuera del scope → 422; a un padre en la papelera → 422; dentro del scope →
  200 y el hijo cambia de manager (test nuevo).
- PATCH/DELETE/action/bulk delete sobre un hijo fuera del scope del destino: 404 / `count: 0`.
- Scope de options por relación (§19.3) aplicado igual en el create del manager.

**Cliente**
- `listPathMeta` usa un `Symbol` (no un string de `meta` que Refine mezcla con la query string) y
  `resolveCustomUrl` rechaza query/hash: no hay inyección de ruta desde la URL del panel.
- `syncWithUrl: false`: el estado del manager no pisa la URL del padre; la clave de React Query incluye el
  `listPath` (Refine copia `meta` en los `params` de la clave), así que dos managers no comparten caché, y las mutaciones del destino invalidan las listas de
  los managers (prefijo por resource).
- `readCreatePrefill` solo lee campos `belongsTo` y los parsea con el codec del destino; valores inválidos o
  claves ajenas se ignoran. El servidor valida la FK igualmente.
- Manager omitido si `_me` niega `viewAny` del destino; espera a `_me` (sin 403 ni parpadeo de enlaces);
  destino ausente de `FilaPanel.resources` o de `_me` → solo lectura sin enlaces.
- `aria-labelledby` del `<section>` con el `<h2>` y `tableLabel` en la tabla.

---

## 4. Mutaciones (revertidas localmente, nunca commiteadas)

Suite usada: unit de `packages/nest` (`src/relations src/search src/query src/actions src/module`, 289
tests) y e2e `fila-relations`, `fila-global-search`, `fila-soft-deletes`, `fila-policies`, `customers`
(71 tests), más el archivo nuevo.

| Mutación | Unit | e2e existentes | Archivo nuevo |
|---|---|---|---|
| M1 quitar el scope del padre (`where: { id }`) | **sobrevive** (N1) | 1 falla | 2 fallan |
| M2 quitar la condición de FK del padre | 1 falla | 6 fallan | — |
| M11 quitar `viewAny` del destino | 1 falla | 2 fallan | — |
| M12 quitar `view` del padre | 1 falla | 1 falla | — |

---

## 5. Ataques

21 peticiones manuales contra la API (`fila_dev_rv256`, puerto 4840) + 6 escenarios e2e (≈40 peticiones).
Todas con el resultado esperado:

| Ataque | Resultado |
|---|---|
| `perPage=101` / `page=100000` | 400 / 200 vacío con `total` |
| `?customerId=3` (parámetro crudo) / `?select=passwordHash` | 400 / 400 |
| `sort=customer.name` (columna ordenable del destino) | 200 |
| filtro `notes` (no filtrable) | 400 con la lista de filtrables |
| `search=%` / `search=_` | 200, 0 filas (literal) |
| manager inexistente: `customer`, `__proto__`, `constructor`; ruta extra `/orders/extra` | 404 |
| manager de otro resource (`orders/1/relations/orders`, `users/1/relations/orders`) | 404 |
| `POST` a la ruta del manager | 404 (solo lectura) |
| ids `2147483648`, `-1`, `%201` | 404 |
| rol `viewer` | 200 (lee) |
| `trashed=with` (destino sin soft deletes) | 400 |
| padre en la papelera (customer 5) | 200 |
| e2e: 401 → 404 → 403 → 400; padre en la papelera dentro/fuera del scope; FK forjada / mover hijo fuera del scope / a la papelera / dentro del scope; PATCH/DELETE/action/bulk sobre hijo fuera del scope; claves de la respuesta | todo conforme |

---

## 6. Calidad de los tests existentes

- `fila-relations.e2e-spec.ts` cubre bien el núcleo (scope del padre, `view`, `viewAny`, FK no eliminable con
  cuatro operadores, `controller: false`, `listRecordAbilities: false`).
- Huecos (cubiertos por el archivo nuevo): padre en la papelera **fuera** del scope, escrituras del manager
  (crear/mover hijos), y el orden completo con usuario sin `view` y query inválida.
- `relations.test.ts`: ver N1.
- Playwright `relation-managers.spec.ts`: cubre View (solo lectura, búsqueda, paginación) y Edit (prefill y
  alta). No cubre que las mutaciones dentro del manager refresquen la lista (verificado por lectura: las
  claves de Refine tienen el resource como prefijo).

---

## 7. Notas para la lane de fixes

1. M1 y M2 son de UX y se pueden juntar con WP2.6 M1 (abilities en la papelera).
2. M3: una sección "Relation managers" en `usage.md` con el ejemplo de `customers ↔ orders` y la lista de
   operaciones del scope en §11.2 / `ResourceScope`.
3. N1: hacer que el `findFirst` falso del test unitario filtre por el `where` recibido (o comprobar
   `calls.teamFindFirst.mock.calls[0][0].where`).

---

## Fixes (wp/2.15)

Rama `wp/2.15-relations-search-fixes` (desde `a8eabaa`), junto con los de WP2.6 (`docs/reviews/wp2.6.md`).

| Hallazgo | Fix | Commit | Test |
|---|---|---|---|
| **M1** crear desde el manager pierde el padre | "New <destino>" añade `returnTo=<View/Edit del padre>`; `ResourceForm` (create) vuelve ahí al guardar y en "Cancel". `resolveReturnPath` (export nuevo de `@fila-ts/react`, con `RETURN_TO_PARAM`) solo acepta una página `show`/`edit` del panel y reconstruye la URL desde la ruta parseada: un valor forjado (otro origen, `//`, query, hash, ruta inexistente, create/list) cae a la lista. `relationCreateHref` gana un 6.º parámetro opcional `returnTo` | `fc0c7ee`, `509aba6` | `routes.test.ts` (`resolveReturnPath`, 2 tests, 21 valores forjados), `relation-managers.test.tsx` (vuelta al padre, `returnTo` forjado), Playwright `relation-managers.spec.ts` (alta desde Edit → vuelve a `/admin/customers/:id/edit` con el pedido en el manager) |
| **M2** Edit de un padre en la papelera | Causa en WP2.6 M1 (abilities según la papelera: `update: false`). Además, en el panel: la ruta Edit se cierra si el registro cargado está en la papelera aunque un servidor anterior diga `update: true`, y `ResourceRelationManagers`/`RelationManagerTable` aceptan `readOnly`, que View y Edit ponen para un padre en la papelera (sin crear, editar ni actions) | `6580159`, `fc0c7ee` | `relation-managers.test.tsx` (padre en la papelera: View sin escrituras, Edit "Not allowed"; mutaciones de `readOnly` y de route-access matan el test), Playwright `search-soft-deletes.spec.ts` (Edit de un customer en la papelera cerrado) |
| **M3** documentación | `usage.md`: sección "Relation managers" (`hasMany`, `inverse`, el ciclo ESM y TS7022, registro con la misma instancia / `controller: false`, orden del servidor, escrituras y `returnTo`, casos de solo lectura, scope `relation`). `protocol.md` §11.2 y el JSDoc de `ResourceScope`: tabla de todas las operaciones (`relation`, `search`, `restore`, `forceDelete`, `action`…) y la recomendación de estrechar solo; §16: `returnTo` y padre en la papelera | `8ff5966` | — |
| N1 el unit test del scope del padre | El test comprueba que el `where` del `findFirst` del padre lleva el `where` del scope y el id: la mutación "leer el padre solo por id" ya falla en unit | `f0f75e9` | `relations.test.ts` (mutación verificada) |
| N5 export dentro de un manager | Ya resuelto al mergear WP2.10: `ResourceTable` no ofrece el export cuando lista otra ruta (`listPath`) | — | — |

**Abiertos**

- **N2** (columna/filtro de la FK inversa dentro del manager): necesita una opción de `ResourceTable` para ocultar columnas y filtros (copiar el resource congelado rompe las comprobaciones por identidad). Propuesta para el Gate F2 / Fase 3.
- **N3** (el 404 repite el nombre pedido): sin riesgo (JSON, igual que `options/:relation`); se deja.
- **N4** (padre no elegible por el scope de options sigue mostrando "New"): requiere evaluar el scope de options por relación en el cliente; se deja documentado en la revisión.
- La lista del manager seguirá a la visibilidad de campos en lectura de WP2.13 (lane en paralelo).
