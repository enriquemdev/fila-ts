# Revisión WP2.4 · Reactividad de forms y reglas de form en el servidor

- **Alcance**: el código de WP2.4 tal como está en `main` (`47f3bd6`; merge `500b750`, commits `181a100`,
  `8e6d977`, `892f88e`, `530d1aa`, `fdc5eca`, `9c9718d`, `6ba7b6d`): `packages/core/src/resource/form-rules.ts`
  (`applyFormRules`, `resolveFormState`), sus llamadas en `packages/nest` (`resource.service.ts`
  `validateWrite`, `actions/actions.service.ts` `validateData`), el cliente (`packages/react/src/form/**`,
  `schema/form-state.ts` y el modal de actions `actions/action-dialog.tsx`, que consume las mismas reglas),
  `apps/example-resources/src/products.ts` y sus tests.
- **Revisor**: revisión independiente (lane de revisión, sin contexto de la implementación). Fecha: 2026-12-07.
- **Rama**: `review/wp2.4-form-rules` (solo tests de revisión y este documento; nada de código de producción).
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún bloqueante: con el API tipado y los resources del
  ejemplo, un cliente no consigue escribir un campo oculto, deshabilitado o denegado, ni saltarse un
  `required` o unas `options`. Pero hay tres hallazgos **serios** que deben corregirse antes de que D2D
  confíe en las reglas de form como autorización: F1 (el punto fijo no es el que describe el protocolo:
  pierde valores en silencio), F2 (una closure puede leer una clave falsificada que el schema de escritura
  descarta después) y F3 (el modal de actions repite el I3 de WP2.3).

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test` (rama; `TEST_DATABASE_URL` → `fila_test_rv24`) | ✅ **27/27**. Unit: core **572 + 4 expected fail**, nest **353**, react **578 + 1 expected fail**, example-resources **31**, contract-tests **4**, example-api **1**. |
| `pnpm e2e` (DBngin :5432, BD `fila_test_rv24`, `E2E_API_PORT=4825`, `E2E_WEB_PORT=3825`, `E2E_NEXT_DIST_DIR=.next-e2e-rv24`) | ✅ nest **68/68**, API **268 + 2 expected fail** (18 archivos), Playwright **56/56**. |
| API manual (`fila_dev_rv24`, puerto 4835) | **34 ataques HTTP** (ver §5). |
| Tests adversariales nuevos | **15** (core 8, API e2e 5, react 2), de los que **7** son `it.fails` que reproducen F1–F3. |
| Mutaciones (revertidas) | **13**: core 6 (todas detectadas), nest 3 (todas detectadas), react 4 (**2 sobreviven**, ver M1). |

Al ejecutar solo `packages/react/src/form` con vitest, dos tests de `resource-form.test.tsx` ("validates on
the client… POSTs a created record" y "bounds belongsTo search terms…") fallan sin ninguna mutación y pasan
solos y en la suite completa: son sensibles a la carga (timeouts). No es de WP2.4; queda anotado como N3.

---

## 2. Lo revisado y correcto

- **Orden 401 → 404 → 403 → 422** en `POST`/`PATCH` y actions: viewer con cuerpo inválido → 403
  (`PATCH /products/1`, `POST /products`, `POST /orders/actions/cancel`); id inexistente o mal formado → 404
  antes que las reglas; los tests existentes cubren el 401.
- **Campos ocultos, deshabilitados y denegados** no se escriben y no desbloquean dependientes cuando el
  controlador es un campo del form (tests existentes de `fila-form-rules.e2e-spec.ts` y ataques sobre
  `products`: `stock` oculto con precio 0 en create → default `0`, en update → valor guardado).
- **`required` y `options` dinámicas no se saltan omitiendo claves**: `PATCH /products/1 {"price":"0"}` →
  422 `active: Invalid option` (el `true` guardado cuenta); `POST` sin `active` en un producto gratis → 422
  (el `.default(true)` del schema cuenta). `active: "false"` (string) → 422 de regla y de schema en un solo
  cuerpo. Un default de schema fuera de las `options` estáticas también se comprueba en create.
- **Closures que lanzan**: fallan cerrado sin 500 (`options` → ninguna, `Invalid option`; `required` → 422
  `Required`; `visible` → campo descartado). `can()` que lanza → `false`.
- **Terminación**: cada campo cambia como mucho una vez (se descarta y se revierte a un valor fijo), así que
  `leaves + 1` pasadas bastan siempre; probado con una cadena falsificada de 60 campos (≤ n·(n+1)
  evaluaciones). El coste depende del tamaño del form, no del cuerpo: 3 000 claves extra → 201 en 19 ms;
  20 000 → 413 antes de las reglas.
- **Independencia del orden de declaración**: cada pasada evalúa todos los campos sobre la misma
  instantánea de valores; invertir el form da el mismo `data` y los mismos errores.
- **Claves de prototipo** (`__proto__`, `constructor`, `toString`, `hasOwnProperty`): copias con
  `defineProperty`/`Object.hasOwn`; sin contaminación, 201 normal.
- **Field policy**: las claves denegadas se quitan **antes** de evaluar (también las que no son campos del
  form, 530d1aa); `canWriteField` las marca deshabilitadas, así que tampoco cuentan para `required`.
- **Actions**: `applyFormRules` con `schema: action.form` y `operation: 'action'`; los errores van en
  `data.<campo>` y se unen con los del schema (`data.reason: Required` para `{}`, `"   "` y `null`).
- **Cliente (`ResourceForm`)**: el resolver evalúa `resolveClientFormState` con los mismos valores que verá
  el servidor (`{ ...record, ...values }` en edit), quita del envío los campos no escribibles y descarta sus
  errores (cierra el I3 de WP2.3), comprueba `Required`/`Invalid option` como el servidor y el wizard valida
  el paso por el mismo resolver; el envío final vuelve a validar todo. `set()` usa `setValue`, que no
  dispara `afterStateUpdated` del campo destino: no hay bucles. Reset al cambiar de registro y
  `pickDirtyPatch` tras el resolver: correctos.
- **Tests de calidad**: las 6 mutaciones del motor (cota de pasadas, `options` dinámicas en PATCH,
  `required`, defaults aplicados, revertir a default, revertir al valor guardado) y las 3 del servidor
  (sin defaults del form en actions, actions sin reglas, `can` siempre `true`) rompen algún test.

---

## 3. Hallazgos

| Id | Severidad | Dónde | Resumen |
|---|---|---|---|
| F1 | **Serious** | `packages/core/src/resource/form-rules.ts:259-330` | El punto fijo descarta para siempre un valor que solo fue no escribible en una pasada intermedia y luego informa el campo como escribible: pérdida silenciosa (200/201) o `Required` falso; la rama "inestables fallan cerrado" es código muerto. |
| F2 | **Serious** | `packages/nest/src/module/resource.service.ts:506-508` | Las closures leen `{ ...stored, ...body }` sin filtrar: una clave que el schema de escritura descarta (campo del form fuera de `update`, o cualquier clave no tipada) se falsifica en el cuerpo y desbloquea otro campo. |
| F3 | **Serious** | `packages/react/src/actions/action-dialog.tsx:296-301,367-399` | El modal de actions valida con zod todos los valores, ocultos incluidos: un valor inválido en un campo que vuelve a ocultarse bloquea el envío sin ningún error visible (I3 de WP2.3 en actions). |
| M1 | Minor | `packages/react/src/form/resource-form.tsx:323-357` | Dos ramas del resolver sin test: el merge con `record` en edit y la comprobación de `options` estáticas solo si el valor cambió (las mutaciones sobreviven). |
| M2 | Minor | `docs/protocol.md` §14.2–§14.3 | El protocolo promete "los campos inestables fallan cerrado" y no dice que `get()` en el servidor devuelve claves que el schema de escritura no acepta. |
| N1 | Nit | `form-rules.ts:94-108` | `extractSchemaDefaults` toma por default lo que devuelva `safeParse(undefined)`: incluye `.catch()`, defaults transformados y defaults dinámicos (`() => new Date()`), que difieren entre cliente y servidor. |
| N2 | Nit | `action-dialog.tsx:367-385` | El modal comprueba `Required` en cliente pero no `Invalid option`: un valor fuera de unas `options` dinámicas solo se detecta con el 422 (que sí se pinta bajo el campo). |
| N3 | Nit | `packages/react/src/form/resource-form.test.tsx` | Dos tests sensibles a la carga (fallan al ejecutar solo `src/form` en paralelo). |

### F1 · El punto fijo pierde valores (Serious)

`applyFormRules` (`form-rules.ts:259-318`) descarta la clave de cualquier campo no escribible en **cualquier**
pasada y no la restaura nunca. Si un campo W solo era no escribible por el valor de otro campo Z que en una
pasada posterior se revierte (Z oculto o deshabilitado), en la pasada final W es visible y habilitado
(`writable: true`), pero su valor ya no está en `data` ni en `effectiveValues`. Esto contradice §14.2 (solo
se quitan las claves de campos no escribibles; si no converge, los inestables fallan cerrado) y hace muerta
la rama `if (!converged)` (`:320`): como cada campo cambia una sola vez, siempre "converge", pero a un
estado que no es punto fijo de los valores enviados.

Consecuencias:
1. **Servidor, pérdida silenciosa**: `PATCH /orders/3 {"status":"shipped","notes":"Updated"}` sobre un
   pedido cancelado (`status` deshabilitado, `notes` visible si el estado es processing/cancelled) → **200**
   y `notes` no se guarda: el `status` falsificado oculta `notes` en la pasada 1, `status` vuelve a
   `cancelled` y `notes` vuelve a ser escribible, ya sin valor. Un cliente de API que envíe el objeto entero
   con un dato viejo (la app móvil de D2D, un script) pierde datos sin error. Si el campo es `required`, el
   resultado es un 422 `Required` para un valor que el cuerpo trae.
2. **Cliente, estado erróneo de los dependientes**: `resolveFormState` usa el mismo motor. Con
   `kind → shipping (visible si physical) → address (visible si shipping ≠ pickup) → addressNotes (visible si
   hay address)`: el usuario elige physical + pickup y luego digital. `shipping` queda oculto con `pickup` en
   el estado, `address` aparece (escribible) y el usuario lo rellena, pero `addressNotes` **no aparece
   nunca**, porque para el motor `address` está vacío. El servidor sí lo aceptaría (el cliente no envía
   `shipping`).
3. **Oscilación**: A visible si `b ≠ 'x'`, B visible si `a ≠ 'y'`, cuerpo `{a:'y', b:'x'}` → los dos se
   informan escribibles y los dos valores se descartan (201 sin guardarlos, o dos `Required`).

Reproducción: `packages/core/src/resource/form-rules.review-wp2.4.test.ts` (4 `it.fails` "F1: …") y
`apps/example-api/test/fila-form-rules.review-wp2.4.e2e-spec.ts` ("a disabled stale status does not make the
server drop a writable note").

Arreglo: calcular el conjunto bloqueado sin perder valores. En cada pasada, `effective = valoresBase` con
los campos de `blocked_k` revertidos (registro guardado / default del schema / ausente) y
`blocked_{k+1} = noEscribibles(effective)`; parar cuando `blocked_{k+1} = blocked_k`. Un campo que vuelve a
ser escribible recupera su valor del cuerpo. Con cota (`2·n + 1`, por ejemplo) y, si no converge, fallar
cerrado con la unión de los conjuntos del ciclo, reevaluando una última vez con esa unión revertida para
que el estado devuelto sea coherente. Invariante a testear: todo campo informado `writable` cuya clave venía
en el cuerpo sigue en `data`, y todo campo descartado se informa `writable: false`.

### F2 · Claves falsificadas fuera del schema de escritura (Serious)

`validateWrite` (`resource.service.ts:506-508`) evalúa las reglas sobre `{ ...stored, ...sanitizedBody }`
(edit) o el cuerpo (create) **sin filtrar las claves que el schema de escritura no acepta**; zod las quita
después (los `z.object` del ejemplo descartan claves desconocidas sin error), pero las closures ya las
leyeron con `get()`. §14.2 promete que "un cliente nunca puede falsificar un campo bloqueado para
desbloquear o suprimir reglas de otro campo"; una clave que el schema descarta es, en la práctica, un campo
nunca escribible.

- *Caso tipado (sin casts)*: `customerId` es campo del form y está en `input`, pero no en `update` (se elige
  al crear). `notes` visible en edit solo si `get('customerId') === 1`. En el cliente `customerId` está
  deshabilitado (`!meta.updatable`) y `get` devuelve el del registro. En el servidor, `PATCH /orders/2
  {"customerId":1,"notes":"forged"}` sobre un pedido del cliente 2 → **200 y `notes` = "forged"**.
- *Caso con cast*: `get` está tipado a las claves de `input` (por eso el primer intento de este test no
  compilaba, lo que reduce el riesgo), pero en runtime devuelve cualquier clave del cuerpo: una closure que
  lea una columna de solo lectura (`(get as …)('status')`) o el `id` se falsifica igual, en create y en edit.
- `FieldState` no marca como no escribible un campo del form que no está en `update`, así que tampoco se
  revierte en el punto fijo.

Reproducción: `apps/example-api/test/fila-form-rules.review-wp2.4.e2e-spec.ts` ("a forged key that the write
schema does not accept cannot unlock a field"), con dos controles.

Arreglo: antes de `applyFormRules`, quitar del cuerpo toda clave que no esté en la `shape` del schema de
escritura (`input` en create, `update` en edit), igual que ya se hace con las denegadas: en edit, esas
claves salen siempre del registro guardado. Además, en edit, `canWriteField` (o un `disabled` implícito)
debe devolver `false` para los campos del form que no están en `update`, como ya hace la UI. Test: los dos
casos de arriba más una clave no tipada en create.

### F3 · El modal de actions bloquea el envío sin error visible (Serious)

`action-dialog.tsx:296-301` usa `zodResolver(definition.form)` sobre todos los valores; `handleSubmit`
(`:367`) no llega al código que envía solo los escribibles (`:371-375`) si zod falla en un campo oculto, y
`onInvalid` (`:397-399`) hace reveal/focus de un campo que no está montado. Es el I3 de WP2.3, que
`ResourceForm` ya resolvió en WP2.4 (resolver que descarta los errores de campos no escribibles), pero no
en el modal, que es el otro consumidor de las reglas en cliente.

Reproducción: `packages/react/src/actions/action-dialog.review-wp2.4.test.tsx` ("a stale invalid value in a
hidden field does not block the submit"): `reason: z.string().min(5).nullish()` visible si `escalate`; se
activa, se escribe "ab", se desactiva y se pulsa el botón: no hay POST ni error. Control: con el campo
visible sí se ve "At least 5 characters".

Arreglo: el mismo resolver que `ResourceForm` (evaluar `resolveClientFormState`, validar con zod solo los
escribibles, descartar errores de los no escribibles y añadir `Required`/`Invalid option`), extraído a un
helper compartido de `schema/` o `form/` para que no diverjan. Dueño: 2.2 (`actions/**`), pero es la
superficie de §14 en actions.

### M1 · Ramas del resolver de `ResourceForm` sin test (Minor)

Sobreviven dos mutaciones de `resource-form.tsx`: (a) `ruleValues = values` (sin `{ ...rules.record, ... }`
en edit, `:323`): una closure de edit que lea una clave del registro que no es campo del form deja de ver su
valor; (b) `checkOptions` siempre `true` (`:357`): el cliente bloquearía guardar un registro cuyo valor
guardado ya no está en unas `options` estáticas, que el servidor acepta si la clave no viene. *Arreglo*: un
test por rama (edit con closure sobre `record`/clave no editable; edit con valor guardado fuera de `options`
estáticas que guarda otro campo).

### M2 · El protocolo describe otro punto fijo y no avisa de `get()` (Minor)

§14.2 dice que los campos inestables fallan cerrado (no ocurre, F1) y §14.3 dice que `get()` en el servidor
es "el cuerpo crudo", sin advertir de que incluye claves que el schema de escritura descarta (F2). *Arreglo*:
actualizar §14.2–§14.3 con el algoritmo corregido de F1 y la regla de F2 ("las closures solo ven claves del
schema de escritura; el resto sale del registro") y recomendar `record` para el estado guardado.

### N1–N3

- **N1**: `extractSchemaDefaults` usa `safeParse(undefined)`: un `.catch(v)` cuenta como default, un
  `.default('abc').transform(toUpperCase)` da el valor de salida (las closures comparan valores de entrada)
  y un default dinámico (`() => new Date()`) se calcula distinto en cliente y servidor. *Arreglo*: leer
  `def.defaultValue` como hace `form-values.ts:extractZodDefault`, o documentar la limitación.
- **N2**: el modal no comprueba `Invalid option` en cliente; se resuelve con el resolver compartido de F3.
- **N3**: `resource-form.test.tsx` tiene dos tests sensibles a la carga; subir su timeout o esperar con
  `findBy…` en vez de tiempos fijos.

---

## 4. Tests de revisión (`it.fails` → la lane de arreglo los pasa a `it`)

| Archivo | Tests | Hallazgo |
|---|---|---|
| `packages/core/src/resource/form-rules.review-wp2.4.test.ts` | 4 `it.fails` (F1: valor conservado, invariante `writable` ⇒ en `data`, dependiente en cliente, oscilación) + 4 controles (cota de pasadas, orden, closures que lanzan, default fuera de `options`) | F1 |
| `apps/example-api/test/fila-form-rules.review-wp2.4.e2e-spec.ts` | 2 `it.fails` (F1 por HTTP, F2 por HTTP) + 3 controles | F1, F2 |
| `packages/react/src/actions/action-dialog.review-wp2.4.test.tsx` | 1 `it.fails` (F3) + 1 control | F3 |

El archivo de API se llama `*.review-wp2.4.e2e-spec.ts` (no `.spec.ts`) porque `vitest.config.e2e.ts` solo
incluye `test/**/*.e2e-spec.ts`. Cada `it.fails` se comprobó también como `it` normal: falla por la
aserción esperada (no por un error de setup).

---

## 5. Ataques ejecutados

- **HTTP contra el API de ejemplo (34)**: products POST (precio `0`, `0` número, `0.001`, `" 0 "`, `active`
  string/`null`, clave desconocida, `__proto__`, `constructor`/`toString`/`hasOwnProperty`), products PATCH
  (precio 0 con `active` guardado `true`, `stock` oculto falsificado, `active` fuera de opciones, `price:
  null`, cuerpo array/string/`null`), orden de errores (viewer con cuerpo inválido en PATCH/POST/action,
  id inexistente, id mal formado), actions (`data` vacío, solo espacios, `null`, array, clave extra, viewer,
  `markDelivered` con clave falsificada), cuerpos grandes (3 000 y 20 000 claves).
- **Unit/e2e adversariales (15)**: §4.
- **Mutaciones (13)**: §1.

---

## 6. Resultado de `pnpm e2e`

✅ `pnpm e2e` 7/7 tareas: nest **68/68**, API **268 passed + 2 expected fail** (los `it.fails` de F1 y F2),
Playwright **56/56**. La reescritura e2e de `apps/example-web/tsconfig.json` se revirtió sin commitear.

Limpieza: el API manual (PID propio) se paró; `apps/example-api/.env` es local e ignorado por git; las BD
`fila_dev_rv24` y `fila_test_rv24` se conservan para la lane de arreglo.

---

## Fixes (wp/2.12)

Rama `wp/2.12-review-fixes` (sin merge). Todos los `it.fails` de esta revisión pasan a `it`.

| Hallazgo | Arreglo | Commit | Tests |
|---|---|---|---|
| F1 (Serious) | `applyFormRules` itera sobre el **conjunto bloqueado**: cada pasada revierte solo los campos bloqueados en ese momento a partir de los valores del cuerpo (un campo que vuelve a ser escribible recupera su valor); para cuando el conjunto se repite. Un ciclo (o la cota `2·campos + 2`) falla cerrado con la unión de los conjuntos del ciclo, ampliada hasta que no queda un campo no escribible fuera; esos campos se informan `disabled` y no escribibles. | `331afcf` | Los 4 `F1` de `form-rules.review-wp2.4.test.ts` y el F1 HTTP de `fila-form-rules.review-wp2.4.e2e-spec.ts` → `it`. Nuevos en `form-rules.test.ts`: valor devuelto en edit, ciclo de 2 y de 3, `required` del dependiente, y 300 grafos de reglas aleatorios (semilla fija) con las dos invariantes (escribible ⇒ en `data`; descartado ⇒ no escribible) y determinismo. Los 7 fallan con el motor anterior. |
| F2 (Serious) | `validateWrite` pasa a las reglas solo las claves que acepta el schema de escritura (`writeSchemaKeys(input/update)`; un schema `loose`/`catchall` no se filtra); el resto sigue yendo al schema (un `strictObject` las sigue rechazando) pero ninguna closure las lee. En edit, un campo del form fuera de `update` no es escribible (`canWriteField`), como en la UI; el cliente hace lo mismo (`formCanWriteField`). | `b2ac3e2` (servidor), `223f526` (cliente) | F2 HTTP → `it`; nuevos: clave no tipada en create (`status` vía cast) y "PATCH conserva el cliente guardado"; `writeSchemaKeys` en core; `formCanWriteField` en react. |
| F3 (Serious) | Resolver compartido `createFormRulesResolver` (`packages/react/src/form/rules-resolver.ts`) usado por `ResourceForm` y por el modal de actions: zod solo sobre los escribibles, errores de no escribibles descartados, `Required` e `Invalid option` como el servidor. | `223f526` | `action-dialog.review-wp2.4.test.tsx` F3 → `it`; `rules-resolver.test.ts` (6). |
| M1 (Minor) | Las dos ramas ahora viven en el resolver compartido y tienen test: merge con `record` en edit y `options` estáticas solo si el valor cambió. Las dos mutaciones de la revisión hacen fallar un test. | `223f526` | `rules-resolver.test.ts` "M1 a", "M1 b". |
| M2 (Minor) | §14.2 describe el punto fijo sobre el conjunto bloqueado, el fallo cerrado de ciclos y las invariantes, y el filtro por schema de escritura; §14.3 dice qué devuelve `get()` en el servidor (crudo para claves del schema, guardado para las demás en edit, revertido para los no escribibles) y recomienda `record` para el estado guardado. `usage.md` lo resume. | `f6fd5c7` | — |
| N1 (Nit) | Los defaults para las reglas se leen de la definición zod (`default`/`prefault`, a través de `optional`/`nullable`/`readonly` y del lado de entrada de un `pipe`): un `.catch()` ya no cuenta y un `.default(v).transform(f)` cuenta como `v`. Un default función se sigue calculando en cada extremo: documentado (§14.3). | `331afcf` | 3 tests "schema defaults for the rules (N1)". |
| N2 (Nit) | Resuelto con el resolver de F3 (el modal comprueba `Invalid option`). | `223f526` | `rules-resolver.test.ts` "action: checks Invalid option". |
| N3 (Nit) | Timeout de 20 s y `waitFor` de 5 s en los dos tests largos de `resource-form.test.tsx`. | `b16223e` | — |

Abierto: nada de esta revisión.

Cambios de comportamiento para consumidores:
- (No rompe) Un `PATCH`/`POST` que antes perdía en silencio un valor de un campo escribible (F1) ahora lo guarda; un form con reglas que se ocultan en ciclo devuelve esos campos como no escribibles (antes, escribibles sin valor).
- (Puede romper) Una closure que leía con `get()` una clave que el schema de escritura descarta ya no ve el valor del cuerpo (F2): en edit ve el guardado, en create `undefined`. Un campo del form que no está en `update` es no escribible en edit también para las reglas (sus dependientes ven el valor guardado).
- (Puede romper) Un default `.catch()` ya no cuenta como default para las reglas, y un `.default().transform()` cuenta con su valor de entrada.

---

## Re-check of wp/2.12

- **Alcance**: rama `wp/2.12-review-fixes` (head `6c0c60d`, 9 commits sobre `main` `4706550`), re-check
  independiente y adversarial de F1–F3, M1, M2, N1–N3. Rama del re-check: `review/wp2.12-recheck` (solo
  tests y este documento).
- **Fecha**: 2026-12-07. **Veredicto**: **MERGE**. F1, F2 y F3 están arreglados y sus tests matan las
  mutaciones de la revisión. Hallazgos nuevos: Minor/Nit; el más relevante (R2) es un efecto del nuevo
  fallo cerrado en el **cliente** (dos alternativas excluyentes prellenadas quedan bloqueadas) y el R4 es F2
  sin aplicar al `data` de las actions. Ambos pueden ir a la lane de cierre de Fase 2.

### Verificación

Ver la tabla de "Re-check of wp/2.12" en `docs/reviews/wp2.2.md` (mismo run): `pnpm turbo build typecheck
lint test` **27/27** (core 586, nest 359, react 590, example-resources 31, contract-tests 4, example-api 1;
+3 tests core del re-check), `pnpm e2e` nest 68/68, API 286/286 (+1 del re-check), Playwright 54 + 1 fallo por
carga (`resource-table.spec.ts`, pasa solo: 13/13). Segunda pasada con los tests del re-check: 27/27 (core 589) y
`pnpm e2e` 7/7 (nest 68, API 287, Playwright 58/58). Mutaciones de este documento: 8; 3 sobreviven a los
tests de la lane (la de la ampliación de la unión, cubierta ahora por R1).

Sondas propias (scripts fuera del repo) sobre `applyFormRules`:
- **Cadenas de negación** (`a_{i+1}` oculto si `a_i` tiene valor, `n` = 3…40): convergen en ≈ `n + 2`
  pasadas, dentro de la cota `2·n + 2`; resultado alterno correcto (`a1, a3, …`).
- **200 000 grafos aleatorios** (2–8 campos; `visible` = AND/OR/XOR de "tiene valor" de dos campos): la
  secuencia más larga sin ciclo fue de 9 conjuntos; ninguna alcanzó la cota sin ciclo. Con closures
  arbitrarias (tablas de verdad sobre todos los campos) sí se puede construir una secuencia convergente
  más larga que `2·n + 2` (hasta `2^n`): ahí la cota falla cerrado sin ciclo. Con reglas realistas no se
  observa; documentado como "o se alcanza la cota". Nit.
- **1 000 000 de grafos con tablas de verdad**: el motor actual nunca deja en `data` la clave de un campo
  no escribible.

### Veredicto por hallazgo

| Id | Veredicto | Comprobación |
|---|---|---|
| F1 | **Arreglado** | Punto fijo sobre el conjunto bloqueado; invariantes verificadas (y la tercera, "no escribible ⇒ fuera de `data`", ver R1). Ciclos (2, 3, con dependientes), campos que solo se ocultan en pasadas intermedias y cadenas largas: correctos. El fallo cerrado no bloquea formularios legítimos **en el servidor**; en el cliente sí puede (R2). |
| F2 | **Arreglado** (recursos) / **parcial** (actions, R4) | `POST`/`PATCH`: las reglas solo ven claves de la `shape` de escritura; `__proto__` va a `outside` como propiedad propia y zod la quita; `strictObject` sigue dando 422 por claves desconocidas; `looseObject`/`catchall` no se filtran (documentado); `input`/`update` son `ZodObject` por tipo, así que un `pipe`/`transform` no puede colarse. En edit, un campo del form fuera de `update` no es escribible en servidor y cliente (`formCanWriteField`). El `data` de las actions no se filtra (R4). |
| F3 | **Arreglado** | `createFormRulesResolver` compartido; el modal ya no valida campos ocultos y comprueba `Invalid option` (N2). |
| M1 | **Arreglado** | Las dos ramas tienen test (`rules-resolver.test.ts` "M1 a/b"). |
| M2 | **Arreglado** | §14.2–§14.3 describen el algoritmo, el fallo cerrado, las invariantes y qué ve `get()`. Ver R3 sobre una frase que sigue prometiendo de más. |
| N1 | **Arreglado** | `schemaDefault` lee `default`/`prefault` a través de `optional`/`nullable`/`readonly`/`pipe.in`; `.catch()` ya no cuenta. Cambio menor no documentado: un `z.preprocess(f, s.default(v))` (pipe cuyo `in` es la transformación) ya no aporta default a las reglas (antes `safeParse(undefined)` sí). Nit. |
| N2 | **Arreglado** | Con F3. |
| N3 | **Arreglado** | Timeouts; no fallaron en las dos pasadas completas de este re-check. |

### Mutaciones

| Mutación | Resultado |
|---|---|
| F1: `applyFormRules` de `main` (el resto del archivo nuevo) | Detectada: 9 tests core (4 de la revisión + 5 nuevos) y el F1 HTTP. |
| F1: un ciclo para sin fallar cerrado | Detectada: 4 tests. |
| F1: cota de pasadas = 2 | Detectada: 4 tests. |
| F1: sin la ampliación de la unión (`blocked.add` en el bucle de crecimiento) | **Sobrevivía** a los 196 tests de `src/resource`; una sonda encuentra un grafo donde un campo no escribible conserva su valor en `data`. Cubierto ahora (R1). |
| F1: la ampliación con una sola pasada | Sobrevive también a la sonda (1 000 000 de grafos): la segunda pasada no se observa necesaria en la práctica; se deja. |
| F2: sin filtrar claves (todo a `ruleBody`) | Detectada: "a key outside the input schema cannot unlock a field on create". |
| F2: `canWriteField` sin la condición de `update` | **Sobrevive** sola (el filtro ya cubre el caso falsificado); solo las dos juntas hacen fallar el test de PATCH. Ver R5. |
| F3: el modal con `zodResolver` directo | Detectada: "a stale invalid value in a hidden field does not block the submit". |

### Hallazgos nuevos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| R1 | Minor (test) | `packages/core/src/resource/form-rules.ts:375-387`; `form-rules.test.ts` (grafos aleatorios) | El test de grafos aleatorios no comprueba la invariante de seguridad "no escribible ⇒ su clave no está en `data`"; quitar la ampliación de la unión pasaba todo. **Cubierto** por `form-rules.recheck-wp2.12.test.ts` (contraejemplo encontrado + 3 000 grafos con tablas de verdad). Sugerencia: añadir esa invariante a `expectInvariants` del test de la lane. |
| R2 | Minor (regresión UX) | `form-rules.ts:373-392` vía `resolveFormState`; `rules-resolver.ts`, `ResourceForm`, modal | En el **cliente**, el fallo cerrado de un ciclo deja los campos visibles, `disabled` y con su valor: el usuario no puede corregirlos. Caso realista: dos alternativas excluyentes ("porcentaje o importe": cada una visible solo si la otra está vacía) prellenadas a la vez (`fillForm` de una action desde un registro con las dos, `afterStateUpdated` que rellena ambas, defaults de campo) → las dos quedan bloqueadas; al enviar se descartan las dos sin error. Antes del arreglo se mostraban editables (y el servidor las perdía, F1). El servidor está bien (fallar cerrado es lo correcto). Reproducción (fijada como comportamiento actual): `form-rules.recheck-wp2.12.test.ts` "R2". **Arreglo**: en el cliente, cuando el motor falla cerrado, devolver los campos del ciclo a su valor de reserva (`setValue` al default / guardado / vacío) para llegar a un punto fijo real en el que vuelven a ser editables; o informar el ciclo (`FormRulesResult.cycle`) y que el renderer lo resuelva así. |
| R3 | Minor (doc, preexistente) | `docs/protocol.md:831` (§14.2) | "Así un cliente nunca puede falsificar un campo bloqueado para desbloquear…" promete de más: el punto fijo parte de `∅` (todo lo del cuerpo es creíble), así que valores que se sostienen entre sí se aceptan. A visible si `b === 'on'`, B visible si `a === 'on'`, guardado `off/off` (los dos ocultos en la UI): `PATCH {a:'on', b:'on'}` → se escriben los dos. Igual con un campo cuya visibilidad depende de su propio valor (`visible: get('legacyCode') != null` → crear con `legacyCode`). Igual que en `main` (no es regresión). **Arreglo**: matizar §14.2 ("…salvo reglas en las que la escribibilidad de un campo depende, directa o cíclicamente, de su propio valor: esas no son autorización; usa `record`, `can()` o `policy.fields`") o, a medio plazo, iterar desde el estado guardado/defaults. |
| R4 | Minor | `packages/nest/src/actions/actions.service.ts:518`; `docs/protocol.md:822` | F2 no se aplica al `data` de las actions: `validateData` pasa `rawData` entero a `applyFormRules` y `action.form` quita las claves desconocidas **después** de las reglas, así que una closure de un campo de la action que lea (con cast) una clave fuera de `action.form` ve un valor falsificado (el "caso con cast" de F2, ahora en actions). La frase de §14.2 "En una action, `action.form` es estricto o descarta claves" sugiere que está cubierto. **Arreglo**: filtrar `rawData` con `writeSchemaKeys(action.form)` antes de las reglas, como en `validateWrite`, y corregir la frase. |
| R5 | Nit (test) | `packages/nest/src/module/resource.service.ts:536` | La mitad `canWriteField` de F2 (campo del form fuera de `update` no escribible en edit) no tiene test propio: importa para `required`/`options` de ese campo (sin ella, un `required` con valor guardado vacío daría un `Required` que el usuario no puede corregir). Un test de PATCH sin la clave lo fijaría. |
| R6 | Nit | `form-rules.ts:352` | Cota `2·campos + 2`: con closures arbitrarias hay secuencias convergentes más largas (falla cerrado sin ciclo). Con reglas realistas no se observa (sondas arriba). Documentado; sin cambio. |

### Cambios de comportamiento (punto 3)

Listados en "Fixes (wp/2.12)" y explicados en §14.2/§14.3 y `usage.md`: las closures solo ven claves del
schema de escritura, un campo fuera de `update` es de solo lectura en edit, `.catch()` ya no cuenta como
default y los ciclos fallan cerrado. Claros para un consumidor. Falta decir que en el cliente un ciclo
deja los campos deshabilitados con su valor (R2) y el matiz de R3.

### Archivos del re-check

- `packages/core/src/resource/form-rules.recheck-wp2.12.test.ts` (3 tests, pasan: R1 ×2 y R2 como
  comportamiento actual). Sin `it.fails`: no hay hallazgos Blocker/Serious nuevos.

Reviewer: independent re-check lane.
