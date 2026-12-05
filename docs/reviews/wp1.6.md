# Revisión WP1.6 · `ResourceForm`

- **Alcance**: `origin/main...origin/wp/1.6-resource-form` (base `8637e4d`, cabeza `de7ccf1`; 22 archivos,
  +3174/−95): cliente de `options/:relation` y `custom()` en `@fila-ts/react`, test de contrato
  `fila-module.contract.test.ts`, `packages/react/src/form/**` (`ResourceForm`, `FormFieldRenderer`,
  `BelongsToFieldControl`, `form-values`, `useUnsavedChangesGuard`), `defaultViews`, e2e
  `resource-form.spec.ts`, README de `@fila-ts/react` y la desviación WP1.6 de `docs/WORKPLAN.md`.
- **Revisor**: revisor adversarial de otra familia de modelos (Claude; la implementación es de Gemini).
  Fecha: 2026-12-05.
- **Veredicto**: **merge tras arreglar B1, I1, I2 e I3**. El cliente de options queda alineado con WP1.2
  (`?ids=` repetidos, `MAX_IN_VALUES`, `splitSearchTerms` del destino) y el mapeo de errores, el PATCH
  parcial, el not-found y la accesibilidad básica funcionan contra la API real. Pero el campo `number`
  no decimal corrompe lo que se escribe (`1.05` → `15`), la navegación con atrás/adelante descarta en
  silencio los cambios sin guardar, un refetch con datos nuevos pisa el borrador pese a que el código dice
  protegerlo, y el foco no va al campo con error en `belongsTo` ni tras un 422 del servidor. Los cuatro
  arreglos son cortos.

## 1. Verificación ejecutada

BD aislada `fila_test_wp16rev` en el Postgres nativo `:5432` (DBngin, rol `fila`), creada con
`CREATE DATABASE` y `prisma migrate deploy` (sin `migrate reset`, sin tocar `fila_dev`/`fila_test` ni
otras BDs). Puertos API `4650` / web `3650` con `playwright.lane.config.ts` local
(`NEXT_DIST_DIR=.next-e2e-wp16rev`). `.env`, config de lane, `.next-e2e-wp16rev`, probes y BD borrados al
terminar.

| Qué | Resultado |
|---|---|
| `pnpm i` | ✅ lockfile al día |
| `pnpm turbo build typecheck lint test --force` | ✅ 25/25 tareas; `@fila-ts/react` 28 archivos de test (incluidos `fila-module.contract.test.ts` y `resource-form.test.tsx`) |
| `pnpm --filter @fila-ts/nest test:e2e` | ✅ 68/68 |
| `pnpm --filter @fila-ts/example-api test:e2e` | ✅ 110/110 |
| Playwright (lane config) | ✅ 25/25, incluidos los 4 de `resource-form.spec.ts`, sin errores de consola ni avisos de hidratación (lo comprueba el `afterEach`) |
| Probe en Chrome real con el `FormFieldRenderer` real (bundle esbuild) y un campo `z.number()` | ❌ escribir `1.05` deja `15` en el input y en el form (B1) |
| Probes Playwright contra la lane (borrados) | axe-core sin violaciones en create, create con errores y edit; búsqueda lenta + rápida → gana la última (`Customer 01`); 12 palabras y 300 caracteres → solo 200, nunca 400; vaciar `belongsTo` y guardar → error de cliente bajo el campo, sin PATCH; `aria-describedby` del combobox apunta al mensaje de error; recarga con cambios → `beforeunload`; **adelante/atrás con cambios → sin aviso y cambios perdidos (I1)**; **error solo en `belongsTo` → el foco se queda en el botón Create (I3)** |
| Probes vitest con `<FilaPanel>` + MSW (borrados) | **refetch con datos distintos mientras el form está sucio → el borrador se sustituye por el valor del servidor y el PATCH envía ese valor (I2)**; volver al valor original → form limpio, sin `confirm` al salir ✅ |
| `turbo run build --filter=@fila-ts/react --dry` | Ahora arrastra `@fila-ts/nest#build` y `@fila-ts/example-resources#build` (en `main` solo `core`) (N8) |

## 2. Hallazgos

### B1 · Un campo `number` no decimal (`z.number()`) no deja escribir decimales con cero intermedio: `1.05` → `15`

- **Dónde**: `packages/react/src/form/form-field-renderer.tsx:236-248`.
- **Causa**: el input `type="number"` es controlado con un **string**,
  `value={String(rhf.value)}`, y `onChange` guarda `Number(raw)`. React, para `type="number"`, solo
  reescribe el DOM si `element.value != value`. Al pasar un string, la comparación es entre strings:
  `"1.0" != "1"` es cierto y React pisa lo escrito con `"1"`. Con un número (`1`), `"1.0" != 1` es falso y
  React no lo tocaría.
- **Escenario (probe en Chrome real)**: un campo `{ type: 'number', name: 'ratio' }` con
  `ratio: z.number()`. Tras escribir `1.05`, el input muestra `15` y `watch('ratio') === 15`. Lo mismo con
  `0.05` → `5` y con `2.50` → `25`. Se guardan datos erróneos sin ningún aviso. Los recursos de ejemplo no
  lo detectan: `stock` es `int` y `price`/`total` son `decimalString()`, que se pintan como texto.
- **Arreglo**: pasar el número tal cual (`value={typeof v === 'number' ? v : ''}`) o, mejor, guardar el
  texto escrito en un estado local y sincronizarlo solo cuando cambie el valor del form. Añadir un test que
  escriba `1.05` en un campo `float`. En jsdom no se reproduce (sanea `type=number` de otra forma), así que
  conviene un e2e o un recurso de ejemplo con un `float`.

### I1 · Atrás/adelante del navegador con cambios sin guardar: no hay aviso y los cambios se descartan

- **Dónde**: `packages/react/src/form/use-unsaved-changes.ts:26-73` (solo escucha `beforeunload` y los
  clics en `<a>`) y `packages/react/src/form/resource-form.tsx:211-225` (al ocultarse con `<Activity>`,
  `reset` vuelve al registro guardado).
- **Escenario (probe)**: abrir `/panel/orders/:id/edit` → Cancel (navegación cliente) → atrás (vuelve el
  edit) → escribir en Notes → adelante. No hay diálogo y la URL pasa a `/panel/orders`. Al volver atrás,
  Notes muestra el valor original: el borrador se ha perdido sin preguntar. En cambio, la recarga sí
  dispara `beforeunload` ✅. Es el gesto más habitual para salir de un formulario. El brief pedía cubrir la
  navegación con atrás/adelante y el e2e no lo prueba.
- **Arreglo** (elegir uno):
  - **a)** Interceptar `popstate` mientras el form esté sucio: un `pushState` centinela al activarse y, en
    `popstate`, `confirm`; si se cancela, volver a hacer `history.go(1)` o `pushState`. Es el patrón
    habitual con el App Router, que no permite bloquear la navegación.
  - **b)** Más simple: no hacer `reset` al ocultarse con `<Activity>` cuando el form está sucio. Así
    "adelante, y luego atrás" recupera el borrador (`Activity` conserva el estado), y el `reset` se
    reserva para la navegación confirmada por enlace.

  Documentar la limitación que quede y añadir el caso al e2e.

### I2 · Un refetch con datos nuevos pisa el borrador aunque el código diga protegerlo

- **Dónde**: `packages/react/src/form/resource-form.tsx:190-209` frente a `@refinedev/react-hook-form`
  `useForm` (`applyValuesToFields(getRegisteredFields(), data, false)` en el efecto sobre `query.data`).
- **Causa**: el comentario *"Do not clobber in-progress user edits on a background refetch"* solo evita
  **nuestro** `reset`. El `useForm` de Refine ya ha llamado a `setValue` en todos los campos registrados
  con `respectDirty = false` cada vez que cambia `query.data`. `dirtyFields` sigue marcando el campo, así
  que el PATCH envía el valor que acaba de llegar del servidor como si fuera el del usuario.
- **Escenario (probe vitest con `<FilaPanel>` y MSW)**: en edit, escribir `Draft` en Notes y llamar a
  `queryClient.invalidateQueries()`. El GET responde `notes: 'Server changed'`. El textarea pasa a
  `"Server changed"` y Save envía `{"notes":"Server changed"}`. Con datos idénticos no pasa nada (el
  structural sharing mantiene la referencia). Hoy lo provocan la invalidación del detalle por otra
  mutación del mismo recurso o un `refetchInterval`. En cuanto haya live provider o `refetchOnWindowFocus`,
  pasará a menudo.
- **Arreglo**: no depender del orden de microtasks de Refine. Usar `useForm` de `@refinedev/core`
  (headless) para la query y la mutación, y `useForm` de react-hook-form con
  `values: record ? recordToFormValues(resource, record) : undefined` y
  `resetOptions: { keepDirtyValues: true }`. RHF ya implementa el "refetch sin pisar lo sucio", y desaparece
  la hidratación por `queueMicrotask`. Otra opción, más frágil: tras el `setValue` de Refine, restaurar los
  campos sucios. Añadir el probe como test.

### I3 · El foco no va al primer error en `belongsTo` (ni en `toggle`) ni tras un 422 del servidor

- **Dónde**: `packages/react/src/form/belongs-to-field.tsx:197-205` (`ComboboxInput` no recibe el `ref`
  de RHF; `BelongsToFieldProps` no lo admite), `packages/react/src/form/form-field-renderer.tsx:74-83`
  (`Switch` sin `ref`) y `packages/react/src/form/resource-form.tsx:159` (`setError` sin
  `{ shouldFocus: true }`).
- **Escenario (probe)**: en `/panel/orders/create`, rellenar Reference y Total, dejar Customer vacío y
  pulsar Create. Customer queda con `aria-invalid="true"`, pero el foco sigue en el botón Create. RHF
  solo enfoca los campos cuyo `ref` tiene `.focus()`. Con todo vacío, el foco sí va a Reference ✅. Tras un
  422 del servidor (unique, FK), el mensaje aparece bajo el campo, pero el foco no se mueve.
- **Arreglo**: añadir `inputRef` a `BelongsToFieldControl`, pasarle `rhf.ref` y reenviarlo al
  `ComboboxInput`; pasar `rhf.ref` al `Switch`. En `onMutationError`, enfocar el primer campo con error del
  servidor (`setError(name, …, { shouldFocus: true })` solo en el primero, en el orden de
  `resource.form.fields`) o, si solo hay errores de form, enfocar el banner (`tabIndex={-1}`).

### Menores (N)

- **N1 · El resolver envía al servidor los valores ya transformados por zod.**
  `resource-form.tsx:101-105, 244-248`. `zodResolver(schema)` devuelve la salida de `parse`
  (`trim().toUpperCase()`, `transform(v => v || null)`, defaults), y el servidor vuelve a parsearla. Con
  transformaciones idempotentes (las de los ejemplos) no se nota, pero una transformación no idempotente
  (`transform(v => v * 100)`, prefijos) se aplicaría dos veces. Usar `zodResolver(schema, undefined, { raw: true })`:
  el servidor ya valida y transforma.
- **N2 · `custom()` compone mal la URL si `url` trae `#` o claves repetidas.**
  `packages/react/src/data/data-provider.ts:419`. `resolveCustomUrl` conserva el hash, así que
  `x#frag` + query → `x#frag?ids=1` (el query acaba en el fragmento). Con un `?` dentro del hash se añade
  `&`. Una clave que ya esté en `url` y también en `query` (`search`) se repite → 400 *search repetido*.
  Componer con `new URL(...)` y `searchParams.append`, y rechazar duplicados de `search`/`sort`/`filters`.
- **N3 · Varios errores bajo el mismo campo raíz se pisan.** `resource-form.tsx:156-161`. Con
  `items.0.quantity` y `items.1.price`, cada `setError('items', …)` sustituye al anterior, y protocol §9.2
  exige mostrar todos. Hoy no hay campos anidados, así que el fallo es latente: acumular los mensajes por
  raíz antes de llamar a `setError`.
- **N4 · `redirect={false}` deja el aviso de cambios desactivado.** `resource-form.tsx:148-153, 249-251`.
  `savedRedirecting` pasa a `true` y, en create, nada lo vuelve a `false` (en edit sí lo hace el refetch).
  Los cambios posteriores no avisan. Además, el form de create se resetea al registro creado, así que un
  segundo envío crea un duplicado. Con `redirect === false`, no poner `savedRedirecting` y, en create,
  resetear a `createDefaultValues`.
- **N5 · `warnWhen` de Refine queda desincronizado tras un envío fallido.** `use-unsaved-changes.ts:27`.
  `onFinish` de Refine hace `setWarnWhen(false)`, y el efecto no vuelve a ejecutarse porque `active` no
  cambia. Las escuchas propias siguen funcionando, así que hoy solo es cosmético, pero el README y la
  desviación dicen "sincronizado". Volver a llamar `setWarnWhen(true)` en el `catch` de `onSubmit` o
  quitar la promesa del README.
- **N6 · `min`/`step` se ignoran en silencio en los campos `decimalString()`.**
  `form-field-renderer.tsx:194-219`. `orders.total` declara `min: 0, step: 0.01`, pero se pinta como
  `type="text"`. Documentarlo o validar `min` en cliente con el valor decimal.
- **N7 · `datetime` trunca segundos y milisegundos al editar.** `form-values.ts:222-235`.
  `toDateTimeLocalInput` usa solo `HH:mm`, así que editar un minuto pone los segundos a `00`. Faltan tests
  con una `TZ` distinta de UTC y con un hueco de DST. Añadir `step="1"` y un test con `TZ=America/New_York`.
- **N8 · El test de contrato acopla `@fila-ts/react` a Nest.** `packages/react/package.json` (devDeps
  `@fila-ts/nest`, `@nestjs/*`, `reflect-metadata`, `rxjs`). Turbo cuenta las devDependencies en
  `^build`: `build --filter=@fila-ts/react` ahora construye también `nest` y `example-resources`, y
  cualquier cambio en `nest` invalida la caché de `react`. El `import(nestPkg)` dinámico existe solo para
  esquivar `tsc`. Coincido con la propuesta del implementador: moverlo a un workspace de integración
  (`packages/integration` o `apps/contract-tests`).
- **N9 · `key={message}` en el banner.** `resource-form.tsx:314-316`. Dos `_form` iguales dan claves
  duplicadas. Usar el índice.
- **N10 · El mensaje de un `belongsTo` requerido vacío es el del codec.** El usuario ve *"Expected a
  positive integer id (1–2147483647) without signs, spaces or leading zeros"* bajo Customer (probe). Ver
  §4: el arreglo es de core.

## 3. Puntos pedidos

- **Cliente de options** ✅. `relationOptionsParams` usa `serializeOptionsQuery` (un `ids` por id; las
  comas en `stringId` sobreviven), tope `MAX_IN_VALUES`, `ids: []` → `null` e id `''` rechazado.
  `fetchRelationOptions` deduplica, trocea por 100 y conserva el orden. `search` se acota con
  `boundSearch(search, splitTerms)`. **Lee el campo correcto**: `BelongsToFieldControl` pasa
  `relation.resource().table.splitSearchTerms`, que `defineResource` resuelve a booleano y es lo mismo que
  usa el servidor (`whitelist.search.splitTerms`, `resource.service.ts:119`).
- **`custom()`** ✅ con `URLSearchParams` y con arrays (parámetros repetidos, `null`/`undefined` omitidos);
  ver N2 para URLs con hash o claves repetidas.
- **Test de contrato vivo** ✅, con matices. Prueba de verdad el contrato del query string y de los errores:
  usa el `parseOptionsQuery`, la validación, el filtro de excepciones y el mapeo de P2002/403 reales de
  `FilaModule`. El test de 10 palabras sobre `customers` fallaría con 400 si el cliente no acotara, y el de
  `countries` (`splitSearchTerms: false`) comprueba que no se recorta. No prueba la semántica de la BD: la
  delegate en memoria hace `contains` a mano y el P2002 está fabricado. Tampoco cubre `BelongsToFieldControl`,
  que sí está cubierto en `resource-form.test.tsx` y en el e2e. Ver N8 por el acoplamiento.
- **Errores** ✅. 422 por path bajo su campo, FK bajo `customerId`, unique bajo cada campo del constraint
  (con un campo no renderizado va al banner con prefijo), `_form` y 403 en el banner `role="alert"`, 409/5xx
  sin `errors` → mensaje en el banner. `disableServerSideValidation: true` es necesario y correcto: sin él,
  Refine descarta las claves que no están en `_variables` (`_form`, el campo hermano de un unique compuesto
  en un PATCH parcial). Ver I3 (foco) y N3.
- **PATCH parcial** ✅. Solo claves sucias y actualizables; volver al valor original limpia el form (probe);
  `null` y `''` se normalizan por nulabilidad; tras guardar, el refetch hidrata y limpia. Ver I2.
- **Not-found en edit** ✅: una sola petición (e2e) y un estado dedicado sin "Retry".
- **Aviso de cambios** ⚠️: enlaces internos ✅, `beforeunload` ✅, `<Activity>` ✅ (descarta al ocultar);
  atrás/adelante ❌ (I1).
- **Fechas**: `date` en `DateOnly` sin `new Date()` ✅; `datetime` local ↔ ISO UTC coherente en ida y
  vuelta, ver N7.
- **`belongsTo` combobox** ✅. Etiqueta inicial desde la relación embebida y confirmada con `?ids=`;
  debounce de 200 ms; carreras resueltas por la `queryKey` (probe); un valor fuera de las opciones se
  muestra como la opción resuelta o `#<id>`; sin el filtrado de Base UI cuando es `searchable`, así que se
  encuentra por email.
- **Accesibilidad** ✅ axe en jsdom y en Chrome; labels y `aria-describedby` → mensaje; ver I3.
- **Hidratación/SSR** ✅ sin avisos en el e2e. Edit no renderiza campos hasta tener datos de cliente, y
  create no depende de la zona horaria.
- **Peer `@hookform/resolvers` `^7.0.0`** ✅: peer `react-hook-form ^7.55.0` y `zod ^3.25 || ^4` encajan
  con los peers de `@fila-ts/react`; `example-web` lo declara.

## 4. Decisiones de la desviación y propuestas

- **Query de options como objeto plano en vez de `URLSearchParams`** ✅ correcto: TanStack Query hashea con
  `JSON.stringify`, y un `URLSearchParams` se serializa como `{}`, así que todas las búsquedas compartirían
  caché.
- **`disableServerSideValidation` + `getFormErrors`** ✅ (ver §3).
- **Hidratación con `queueMicrotask` después de la de Refine** ⚠️: depende del orden interno de efectos y
  microtasks de `@refinedev/react-hook-form` 5.0.4, y no protege del refetch (I2). Recomiendo el cambio
  descrito en I2 (`values` + `keepDirtyValues`).
- **Guardia de cambios propia** ✅ bien motivada (el router de Next App no tiene `UnsavedChangesNotifier`),
  pero incompleta (I1) y con N5.
- **Etiqueta del `belongsTo` desde la relación** ✅ y **`filter={null}` con `searchable`** ✅.
- **Propuesta: mensaje amigable para un `belongsTo` vacío** ✅ de acuerdo. Mejor en core: que los
  `schema` de los codecs den *"Required"* (o *"Select a {relation}"* desde `belongsTo`) para
  `null`/`undefined`, en lugar de un parche en el form, para que la API dé el mismo texto.
- **Propuesta: tests multi-paquete en un workspace de integración** ✅ de acuerdo (N8).
- **Propuesta: puertos de Playwright por variable** ✅ de acuerdo; esta revisión ha vuelto a necesitar un
  config local.

## 5. Qué hacer antes del merge

1. **B1**: input `number` controlado con un número (o con estado local de texto) y test con `1.05`.
2. **I1**: interceptar `popstate` o no resetear al ocultarse con el form sucio; añadirlo al e2e.
3. **I2**: hidratación con `values`/`keepDirtyValues` de RHF (o restaurar los campos sucios), con el test
   del refetch.
4. **I3**: `ref` en `belongsTo`/`toggle` y foco al primer error del servidor.
5. Recomendado: N1–N5 y N9 en este commit; N6–N8 y N10 en WP1.7 o en core.

## 6. Correcciones

Rama `wp/1.6-review-fixes` (sobre `7159a6b`):

| Hallazgo | Estado | Commit | Detalle |
|---|---|---|---|
| **B1** (`number` no decimal) | ✅ Arreglado | `353d516` (+ ajuste caret en e2e en `89b0871`) | `NumericInput` (`type="text" inputMode="numeric" \| "decimal"`) con estado de texto local sincronizado solo ante cambios externos; conserva `1.05`, `0.05`, `2.50` y valores intermedios (`-`, `1.`), convirtiendo a `number` o preservando el string inválido para rechazo por Zod. Tests unitario y Playwright en Chrome real. |
| **I2** (refetch pisa borrador) | ✅ Arreglado | `02ef27e` | Sustituido `@refinedev/react-hook-form` por `useForm` headless de `@refinedev/core` + `useForm` de `react-hook-form` con `values: serverValues` y `resetOptions: { keepDirtyValues: true, keepDirty: true, keepErrors: true }` (y `FULL_RESET` en resets explícitos). Se elimina la hidratación por `queueMicrotask` y se añade aviso `role="status"` con botón *Reload latest* cuando un refetch cambia el registro en servidor mientras hay cambios sin guardar. Test de refetch + guardado + *Reload latest*. |
| **I3** (foco al primer error) | ✅ Arreglado | `dcb7e66` | `inputRef` en `BelongsToFieldControl` → `ComboboxInput` y `ref={rhf.ref}` en `Switch`; `onMutationError` ordena por `resource.form.fields`, marca `{ shouldFocus: true }` en el primero y difiere `setFocus()` / foco del banner (`tabIndex={-1}`) a `!isSubmitting` para no perder el foco mientras los controles están `disabled`. Tests unitarios (`belongsTo`, `toggle`, 422 campo y `_form`) y aserciones Playwright en Chrome real. |
| **I1** (atrás/adelante + `<Activity>`) | ✅ Arreglado | `cb2487b`, `89b0871` | `useUnsavedChangesGuard` registra un listener global de `popstate` (diferido un macrotask en cleanup para que el ocultado síncrono de `<Activity>` por Next no lo desinstale en mitad del `popstate`), pregunta con `confirm`, llama a `onDiscard` al confirmar y revierte con `history.go(delta)` usando `window.navigation.currentEntry.index` al cancelar; `<Activity>` deja de resetear borradores sucios no confirmados. Límites documentados en JSDoc y `packages/react/README.md`. Tests unitarios y Playwright en Chrome real (Forward y Back). |
| **N1, N4, N5, N6, N7** | ✅ Arreglados | `f2da083` | N1: `zodResolver(..., { raw: true })`; N4: `redirect={false}` mantiene la guardia activa y resetea create a defaults; N5: re-sincroniza `setWarnWhen(true)` en `catch`; N6: documentado en `packages/react/README.md`; N7: `step="1"` y segundos en `toDateTimeLocalInput` + test con `TZ=America/New_York`. |
| **N2** (`custom()` URL `#` y claves repetidas) | ✅ Arreglado | `32b2a59` | Composición con `new URL(...)` antes del fragmento `#` y rechazo de duplicados de `search`/`sort`/`filters` con `invalid_request`. |
| **N3, N9** (errores anidados y claves del banner) | ✅ Arreglados | `dcb7e66` | Agrupación de mensajes por campo raíz en `onMutationError` y clave única por índice en el banner. |
| **N8** (desacoplar build de `@fila-ts/react` de Nest) | ✅ Arreglado | `0d9f416` | Test de contrato movido a `apps/contract-tests` (`@fila-ts/contract-tests`) y retiradas devDeps de Nest en `packages/react`. `turbo run build --filter=@fila-ts/react --dry` solo construye `@fila-ts/core` y `@fila-ts/react`. |
| **N10** (mensaje `belongsTo` vacío) | ⏳ Pendiente | — | Cambio en codecs de `@fila-ts/core` (diferido a core / WP1.7 según §4–§5). |

### Verificación tras correcciones

BD aislada `fila_test_wp16fix` en Postgres nativo `:5432` (`prisma migrate deploy`, sin `migrate reset`, eliminada al finalizar) y puertos API `4660` / web `3660` vía `playwright.lane.config.ts` local (`NEXT_DIST_DIR=.next-e2e-wp16fix`, limpiado junto con `.env` y `apps/example-web/tsconfig.json`):

- `pnpm turbo build typecheck lint test --force`: ✅ 28/28 (`@fila-ts/react` 27 archivos / 322 tests; `@fila-ts/contract-tests` 1 archivo / 3 tests).
- `pnpm turbo run build --filter=@fila-ts/react --dry`: ✅ solo `@fila-ts/core` y `@fila-ts/react`.
- `pnpm --filter @fila-ts/nest test:e2e`: ✅ 68/68.
- `pnpm --filter @fila-ts/example-api test:e2e`: ✅ 110/110.
- Playwright en Chrome real (lane 4660/3660): ✅ 26/26 (incluidos los 5 de `resource-form.spec.ts`: B1, I1 Back/Forward, I3 foco cliente y 422, not-found).
