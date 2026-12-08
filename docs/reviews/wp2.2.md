# Revisión WP2.2 · Actions (`@fila-ts/nest` + `@fila-ts/core` + `@fila-ts/react` + ejemplo)

- **Alcance**: el código de WP2.2 tal como está en `main` (`47f3bd6`), después de las Olas C–E que tocaron
  `actions/**` (WP2.6: `restore`/`forceDelete`, papelera; WP2.5/2.6: `action-buttons.tsx`,
  `use-action-runner.ts`). Merge original: `41af559` (commits `615c79f`, `38d4b47`, `a6a5bfd`, `9fc197e`,
  `ae06aef`, `117949c`). Archivos: `packages/nest/src/actions/actions.service.ts`,
  `packages/core/src/{resource,protocol}/actions.ts`, `packages/core/src/resource/form-rules.ts`,
  `packages/nest/src/policy/policy.ts`, `packages/react/src/actions/**`, `packages/react/src/table/resource-table.tsx`
  (botones), `apps/example-{api,resources}` (orders) y sus tests.
- **Revisor**: revisión independiente (otra lane, sin contexto de la implementación). Fecha: 2026-12-07.
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún bloqueante. Dos hallazgos serios de autorización/datos
  (**S1**, **S2**) deben corregirse antes de que Prime D2D use actions de cabecera o roles con `view`
  restringido; los menores son de UX/a11y y documentación. El núcleo (orden de errores, envelope estricto,
  `visible` impuesto, reglas de form, transacción `RepeatableRead`, resultados de handler validados) está
  bien hecho y resistió los ataques.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --force` | ✅ **27/27** tareas. Unit: core **568**, nest **353**, react **578 + 2 expected fail** (580), example-resources **31**, contract-tests **4**, example-api **1**. (Con la máquina muy cargada, la primera pasada tuvo 18 timeouts en tests de React ajenos a WP2.2; pasan solos y en la pasada final.) |
| `pnpm e2e` (DBngin :5432, `fila_test_rv22`, puertos 4824/3824, `.next-e2e-rv22`) | ✅ nest integración **68/68**; API (supertest) **272 + 3 expected fail** (275, 18 archivos); Playwright **58/58** (incluye los 2 `test.fail`). |
| API manual (`fila_dev_rv22`, seed estándar, puerto 4834) | 51 ataques HTTP de una petición + 4 escenarios de concurrencia (18 peticiones paralelas). Resultados en §5. |
| Tests nuevos | 3 archivos, 15 tests: 7 `it.fails`/`test.fail` (hallazgos) + 8 que fijan lo verificado. Cada `fails` se ejecutó también como test normal para comprobar que falla **en la aserción del hallazgo**, no por otra causa. |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **S1** | Serious | `packages/nest/src/actions/actions.service.ts:130-131`, `:514-522`; `packages/nest/src/contracts.ts:179`; `apps/example-api/src/fila/order-actions.ts:29`; `docs/usage.md:434,444` | Las actions **header** nunca evalúan el `scope` y ningún handler recibe el scope: un handler que lee el resource ve filas de otros tenants; un scope que rechaza al usuario no se consulta. |
| **S2** | Serious | `actions.service.ts:364-381` (`row`) | La respuesta de una row action devuelve el registro completo a un usuario al que la policy le niega `view` (y `viewAny`): `GET /:id` → 403, la action → 200 con el registro. |
| **M1** | Minor | `packages/react/src/table/resource-table.tsx:364-370` | Los botones de row action de la tabla nunca reciben `busy`: una action sin form ni confirmación se ejecuta una vez por clic (doble envío) y sin spinner. |
| **M2** | Minor | `packages/react/src/actions/action-dialog.tsx:128,200,392`; `use-action-runner.ts:163` | Una action fallida (404 registro ya no existe, 403 por `visible` con datos viejos, 409) no invalida la caché: la fila vieja y sus botones siguen ahí hasta recargar. |
| **M3** | Minor (a11y) | `action-dialog.tsx` (cierre del `Dialog`), `resource-table.tsx` | Tras una row action que hace desaparecer su propio botón (ya no aplica), el foco cae en `<body>`. |
| **M4** | Minor (doc/diseño) | `actions.service.ts:497-525`; `docs/protocol.md` §13.4; `docs/usage.md` §Custom actions | Las escrituras de un handler no pasan por las garantías de escritura del resource: hooks (`beforeUpdate`/`afterSave`), `policy.fields`, comprobación de FKs por scope (esta sí documentada, §13.1) ni "el registro escrito sigue en el scope". No está documentado salvo lo de las FKs. |
| **M5** | Minor (diseño) | `actions.service.ts:497-525` | Sin `afterCommit`: efectos externos de un handler (email, webhook) ocurren aunque la transacción haga rollback después (resultado inválido → 500, P2034 al commit, fallo en la re-lectura). |
| **M6** | Minor (mantenimiento) | `actions.service.ts:584-670` vs `module/resource.service.ts:582-757` | Helpers duplicados (scope, transacción, delegate, hook context…). Sin divergencias que importen hoy (tabla §3), pero ya hay dos pequeñas (N9, N10). Unificar. |
| N1 | Nit (doc) | `docs/protocol.md` §12.2 vs §13.3 | El 422 del envelope va antes del 404/403 (un `viewer` con `{ id, x: 1 }` recibe 422, no 403). Conforme a §13.3, pero contradice la frase general de §12.2 ("403 aunque envíe un cuerpo inválido"). Sin fuga de información; aclarar §12.2. |
| N2 | Nit | `actions.service.ts:322-335` (header) | Las header actions corren con el aislamiento por defecto (READ COMMITTED): una que lee y luego escribe en función de lo leído no tiene snapshot. Documentarlo (o `RepeatableRead` opcional por action). |
| N3 | Nit | `actions.service.ts:357` | Cada row action evalúa `resourceAbilities` completas (policies + `visible` de **todas** las header/bulk actions) solo para el `can` de `visible`; coste y una regla de otra action que lanza tumba esta (500). |
| N4 | Nit | `action-dialog.tsx:104-131` | `running` es un único string por host: dos actions sin diálogo en paralelo; al terminar la primera se rehabilita el botón de la segunda. |
| N5 | Nit | `module/exception.filter.ts` (`uniqueScope`) | Un P2002 dentro de un handler se nombra con los campos del `input` del resource (`reference: Has already been taken`), no bajo `data.*`: el modal lo muestra en el banner con el nombre de una columna que la action no tiene. |
| N6 | Nit (core, §2) | `packages/core/src/protocol/values.ts:237-257` | `findNulPath` reporta "Must not contain NUL characters" cuando el cuerpo solo excede la profundidad 32 (cuerpo anidado 5 000 niveles → 422 con ese mensaje) y devuelve la clave con `\u0000` tal cual en `errors`. No es de WP2.2. |
| N7 | Nit (core) | `packages/core/src/protocol/ids.ts` | `{"id": 99999999999999999999}` devuelve el mismo mensaje dos veces en `errors.id`. No es de WP2.2. |
| N8 | Nit | `apps/example-api/src/fila/order-actions.ts:20` | `markDelivered` escribe con `where: { id }` sin el scope: correcto hoy (mismo snapshot `RepeatableRead`), pero el ejemplo y `usage.md` deberían decir que es seguro **porque** el registro ya se leyó en el scope dentro de la misma transacción (y que no lo es en una header action, S1). |
| N9 | Nit (deriva) | `actions.service.ts:283-290` | `restore` bulk: si un `beforeRestore` restaura él mismo un registro, `updateMany` no lo cuenta pero `afterRestore` sí se le notifica (el filtro mira solo los que siguen en la papelera). Caso límite. |
| N10 | Nit (deriva) | `actions.service.ts:482-489` vs `resource.service.ts:796-810` | Unión de errores distinta: el form de la action descarta el mensaje del schema cuando la regla ya dio uno; `create`/`update` muestran los dos. Elegir uno. |

### S1 · Las header actions ignoran el `scope` (Serious)

- **Código**: `run` solo calcula el scope si `envelope.kind !== 'header'` (`actions.service.ts:130-131`) y el
  contexto del handler (`:514-522`, tipo `ActionHandlerContext` en `contracts.ts:179`) no lleva el scope en
  ningún kind. `docs/usage.md:434` dice que los handlers corren "after the scope", y su ejemplo
  (`:444`, igual que `order-actions.ts:29`) hace `tx.order.count()` / `groupBy` sin filtro.
- **Impacto**: §11.2 dice que el scope se combina "con todo lo que el servidor hace sobre el resource, sin
  excepciones" y que "si lanza, la petición se aborta". En una header action:
  1. un handler que lee el resource (resúmenes, exportaciones, "cerrar todos los pendientes") ve y toca
     filas de **otros tenants**; el patrón de la documentación lo enseña así;
  2. un scope que rechaza al usuario lanzando (`if (!user.tenantId) throw new ForbiddenException()`, patrón
     razonable de tenant) no se consulta: `GET /:resource` → 403, la header action → 200.
  En el ejemplo no hay scope en `orders`, así que hoy no fuga nada; en D2D (`users`: un Admin solo ve REPs)
  la primera header action de "exportar" fugaría los Super Admins.
- **Reproducción**: `apps/example-api/test/fila-actions.review-wp2.2.e2e-spec.ts` →
  `S1: a header action handler only sees rows inside the scope (example exportSummary)` (resource `probes`
  sobre `Order` con scope `status != cancelled`; la lista da 3, `exportSummary` del ejemplo responde
  `4 orders … 1 cancelled`) y `S1: a scope that throws refuses header actions too` (`notenant`: lista 403,
  action 200).
- **Arreglo**: evaluar `scope(runtime, call, 'action')` también en header (un scope que lanza aborta) y
  pasar `scope` (el `where`, o `undefined`) en el contexto de **todos** los handlers
  (`ActionHandlerContext.scope`); corregir `exportSummary` y `usage.md` para usarlo
  (`tx.order.groupBy({ where: scope ?? {}, … })`). Añadir a §13.4: "el handler DEBE aplicar `scope` a toda
  lectura o escritura del resource que no sea `record`/`records`".

### S2 · Una row action revela un registro que la policy no deja ver (Serious)

- **Código**: `row()` siempre re-lee y devuelve el registro serializado con `$abilities`
  (`actions.service.ts:364-381`), sin mirar `view`.
- **Impacto**: con `viewAny: false`, `view: false` y `actions.peek: () => true`, `GET /secrets/1` → 403 pero
  `POST /secrets/actions/peek { id: 1 }` → 200 con `record` completo (todas las columnas del `select`). La
  policy dice "puede ejecutar" y "no puede ver" y el servidor elige "ver". `view` también puede depender del
  registro (`view: (u, r) => r.ownerId === u.id` con un scope más amplio y una action de supervisor): la
  action se convierte en un lector por id. (Con `viewAny: true` la fila ya sale en la lista con las mismas
  columnas, §12.5, así que el agujero real es con `viewAny` o `view` denegados.)
- **Reproducción**: `fila-actions.review-wp2.2.e2e-spec.ts` → `S2: a row action does not disclose a record the
  user may not view`.
- **Arreglo**: tras la re-lectura, evaluar `view` sobre el registro nuevo (ya se calcula en
  `recordAbilities`); si es `false`, responder sin `record` (como fuera del scope). El cliente ya trata
  `record: undefined` (en la página del registro vuelve a la lista, que es lo correcto si no puede verlo).
  Documentarlo en §13.4.

### M1 · Doble envío de row actions sin diálogo (Minor)

- `resource-table.tsx:364-370` no pasa `busy={host.running === descriptor.name}` (la cabecera y el bulk sí).
  Doble clic en una action de fila sin form ni confirmación → **2 POST** (el control con la header action da
  1). Para una action no idempotente ("Reenviar factura") son dos ejecuciones; el `RepeatableRead` solo
  protege si las dos tocan la misma fila a la vez.
- **Reproducción**: `packages/react/src/actions/actions.review-wp2.2.test.tsx` → `M1: a row action without a
  dialog runs once per double click` (control: `control: a header action without a dialog is busy…`).
- **Arreglo**: `running` por `${name}:${id}` (ver N4) y `busy` en el botón de fila; o ignorar `request` si ya
  hay una ejecución en curso para el mismo target.

### M2 · Sin refresco tras un fallo (Minor)

- `useActionRunner` solo invalida tras el éxito; `ActionConfirmDialog`, la ruta sin diálogo y el modal
  muestran el error y nada más. Si el registro se borró (404), cambió y la action ya no aplica (403 por
  `visible`) o hubo un conflicto (409), la fila vieja sigue ofreciendo el botón; en edit/view la cabecera
  igual.
- **Reproducción**: RTL `M2: a 404 from a row action refreshes the list`; Playwright
  `apps/example-web/e2e/actions.review-wp2.2.spec.ts` → `M2: a stale modal that fails refreshes the list`
  (modal de `markDelivered` abierto, otro cliente pone el pedido en `delivered`, envío → banner "not
  allowed", al cerrar la fila sigue con "Mark delivered").
- **Arreglo**: `invalidate({ resource, invalidates: ['resourceAll'] })` también en 403/404/409 (en un
  `finally` del runner, salvo 422 de form, donde el usuario corrige y reintenta). Para 403/404 en el modal,
  un mensaje más útil ("This order changed; the action no longer applies").

### M3 · Foco perdido tras la action (Minor, a11y)

- Tras ejecutar `markDelivered` desde la tabla con el teclado, el botón desaparece (ya no aplica) y
  `document.activeElement` es `BODY`.
- **Reproducción**: Playwright `M3: focus stays in the table after a row action removes its button`.
- **Arreglo**: al cerrar el diálogo, si el disparador ya no está en el DOM, devolver el foco a la fila (su
  enlace de título) o a la tabla (`finalFocus` de Base UI con una función que compruebe `isConnected`).

### M4 · Garantías de escritura que un handler no hereda (Minor, doc/diseño)

Un handler escribe con `tx` directamente. A diferencia de `PATCH`: no corren `beforeUpdate`/`afterSave`
(auditoría por hooks), no se aplica `policy.fields` (una action "Cambiar rol" se salta `fields.role`), no se
comprueban FKs contra el scope del destino (documentado en §13.1) y un registro que sale del scope no es un
403 sino `record: undefined` (deliberado, §13.4). D2D escribe su auditoría desde los handlers, así que hoy
no le afecta, pero la lista entera debería estar en `usage.md` §Custom actions y §13.4. Opcional (Fase 3):
un helper `ctx.update(data)` que reutilice la ruta de `update` (hooks, field policy, FKs).

### M5 · Efectos externos y rollback (Minor, diseño)

Todo lo que el handler hace fuera de `tx` ocurre antes de `checkResult`, de la re-lectura y del commit; si
cualquiera falla (resultado inválido → 500, P2034 al commit → 409), la BD vuelve atrás pero el email ya se
envió. Recomendación: `ctx.afterCommit(fn)` (cola que el servicio ejecuta tras el commit) o, como mínimo,
documentarlo en §13.4.

---

## 3. Deriva de los helpers duplicados (punto 7)

`actions.service.ts` copió helpers de `resource.service.ts` porque eran privados y el archivo era de WP2.4.
Comparación línea a línea en `main`:

| Helper | `actions.service.ts` | `resource.service.ts` | Diferencia | ¿Importa? |
|---|---|---|---|---|
| `delegateOf` | `:657-670`, siempre lanza | `:736-757`, sobrecarga `required=false` (para `onModuleInit`) | Solo la sobrecarga; mismo check y mensaje | No |
| `scope` | `:615-633`, contexto inline | `:612-625`, vía `this.context()` | Mismas claves (`user`, `resource`, `operation`, `execution`), mismo `assertWhere` | No |
| `transaction` | `:635-645` | `:627-637` | Idéntico | No |
| `hookContext` | `:590-603` inline | `:601-609` (`context` + `tx`) | Mismas claves | No |
| `runtime` | `:584-588` | `:582-586` | Idéntico | No |
| Hooks (`runHook` / `after`) | `:605-613` (restore/delete) | `:656-664` (afterSave/delete) | Mismo cuerpo, distinto conjunto de nombres | No |
| `subject` | inline en `run` y `runSoftDeleteAction` | `subject(call)` `:456-461` | Idéntico | No |
| Registro con `$abilities` | inline en `row`/`softDeleteRow` | `withRecordAbilities` `:464-477` | Igual (`fields: true`) | No |
| 404 | `filaHttpError(notFoundError(\`${label} not found\`))` inline | `notFound(runtime)` | Mismo mensaje | No |
| Aislamiento | literal `'RepeatableRead'` en row/bulk/restore/forceDelete | `RECORD_ISOLATION`; bulk delete solo con policy/hooks | Actions siempre leen, así que siempre RR | No |
| Re-lectura tras escribir | `record: undefined` si sale del scope | `readWritten` → 403 y rollback | Deliberado (§13.4 vs §11.2) | No (documentado) |
| Validación del cuerpo | `form.safeParse` + `issuesToFieldErrors`; NUL en el envelope | `FilaValidationPipe` (NUL + schema) | Mismo resultado; unión de errores distinta (**N10**) | Poco |
| Afterhooks de bulk soft | `restore`: filtra los que siguen en la papelera, sin scope (`:283-290`) | `bulkDelete`: relee con scope y `deletedAt` exacto | Estrategia distinta; caso límite **N9** | Poco |
| Ausentes en actions | — | `checkForeignKeys`, `readWritten`, uploads, `policy.fields` | Deliberado (ver **M4**) | Documentar |

**Recomendación**: extraer `packages/nest/src/module/runtime-helpers.ts` con `delegateOf`, `resolveScope`,
`runTransaction`, `hookContext`, `notFound`, `recordWithAbilities` y `runHook`, usado por
`FilaResourceService`, `FilaActionsService` y `FilaRelationsService`; un solo test de cada uno.

---

## 4. Lo revisado y correcto (el siguiente revisor puede saltarlo)

- **Resolución** (`customAction`): solo propiedades propias y nunca built-ins: `__proto__`, `constructor`,
  `hasOwnProperty`, `toString`, `delete`/`create`/`edit`/`view` y `restore` sin soft deletes → 404; la action
  de otro resource (`customers/actions/markDelivered`, `products/actions/cancel`) → 404.
- **Envelope estricto**: header con `id`/`ids`, row con `ids` o sin `id`, bulk con `id` o `ids: []`, ids no
  canónicos (`"3"`, `3.5`, `-1`, `2^31`), `data` array, `data` no vacío sin form, cuerpo array → 422; ids
  repetidos deduplicados; 101 ids → 422 en `ids` (`MAX_ACTION_IDS` = 100); NUL en valor o clave → 422;
  cuerpo > límite → 413; `text/plain` → 415; JSON roto → 400.
- **Orden de errores**: 401 → 404 (action) → 422 (envelope) → 404 (scope) → 403 (policy, luego `visible`)
  → 422 (`data.*`). Un `viewer` con id inexistente → 404, con id existente y form inválido → 403; bulk del
  `viewer` → 403 antes de leer ningún id (sin oráculo). Policy y `visible` dan el mismo mensaje 403 (no se
  distingue "denegado" de "no aplica").
- **Fail closed**: regla ausente con policy → 403; `visible` que lanza → 403 (header) o registro saltado
  (bulk); solo `=== true`; `visible` se evalúa sobre el registro **leído en la transacción** (no hay forma de
  que el cliente aporte el registro).
- **Bulk**: ids fuera de la tabla o del scope no cuentan; denegados por policy `record` o por `visible`
  cuentan en `skipped`; sin permitidos no se llama al handler (`{ count: 0, skipped }`); el form se valida
  igualmente (422 aunque todos se salten). **Todo o nada**: un veto en el 2.º registro deshace el 1.º.
- **Asignación masiva**: el handler recibe solo la salida de `action.form` tras `applyFormRules`: claves
  desconocidas eliminadas, campos ocultos (`visible` por `get`) y `disabled` eliminados aunque se envíen,
  `__proto__` en `data` no llega (ni como clave ni como prototipo; zod 4.6.7 y `copyOwnRecord` lo cubren) y
  `Object.prototype` no se contamina. Los valores de `data` nunca llegan a Prisma salvo por el handler.
- **Concurrencia**: 8 `markDelivered` paralelos sobre un pedido → 1×200, 7×409 (P2034) y una sola nota;
  6 `cancel` bulk solapados → 1×200 con `count: 3`, el resto 409 o `{ count: 0, skipped: 3 }`;
  `markDelivered` vs `cancel` y `markDelivered` vs `PATCH` → un ganador, el otro 409. Nunca 500.
- **Resultado del handler**: solo `notification`/`redirect`; claves extra, notificación inválida o > 1 000
  caracteres, redirect a un resource sin controlador o con un id que no cumple su codec → 500 genérico **y
  rollback** (se comprueba dentro de la transacción). Redirect nunca es URL; el cliente lo revalida con el
  codec del destino. Notificaciones y errores se pintan como texto (sonner con strings; banner con `{message}`).
- **Re-lectura de fila**: por el scope activo, con `$abilities` + `fields`; `record: undefined` si el handler
  lo sacó del scope o lo mandó a la papelera (tests existentes).
- **`_me` / `$abilities`**: header = policy + `visible`; bulk = puerta `any`; row = policy + `visible` por
  registro. Coincide con §12.3/§12.4.
- **Front**: el modal es uno por superficie con `key` por action+target (los valores no pasan de una fila a
  otra); el envío del modal está deshabilitado mientras se envía (Enter en un input no reenvía porque el
  botón por defecto está deshabilitado); 422 `data.*` bajo su campo, el resto en un banner con foco;
  Escape no cierra durante el envío; la selección bulk sale de las filas de la página (≤ 100).

---

## 5. Ataques

| Grupo | Nº | Resultado |
|---|---|---|
| Resolución (prototipo, built-ins, otro resource, nombre codificado) | 8 | Todos 404 (el nombre `%44` lo decodifica el router: resuelve bien) |
| Envelope (kind, ids, data, tipos de cuerpo, límites, NUL, profundidad, anchura) | 26 | Todos 4xx correctos (ver N6, N7) |
| Orden de errores (`viewer`/`admin`, existencia, form inválido) | 9 | Correcto |
| `visible` y policy (finished, cancelado, shipped en bulk, mezcla) | 4 | Correcto |
| Asignación masiva y prototipo (`status` extra, `__proto__`, objeto anidado) | 4 | Correcto |
| **Total de una petición** | **51** | 0 bypass |
| Concurrencia (4 escenarios, 18 peticiones paralelas) | 4 | Un ganador, resto 409/403/skipped, nunca 500 |
| Tests nuevos (servidor 10, React 3, Playwright 2) | 15 | 7 reproducen hallazgos (S1×2, S2, M1, M2×2, M3) |

---

## 6. Calidad de los tests existentes (punto 10)

- Nada prueba una header action bajo un scope (S1 pasaba con todo verde) ni `view` denegado con una row
  action (S2).
- `actions.test.ts` (nest) solo cubre `checkActionHandlers` y `customAction`; el servicio solo se prueba
  por e2e (bien, pero no hay tests de concurrencia ni de todo-o-nada en bulk: ahora los fija el archivo de
  revisión).
- Las reglas de form de una action solo se prueban por HTTP con `tag` (default + opciones); campos ocultos /
  `disabled` / `__proto__` solo en core (`form-rules.test.ts`): ahora hay un test por HTTP.
- React: ningún test de doble envío ni de fallo (404/409) en la tabla o la cabecera; las respuestas del MSW
  traen `record` sin `$abilities` (no es la forma del servidor). La cabecera de edit depende del formato de
  clave de la caché de Refine (`use-cached-record.ts`): frágil ante una subida de Refine; un test lo
  vigilaría.
- Playwright cubre los caminos felices y el `viewer`; nada de modales obsoletos ni foco (ahora M2/M3).

---

## 7. Verificación final y archivos

Tests de revisión (nuevos, sin tocar código de producción):
- `apps/example-api/test/fila-actions.review-wp2.2.e2e-spec.ts` (el sufijo `.e2e-spec.ts` es el `include` de
  `vitest.config.e2e.ts`): S1 ×2, S2 (`it.fails`) + 7 pins.
- `packages/react/src/actions/actions.review-wp2.2.test.tsx`: M1, M2 (`it.fails`) + 1 control.
- `apps/example-web/e2e/actions.review-wp2.2.spec.ts`: M2, M3 (`test.fail`).

Recuento: §1. Para la lane de arreglos: al corregir cada hallazgo, cambiar su `it.fails`/`test.fail` por
`it`/`test` (el de S1 exige también tocar `order-actions.ts` y `usage.md`). El `test.fail` de M2 en
Playwright va antes que M3 en un `describe` serial: si M2 se arregla sin cambiarlo a `test`, Playwright lo
marca como fallo y M3 no corre.

---

Reviewer: independent review lane.

---

## Fixes (wp/2.12)

Rama `wp/2.12-review-fixes` (sin merge). Todos los `it.fails`/`test.fail` de esta revisión pasan a
`it`/`test` (M2 y M3 de Playwright juntos, el `describe` es serial).

| Hallazgo | Arreglo | Commit | Tests |
|---|---|---|---|
| S1 (Serious) | El scope (`operation: 'action'`) se evalúa en **todos** los kinds, header incluido (un scope que lanza rechaza la action), y todo handler recibe `ctx.scope` (tipado con el nuevo tercer parámetro `TWhere` de `ActionHandlers`). `exportSummary` del ejemplo y `usage.md` filtran con `where: scope ?? {}`. | `12cb8d1` | Los 2 `S1` de `fila-actions.review-wp2.2.e2e-spec.ts` → `it`; nuevo "row and bulk handlers receive the scope too"; tipos en `contracts.test.ts`. |
| S2 (Serious) | La re-lectura de una row action (y de `restore` de fila) solo devuelve `record` si `can(view, registro)`; si no, se omite (como fuera del scope). Documentado en §13.4. | `12cb8d1` | `S2` → `it`. |
| M1 (Minor) | `useActionHost` lleva las ejecuciones sin diálogo por action **y destino** (ref síncrona + estado): una segunda petición del mismo destino se ignora, y `isRunning(name, target)` da `busy` a los botones de fila (tabla y página del registro), cabecera y bulk. `running` se mantiene, marcado como obsoleto. | `51e5950` | RTL `M1` → `it`. |
| M2 (Minor) | `useActionRunner` invalida la caché del resource tras un 403, 404 o 409 (no tras un 422). El mensaje de 403 sigue siendo el del servidor. | `51e5950` | RTL `M2` → `it`; Playwright `M2` → `test`. |
| M3 (Minor, a11y) | El host recuerda el disparador, su fila y su tabla al pedir la action; al cerrar el diálogo (`finalFocus`) o terminar una ejecución directa, si el foco se perdió va al disparador o, si ya no está, al enlace de su fila (o a lo primero enfocable), o a la tabla (`actions/focus-return.ts`). | `51e5950` | Playwright `M3` → `test`; RTL nuevo "M3: focus moves to the row". |
| M4 (Minor, doc) | Documentado con precisión en §13.4 y `usage.md` §Custom actions qué no heredan las escrituras de un handler (hooks, `policy.fields`, FKs por scope, "sigue en el scope", reglas del form del resource) y cómo mantener cada garantía. Sin helper `ctx.update()`: queda para Fase 3 (ver abajo). | `f6fd5c7` | — |
| M5 (Minor) | `ctx.afterCommit(efecto)`: cola de efectos que el servicio ejecuta tras el commit, en orden y antes de la respuesta; nada corre si hay rollback; un efecto que lanza se registra en el log (`FilaActionsService`) y no cambia la respuesta. | `12cb8d1` | 3 tests e2e: orden y datos confirmados, rollback sin efectos, efecto que falla. |
| M6 (Minor) | `packages/nest/src/module/runtime-helpers.ts` (`runtimeOf`, `policySubject`, `resourceContext`, `hookContext`, `resolveScope`, `runTransaction`, `runRecordHook`, `delegateOf`, `parseId`, `notFound`), usado por los servicios de resource, actions y relations. Mecánico: los métodos privados quedan como envoltorios y las llamadas no cambian. | `91006c2` | `runtime-helpers.test.ts` (6). |
| N1 (Nit) | §12.2 aclara que en actions el envelope se valida antes (422 antes de 404/403, sin fuga) y el contenido de `data` después de la policy. | `f6fd5c7` | — |
| N2 (Nit) | §13.3 documenta el aislamiento: fila y bulk `RepeatableRead`, header el de la base de datos (READ COMMITTED). | `f6fd5c7` | — |
| N4 (Nit) | Resuelto con M1 (ejecuciones por destino). | `51e5950` | RTL nuevo "N4: a running row action only busies its own row". |
| N8 (Nit) | `markDelivered` y `usage.md` explican por qué `where: { id }` es seguro en una row action y no en una header. | `12cb8d1`, `f6fd5c7` | — |

Abierto, con motivo:
- **M4, helper `ctx.update(data)`** que reutilice la ruta de `update` (hooks, field policy, FKs): diseño de Fase 3; tocaría `resource.service.ts`, que WP2.9 está cambiando. Hoy queda la guía de `usage.md`.
- **N3** (cada row action evalúa `resourceAbilities` completas): coste, no corrección; un `visible` que lanza ya falla cerrado. Hacerlo perezoso toca `policy/policy.ts` (compartido); pendiente.
- **N5** (P2002 dentro de un handler nombrado con campos del `input`): requiere distinguir en el filtro de excepciones el origen del error; bajo impacto (el modal lo muestra en el banner).
- **N6, N7** (`findNulPath` con profundidad, mensaje duplicado de id): son de core §2, no de WP2.2; fuera del alcance de esta lane.
- **N9** (`afterRestore` bulk cuando un `beforeRestore` restaura él mismo un registro): caso límite; sin cambio.
- **N10** (unión de errores distinta entre actions y create/update): elegir una regla toca `resource.service.ts` (WP2.9 en curso); se deja para la lane de cierre de Fase 2.

Cambios de comportamiento para consumidores:
- (Puede romper) Un scope que lanza ahora también rechaza las header actions (antes las dejaba pasar).
- (Puede romper) Una row action o `restore` de fila sin `view` sobre el registro ya no devuelve `record`; en la página del registro el cliente vuelve a la lista.
- (No rompe) Contexto del handler con `scope` y `afterCommit`; `ActionHandlers`/`ActionHandler`/`ActionHandlerContext` aceptan un tercer/cuarto parámetro `TWhere` opcional (por defecto `WhereInput`). Los handlers de header que leen el resource **deben** filtrar por `scope`.
- (No rompe) `ActionHost.isRunning(name, target)` nuevo; `ActionHost.running` obsoleto (sigue funcionando).

---

## Re-check of wp/2.12

- **Alcance**: rama `wp/2.12-review-fixes` (head `6c0c60d`, 9 commits sobre `main` `4706550`), re-check
  independiente y adversarial de los arreglos de esta revisión. Rama del re-check:
  `review/wp2.12-recheck` (solo tests y este documento; nada de código de producción).
- **Fecha**: 2026-12-07. **Veredicto**: **MERGE**. S1 y S2 están arreglados y sus tests matan las
  mutaciones; los menores también (M4 como documentación). Ningún Blocker ni Serious nuevo; los hallazgos
  nuevos son Minor/Nit (documentación, huecos de test que este re-check ya cubre, un detalle de
  `afterCommit`) y pueden ir a la lane de cierre de Fase 2.

### Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test` (BD `fila_test_rc212`) | ✅ **27/27**. Unit: core **586** (+3 del re-check = 589), nest **359**, react **590**, example-resources **31**, contract-tests **4**, example-api **1**. |
| `pnpm e2e` (DBngin :5432, `fila_test_rc212`, `E2E_API_PORT=4827`, `E2E_WEB_PORT=3827`, `.next-e2e-rc212`) | nest **68/68**; API **286/286** (19 archivos; +1 del re-check = 287); Playwright **54 + 1 fallo + 3 sin correr** en la pasada completa: `resource-table.spec.ts` "date range and relation filters" (timeout de 10 s, máquina cargada; no lo toca la rama). El archivo solo: **13/13**. |
| Segunda pasada, con los tests del re-check | ✅ `pnpm turbo build typecheck lint test` **27/27** (core **589**); `pnpm e2e` **7/7**: nest **68/68**, API **287/287**, Playwright **58/58**. |
| Mutaciones (revertidas, sin commit) | 9 en actions: 7 detectadas, 2 sobreviven (ver abajo). |

### Veredicto por hallazgo

| Id | Veredicto | Comprobación |
|---|---|---|
| S1 | **Arreglado** | El scope se evalúa en todos los kinds antes de la transacción (`actions.service.ts:140`); un scope que lanza → 403 también en header; todo handler recibe `scope`. Variantes: el scope de row/bulk llega al handler (test nuevo); el tipo `TWhere` no rompe a un consumidor que anotó `ActionHandlers<R, TUser>` sin el tercer parámetro (compilado a mano contra un `defineResourceServer<…, Prisma.OrderWhereInput>` y contra uno inferido). El handler sigue siendo responsable de aplicar `scope` (diseño, documentado). |
| S2 | **Arreglado** | `row` (`:414`) y `restore` de fila (`:254`) devuelven `record` solo con `can(view)`. Bulk, header y `forceDelete` no devuelven registros; `redirect` solo lleva el id que el usuario envió; los 422 de `data.*` no incluyen el registro. El `restore` no tenía test (ver R-A1; añadido). |
| M1 | **Arreglado** | `isRunning(name, target)` + ref síncrona por acción y destino. La ref no tiene test propio (ver R-A3). |
| M2 | **Arreglado** | Invalida tras 403/404/409, no tras 422; no espera a la invalidación antes de mostrar el error. |
| M3 | **Arreglado** | `finalFocus` + `restoreFocusSoon`; en la ruta sin diálogo, `run` espera la invalidación antes del `finally`, así que la fila ya se re-renderizó cuando se busca el foco. |
| M4 | **Arreglado (doc)** | §13.4 y `usage.md` §Custom actions listan qué no hereda un handler y cómo mantenerlo. Ver R-A2 sobre el ejemplo de `where`. |
| M5 | **Arreglado** | `afterCommit`: la cola vive fuera de la transacción y se ejecuta tras `await this.transaction(…)`; un throw en el handler, un resultado inválido (se comprueba dentro de la transacción) o un P2034 al commit rechazan el `await` y no corre nada. No hay reintentos en el servidor (P2034 → 409) ni en el cliente (`mutations.retry: false`), así que no hay doble ejecución. En orden, cada uno esperado; un error se registra y la respuesta sigue 200. Ver R-A4/R-A5. |
| M6 | **Arreglado** | `runtime-helpers.ts` comparado línea a línea con los privados de los tres servicios en `main`: `runtimeOf`, `policySubject`, `resourceContext`, `hookContext`, `resolveScope` (`assertWhere` incluido), `runTransaction`, `runRecordHook`, `delegateOf` (la sobrecarga `required=false` solo la usaba `resource.service`; actions/relations lanzaban siempre: igual), `parseId`, `notFound`: equivalentes. |
| N1, N2, N8 | **Arreglados (doc)** | §12.2, §13.3, `order-actions.ts` y `usage.md`. |
| N4 | **Arreglado** | Con M1. |
| M4 `ctx.update()`, N3, N5, N6, N7, N9, N10 | **Abiertos, de acuerdo** | Ver "Abiertos" abajo. |

### Mutaciones

| Mutación | Resultado |
|---|---|
| S1: scope solo fuera de header (como en `main`) | Detectada: los 2 tests S1 fallan. |
| S1: el contexto del handler sin `scope` | Detectada: S1 `exportSummary` y "row and bulk handlers receive the scope too". |
| S2: `row` sin `can(view)` | Detectada: S2. |
| S2: `restore` de fila sin `can(view)` | **Sobrevive** a toda la suite API (286/286) → test añadido (R-A1); con él, detectada. |
| M5: efectos en un `finally` (también con rollback) | Detectada: "never run when the action rolls back". |
| M5: efectos dentro de la transacción (antes del commit) | Detectada: "run in order after the commit" (`first:<nota vieja>`). |
| M1: sin la ref síncrona (`inFlight`) | **Sobrevive** (R-A3): el botón ocupado ya bloquea el segundo clic en RTL. |
| M1: botón de fila sin `busy` | Detectada: "N4: a running row action only busies its own row". |
| M2: sin invalidar tras 403/404/409 | Detectada: RTL "M2: a 404 from a row action refreshes the list". |

### Hallazgos nuevos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| R-A1 | Minor (test) | `packages/nest/src/actions/actions.service.ts:254` | El check `view` del `restore` de fila no tenía test (la mutación sobrevivía a toda la suite). **Cubierto** por `apps/example-api/test/fila-actions.recheck-wp2.12.e2e-spec.ts`. |
| R-A2 | Minor (doc) | `docs/usage.md:468` | El ejemplo `where: { ...scope, … }` **amplía** el scope cuando las claves coinciden: scope `{ ownerId: user.id }` + `{ ...scope, ownerId: x }` lee filas de otro dueño; `{ ...scope, OR: [...] }` sustituye un `OR` del scope. Recomendar `where: { AND: [scope ?? {}, { … }] }` (lo que hace `andWhere`) y quitar la forma con spread. |
| R-A3 | Nit (test) | `packages/react/src/actions/action-dialog.tsx:154` | La ref `inFlight` no tiene test: un test que llame a `host.request` dos veces en el mismo tick (sin re-render) la fijaría. |
| R-A4 | Nit | `actions.service.ts` (`afterCommit` en `handle`) | Un `afterCommit` llamado después de que el handler terminó (una promesa sin `await`) se ejecuta o se pierde según el momento: si llega mientras corre `runAfterCommit` se ejecuta (el `for…of` ve el push), si llega después se pierde sin aviso. Sellar la cola al terminar el handler (lanzar `TypeError` como con un no-función). |
| R-A5 | Nit (doc/diseño) | §13.4 | Los efectos se esperan antes de la respuesta: un efecto que cuelga cuelga la petición (sin timeout). Documentarlo ("usa una cola si el efecto es lento") o no esperarlos. Además, los hooks de CRUD (`afterSave`, `afterDelete`…) no tienen `afterCommit`: el problema de M5 sigue para un email en `afterSave` seguido de un rollback (p. ej. el 403 de `readWritten`). Fase 3. |

### Abiertos (punto 5: consumidor con auditoría en hooks/handlers dentro de la misma transacción)

De acuerdo con dejarlos abiertos; ninguno es Serious para ese consumidor:
- **M4 `ctx.update()`**: las escrituras de un handler no corren hooks, así que una auditoría que vive en
  `afterSave` no ve los cambios de las actions. Ahora está documentado con la receta (llamar al mismo
  `audit(tx, …)` desde el handler); como la auditoría se escribe con `tx`, un rollback también la deshace.
  Minor mientras D2D audite desde los handlers (como dice la revisión).
- **N9**: con un `beforeRestore` que restaura él mismo un registro, `afterRestore` lo notifica y `count`
  no lo cuenta: la auditoría registra una restauración que sí ocurrió; solo difiere el número. Nit.
- **N3, N5, N10**: coste y mensajes; no tocan la auditoría. **N6, N7**: core §2, fuera de WP2.2.

### Cambios de comportamiento (punto 3)

Están en "Fixes (wp/2.12)" de este documento y en §13.3/§13.4 ("desde wp/2.12"), y `usage.md` los
explica para el consumidor (scope en header, `record` omitido sin `view`, `TWhere` opcional,
`isRunning`). Suficiente; sugerencia: un `CHANGELOG`/nota de versión para `0.1.0` que los agrupe.

### Archivos del re-check

- `apps/example-api/test/fila-actions.recheck-wp2.12.e2e-spec.ts` (1 test, pasa: fija R-A1).

Reviewer: independent re-check lane.

#### Seguimiento del orquestador (2026-12-07)

- R-A2: arreglado en `docs/usage.md` (el ejemplo usa `AND: [scope ?? {}, …]` y advierte contra el spread).
- R2, R3, R4 y los nits de la re-check quedan abiertos como Minor/Nit; se recogen para la revisión del Gate F2.
