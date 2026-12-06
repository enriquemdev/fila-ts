# Revisión WP2.0 · Contratos de Fase 2 (`@fila-ts/core` + protocolo + `@fila-ts/nest`)

- **Alcance**: `origin/main` (`cb7b3d8`) ... `origin/wp/2.0-contracts` (`9a913b4`), 35 archivos (+5 193 / -85). Incluye `packages/core/src/{policy,protocol,resource}/**`, `packages/nest/src/{contracts.ts,module/define-resource-server.ts}`, ajuste mínimo en `packages/react/src/form/form-values.ts`, `docs/protocol.md` (§12–§18), `docs/WORKPLAN.md` (§7), `docs/PLAN.md` y `packages/core/README.md`.
- **Revisor**: revisión adversarial cruzada independiente (modelo de otra familia, solo lectura sobre el código). Fecha: 2026-12-06.
- **Veredicto**: **listo con condiciones (cambios requeridos antes de abrir las lanes 2.1–2.8)** (§5).

---

## 1. Verificación ejecutada

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Lockfile al día, sin nuevas dependencias en `packages/core`. |
| `pnpm turbo build typecheck lint test --force` | ✅ **27/27 tareas** (0 en caché, 17,7 s). Unit tests: `@fila-ts/core` **549**, `@fila-ts/nest` **312**, `@fila-ts/react` **377**, `@fila-ts/example-resources` **29**, `@fila-ts/contract-tests` **3**, `@fila-ts/example-api` **1** (total **1 271**). |
| Inspección de bundle (`packages/core/dist/index.js`) | ✅ Único import externo: `zod` (peer `^4.6.0`). Cero deps nuevas, cero metadata de Prisma ni código de servidor en `core`. |
| Probes temporales de tipos (`tsc --noEmit` en `@fila-ts/nest`, borrados) | Verificaron inferencia de `actions: ({ action }) => …`, `ActionHandlerContext` por `kind`, asignabilidad a `AnyResource` y `AnyResourceServer`, relaciones cíclicas `belongsTo` + `hasMany`, rechazo de `belongsTo` en `action.fields` y tipado contextual de `fillForm` / `default` (detectó **I4**). |
| Probes temporales de runtime (13 casos en Vitest sobre `@fila-ts/core`, borrados) | Confirmaron **B1** (3 vectores de bypass en `applyFormRules`), **B2** (orden `isActionVisible` en `evaluateRecordAbilities`), **I1**, **I2**, **I5**, **I6**, **N1**, **N2** y **N3**. |

No se modificó código ni se tocó ninguna BD (WP2.0 no introduce endpoints ni migraciones ejecutables).

---

## 2. Evaluación general por área

### Lo que está bien diseñado
- **Frontera servidor/cliente y cero dependencias nuevas**: las policies y los action handlers viven exclusivamente en `defineResourceServer` (`@fila-ts/nest`); `packages/core/dist/index.js` solo importa `zod`; `filaMetadata` no entra en el bundle del cliente; el `select` sigue siendo estrictamente opt-in (`whitelist.select` + relaciones declaradas).
- **Compatibilidad hacia atrás con Fase 1 (resources v0)**: `form.fields` plano convive con `form.schema` (expuesto siempre como ambos en `Resource.form`); las claves nuevas de `ResourceWhitelist` son opcionales; `deriveFase2` está aislado; los 4 resources de `example-resources`, `contract-tests` y 377 tests de `@fila-ts/react` pasan sin cambios salvo 1 línea en `resolveSelectOptions`.
- **Inferencia y asignabilidad**: el patrón `actions: ({ action }) => ({ … })` infiere `kind`, `ActionData` y `ActionHandlerContext` (`record` en `row`, `records` en `bulk`, sin `record` en `header`); los resources concretos y `ResourceServer` siguen siendo asignables a `AnyResource` / `AnyResourceServer` gracias a `Bivariant` y al borrado controlado de tipos en `Resource.form`.
- **Seguridad base del protocolo**: ruta única `POST /:resource/actions/:action` con sobre estricto; `redirect` restringido a páginas del panel (sin URLs externas); notificaciones en texto plano; separación clara entre `scope` (404 / "no cuenta") y `policy` (403); `defineResourceServer` rechaza `policy` y `actions` en runtime hasta WP2.1/WP2.2; `Map` y `Object.hasOwn` usados de forma consistente contra prototype pollution; separación limpia `form` vs `table` vs `infolist` (alineado con PLAN §6).

### Dónde hay riesgos caros de cambiar después
1. **Motor de reglas reactivas (`applyFormRules`)**: tres bypasses reales en el contrato compartido cliente/servidor (**B1**).
2. **Forma de `policy.actions` para `bulk`/`row` y evaluación de `isActionVisible` con `can`**: trampa silenciosa de 403/500 y deadlock de orden en `evaluateRecordAbilities` (**B2**).
3. **Olas y propiedad de rutas de los briefs 2.1–2.8**: colisiones a 3 bandas en Ola B, rutas omitidas y ejemplos que no coinciden con `schema.prisma` (**B3**).
4. **Política por defecto ante regla ausente** (**I1** / Pregunta 1) y varios huecos de protocolo entre `actions`, `options/:relation`, `softDeletes`, `relationManagers` y `$abilities` (**I2–I8**).

---

## 3. Hallazgos (verificados, por gravedad)

Resumen: **3 blocker (B) · 8 important (I) · 8 nit (N)**.

### Blocker (B)

#### B1 · `applyFormRules` permite bypass de reglas reactivas por campos no escribibles falsificados, `options` dinámicas omitidas en `PATCH` y defaults de schema omitidos en `POST`
- **Dónde**: [`packages/core/src/resource/form-rules.ts:96-188`](../../packages/core/src/resource/form-rules.ts:96-188), [`docs/protocol.md:694-714`](../protocol.md:694-714).
- **Escenarios reproducibles (Probes 1–3)**:
  1. **Escalada vía campo denegado/deshabilitado falsificado**: supóngase un campo `role` denegado por `policy.fields.role` (o `disabled: true`) y un campo `adminNotes` con `visible: ({ get }) => get('role') === 'admin'` (o `options`/`required` dependiente de `get('role')`). Un usuario sin permiso envía `PATCH { role: 'admin', adminNotes: 'escalated' }` sobre un registro con `role: 'user'`. `applyFormRules` evalúa todos los campos una sola vez contra `input.values = { ...record, ...body }` *antes* de descartar `role`: resultado `dropped: ['role']`, pero `adminNotes` leyó `get('role') === 'admin'`, resultó `writable: true` y **permaneció en `result.data`** (`{ adminNotes: 'escalated' }`). Lo mismo permite desactivar un `required` enviando un valor falsificado en un campo bloqueado.
  2. **Bypass de `options` dinámicas en `PATCH`**: en el propio fixture `issues` (`packages/core/src/test/fixtures-f2.ts:52-62`), con registro `{ status: 'open', priority: 2 }`, el cliente envía `PATCH { status: 'closed', reason: 'done' }` (omitiendo `priority`, como hace `pickDirtyPatch`). `form-rules.ts:180` comprueba `Object.hasOwn(body, field.name)` (asimétrico con `required`, que comprueba `input.values` en la línea 173). Resultado: `errors: {}` y se persiste `{ status: 'closed', priority: 2 }`, violando `options` de `status === 'closed'` (solo `priority: 1`).
  3. **Bypass de `required`/`options` en `POST` (y actions) al omitir un campo con `.default()`**: si `input` tiene `status: z.enum(['open', 'closed']).default('open')` y `reason` tiene `required: ({ get }) => get('status') === 'open'`, un `POST {}` hace que `applyFormRules` vea `get('status') === undefined` → `errors: {}`, y después `input.parse(rules.data)` rellena `status: 'open'`, creando un registro en estado `'open'` sin `reason`. Ocurre igual con `action.form` que tenga `.default(...)` (como `notify` en `fixtures-f2.ts:102`).
- **Arreglo sugerido**:
  1. Evaluar en `applyFormRules` hasta **punto fijo** (acotado, p. ej. máx. `Math.min(fields.length + 1, 8)` pasadas): tras cada pasada, para todo campo `!writable` que venía en `body`, eliminar su clave de `effectiveValues` (en `edit`, restaurar `record[name]`; en `create`/`action`, quitarla o dejar el default) y reevaluar si cambió algún `writable`. Si no converge (ciclo de reglas), fallar cerrado marcando los campos inestables como `!writable`.
  2. En `options`: validar contra `effectiveValues[field.name]` (no solo `body[field.name]`) cuando el campo es escribible — o al menos si `typeof field.options === 'function'` — y documentar el criterio en `protocol.md §14.2` con tests explícitos de `PATCH`.
  3. Para defaults de schema en `create`/`action`: incorporar los defaults estáticos del schema de entrada para claves ausentes en `values` inicial (o reevaluar `required`/`options` sobre el resultado ya parseado por el schema cuando se apliquen defaults, sin reintroducir claves descartadas).

#### B2 · `policy.actions` usa una sola firma `(user, record | undefined)` que rompe las acciones `bulk` en silencio, y `evaluateRecordAbilities` tiene un deadlock con `can` en `isActionVisible`
- **Dónde**: [`packages/core/src/policy/abilities.ts:104-110`](../../packages/core/src/policy/abilities.ts:104-110), [`packages/core/src/policy/abilities.ts:220-295`](../../packages/core/src/policy/abilities.ts:220-295), [`docs/protocol.md:641-645`](../protocol.md:641-645).
- **Escenarios reproducibles (Probe 6 + análisis de tipos)**:
  1. **Trampa de 403/500 en `policy.actions` de acciones `bulk`**: según `protocol.md §12.3` y `§13.3`, para una bulk action `cancel` el servidor invoca `policy.actions.cancel(user, undefined)` tanto en `GET /_me` como en la puerta del endpoint `POST /:resource/actions/cancel`, y luego `policy.actions.cancel(user, record)` por cada registro. Sin embargo, el tipo es `PolicyRule<TUser, InferRecord<R>>` (`record: Rec | undefined`) para *todas* las actions. Si un desarrollador escribe la regla natural `cancel: (user, order) => user.role === 'agent' && order?.status === 'pending'`, TypeScript compila sin errores, pero `undefined?.status === 'pending'` da `false`: **el botón desaparece en `_me` y la acción responde 403 siempre**. Además, para `kind: 'row'`, `record` nunca es `undefined` pero el tipo obliga a escribir `record?.`; y para `kind: 'header'`, expone un segundo parámetro que siempre es `undefined`.
  2. **Deadlock en `evaluateRecordAbilities` y ausencia de `visible` en `evaluateResourceAbilities`**: `RecordAbilityOptions.isActionVisible` tiene firma `(name: string) => boolean` y se ejecuta en `abilities.ts:274-277` **antes** de calcular `view`, `update`, `delete`, `restore`, `forceDelete` (líneas 286–291; verificado en Probe 6). Como `ActionContext` (`actions.ts:101-104`) entrega `can(ability)` a `visible`, una action con `visible: ({ record, can }) => record?.status === 'pending' && can('update')` no puede evaluarse correctamente dentro de `evaluateRecordAbilities` sin evaluar las record abilities dos veces. De forma análoga, `evaluateResourceAbilities` (`abilities.ts:239-263`) no acepta `isActionVisible` para actions `header` (cuya `visible` puede ser `false` o depender de `can('create')`), haciendo que `_me` muestre botones `header` que luego dan 403.
- **Arreglo sugerido**:
  1. Discriminar el tipo de `ResourcePolicy.actions` por `R['actions'][K]['kind']`:
     - `header`: `(user: TUser) => Awaitable<boolean>`
     - `row`: `(user: TUser, record: InferRecord<R>) => Awaitable<boolean>`
     - `bulk`: `((user: TUser) => Awaitable<boolean>) | { readonly any?: (user: TUser) => Awaitable<boolean>; readonly record?: (user: TUser, record: InferRecord<R>) => Awaitable<boolean> }` (una función simple sirve de regla por usuario; el objeto separa puerta y filtro por registro, como `deleteAny`/`delete`, sin `record?.` engañoso).
  2. En `evaluateRecordAbilities`: evaluar primero `view`/`update`/`delete` (+ `restore`/`forceDelete`), construir las record abilities base y pasar `can` (combinado con `resourceAbilities` opcional) o los flags a `isActionVisible(name, flags)` antes de rellenar `actions`. En `evaluateResourceAbilities`: evaluar los built-ins primero y aceptar `isActionVisible` para actions `header` (nunca para `bulk`, cuyo `visible` depende de cada registro).

#### B3 · Olas y briefs de WP2.1–WP2.8 (`WORKPLAN.md §7`): colisiones de rutas en paralelo, dependencias omitidas y ejemplos incompatibles con `schema.prisma`
- **Dónde**: [`docs/WORKPLAN.md:585-601`](../WORKPLAN.md:585-601), [`packages/nest/src/module/controller.factory.ts:108-116`](../../packages/nest/src/module/controller.factory.ts:108-116), [`apps/example-api/prisma/schema.prisma:28-43,67-81`](../../apps/example-api/prisma/schema.prisma:28-43).
- **Escenarios concretos**:
  1. **Colisión triple en Ola B (`2.2`, `2.4`, `2.5` en paralelo)**: la línea 587 indica lanzar Ola B *"cuando 2.1 esté en `main`"*, ignorando que 2.4 y 2.5 también dependen de **2.3** (y 2.5 depende de **2.2** para actions dentro del relation manager). Además las tres lanes modifican simultáneamente **`packages/nest/src/module/**`** (`controller.factory.ts`, `resource.service.ts`, `registry.ts`), y 2.5 necesita tocar **`packages/react/src/table/**`** (`listPath`, solapado con 2.2), **`packages/react/src/form/**`** (prefill `?<foreignKey>=<id>`, solapado con 2.4) e **`infolist/**`** (montar los relation managers en View), rutas ausentes en el brief de 2.5.
  2. **Solapamientos en Ola A (`2.1`, `2.3`, `2.8` en paralelo)**:
     - **2.1** promete *"ocultar o deshabilitar create/edit/delete según las abilities"*, que viven en `packages/react/src/table/**` y `form/**` (fuera de sus rutas y solapado con 2.8 y 2.3).
     - **2.3** necesita registrar la vista `view` por defecto en `packages/react/src/panel/default-views.ts` (propiedad de 2.1) y actualizar `orders` en `apps/example-resources/src/**` (propiedad de 2.8).
  3. **Colisión en Ola C (`2.6` y `2.7` en paralelo)**: `apps/example-api/prisma/schema.prisma:36-43` no tiene columna `avatar` en `User`, por lo que 2.7 también requiere migración en `apps/example-api/prisma/**` (solapado con la migración `deletedAt` de 2.6), además de tocar `packages/nest/src/module/**`, `apps/example-resources/src/**` y `packages/core/src/resource/**`. Asimismo, 2.6 omite `packages/react/src/layout/**` (cmd+K en topbar) y `packages/react/src/data/**` (`getMany` con `trashed=with` y `_search`) en sus rutas propias.
  4. **Ejemplos desalineados con `schema.prisma`**: el brief de 2.1 pide prohibir `delete` de `orders` si `status = paid` y el de 2.2 pide `orders.markPaid` con form `paidAt`, pero `OrderStatus` solo tiene `pending | processing | shipped | delivered | cancelled` y `Order` no tiene columna `paidAt`.
  5. **Frontera del pipe de validación entre 2.1 y 2.4**: `controller.factory.ts:113,116` ejecuta `FilaValidationPipe(resource.input/update)` como decorador `@Body(...)` antes de `FilaResourceService`. En 2.1 eso provocará que un `viewer` sin `create` reciba `422` en vez de `403` si envía un body inválido; y en 2.4 impide ejecutar `applyFormRules` antes de `resource.update` (que requiere leer `record` en el servicio).
- **Arreglo sugerido**:
  - Reordenar olas y deslindar archivos explícitamente (ver propuesta concreta en §5):
    - **Ola A**: `2.1` + `2.3` + `2.8` asignando un archivo distinto de `apps/example-resources/src/` a cada una (p. ej. `orders.ts` → 2.3, `products.ts` → 2.8), moviendo `default-views.ts` a la integración o dejándolo solo a 2.3, y aclarando si 2.1 añade checks de abilities en `table/` o deja la integración fina de botones de tabla a 2.2 (`resolveActions`).
    - **Ola B** (tras `2.1` y `2.3` en `main`): `2.2` + `2.4`, repartiendo `resource.service.ts` (2.2 crea `actions.service.ts` + ruta `actions/:action`; 2.4 mueve la validación de `create`/`update` del pipe al servicio para integrar `applyFormRules` y cierra el orden 403→422 en `create`).
    - **Ola C** (tras `2.2` y `2.4` en `main`): `2.5` + `2.6` (con archivos de `module/` y `table/` delimitados, añadiendo `layout/`, `data/`, `form/`, `infolist/` a sus rutas).
    - **Ola D** (tras `2.6`, secuencial por tocar `core` y `prisma`): `2.7`.
  - Ajustar los ejemplos de 2.1/2.2 al schema actual: p. ej. `orders`: prohibir `delete` si `status === 'delivered'` (o `'shipped'`), acción `markDelivered` o `cancel` con form `{ reason }` que guarda en `notes`, sin inventar migraciones fuera de 2.6/2.7.

---

### Important (I)

#### I1 · Regla ausente en un resource con `policy` permite por defecto (fail open), y `checkAbility(undefined, ..., 'field.x', ..., { strict: true })` contradice el contrato
- **Dónde**: [`packages/core/src/policy/abilities.ts:156-175`](../../packages/core/src/policy/abilities.ts:156-175), [`packages/core/src/policy/abilities.test.ts:100-112`](../../packages/core/src/policy/abilities.test.ts:100-112), [`docs/protocol.md:543-549`](../protocol.md:543-549).
- **Escenario (evidencia en `abilities.test.ts` + Probe 4)**:
  - En el propio `abilities.test.ts:38-50`, la policy busca limitar al rol `viewer`, pero omite `deleteAny`, `restoreAny`, `forceDeleteAny` y `actions.assignToMe`; por ello `evaluateResourceAbilities(policy, viewer, ...)` devuelve `deleteAny: true, restoreAny: true, forceDeleteAny: true, actions: { assignToMe: true }` (`abilities.test.ts:104-112`). Añadir una action nueva o activar `softDeletes` en un resource que ya tiene policy abre la operación a todos los roles en silencio.
  - En Probe 4, `checkAbility(undefined, {}, 'field.title', undefined, { strict: true })` devuelve `false` (línea 158), mientras `checkAbility({}, {}, 'field.title', undefined, { strict: true })` devuelve `true` (línea 170), contradiciendo el JSDoc (`abilities.ts:115,146`: *"Missing = writable, also in strict mode"*).
  - Además `fieldNames(policy)` (`abilities.ts:233-236`) y `protocol.md §14.2` solo evalúan `field.*` para claves declaradas en `policy.fields`, de modo que una regla en `policy.before` que filtre `check === 'field.role'` sin entrada en `policy.fields` nunca se ejecuta.
- **Arreglo sugerido**: adoptar la propuesta (1) del orquestador (con `policy` presente, regla de operación/action ausente → `false`; sin `policy` → `!strict`; `field.*` sin regla → siempre `true` incluso con `policy === undefined` y `strict: true`). Documentar explícitamente que `policy.before` solo intercepta los `field.*` listados en `policy.fields` y que un `before: () => true` también anula restricciones de `policy.fields`.

#### I2 · `actionEnvelopeSchema` acepta `data` arbitrario en acciones sin `form`, y `checkActions` no prohíbe `z.looseObject` ni `_form` en `action.form`
- **Dónde**: [`packages/core/src/protocol/actions.ts:35-77`](../../packages/core/src/protocol/actions.ts:35-77), [`packages/core/src/resource/actions.ts:478-512`](../../packages/core/src/resource/actions.ts:478-512), [`docs/protocol.md:627,633-650`](../protocol.md:627).
- **Escenario (Probes 7 y 8)**:
  - `protocol.md §13.2` exige: *"Sin `form`, [data] DEBE ser `{}` o no venir"*. Pero `actionEnvelopeSchema('header', intId()).parse({ data: { unexpected: 'payload' } })` pasa sin error (Probe 7), delegando la comprobación a código ad-hoc en WP2.2.
  - `checkActions` no comprueba `catchallType(form)` ni nombres de claves de `form.shape`: acepta `z.looseObject({ _form: z.string() })` (Probe 8), permitiendo mass assignment hacia el handler y colisión de `_form` con `data` raíz en `prefixErrors`.
  - `protocol.md §13.3` no menciona `findNulPath` sobre el cuerpo de actions (para rechazar `\u0000` en `data` como §2).
- **Arreglo sugerido**: añadir opción `{ hasForm?: boolean }` a `actionEnvelopeSchema` (cuando `hasForm: false`, validar `data` con `z.strictObject({}).optional().transform(() => ({}))`); en `checkActions`, rechazar `passthrough`/`catchall`, claves no-identificador y `_form`; documentar `findNulPath` en el paso 2 de §13.3.

#### I3 · Ambigüedad de policy en `options/:relation` (`protocol.md §12.2`): riesgo de enumeración de recursos con `viewAny: false`
- **Dónde**: [`docs/protocol.md:557`](../protocol.md:557).
- **Escenario**: la tabla de §12.2 dice `GET /:resource, options/:relation del resource → viewAny`, sin precisar si aplica al **padre**, al **destino** o a **ambos**. Si WP2.1 solo exige `orders.viewAny`, un usuario con `customers.viewAny = false` puede llamar a `GET /orders/options/customer?search=a` y enumerar `titleAttribute` o usar `searchFields` (`customer.email`) como oráculo.
- **Arreglo sugerido**: adoptar la propuesta (3) del orquestador y explicitar en §12.2 que `GET /:resource/options/:relation` exige acceso al padre (`viewAny` — o `viewAny || create || update` si se admiten roles sin lista) **y** `viewAny` del resource **destino**. Documentar el patrón `navigation: { hidden: true }` + `view/create/update/delete: () => false` para recursos solo-lookup.

#### I4 · `fillForm` (y `default` sin parámetros) en `ActionDefinition` pierden inferencia literal por falta de `NoInfer<F>`
- **Dónde**: [`packages/core/src/resource/actions.ts:154-159`](../../packages/core/src/resource/actions.ts:154-159).
- **Escenario (verificado con `tsc --noEmit`)**: en
  ```ts
  action({
    kind: 'row',
    form: z.object({ method: z.enum(['card', 'wire']), reference: z.string().nullish() }),
    fields: [{ type: 'select', name: 'method', default: 'card' }],
    fillForm: ({ record }) => ({ method: 'card', reference: record?.ref ?? null }),
  })
  ```
  TypeScript falla con `TS2322: Type 'string' is not assignable to type '"card" | "wire" | undefined'` porque `F` aparece sin `NoInfer` en `fillForm` dentro del mismo literal donde se infiere `F`.
- **Arreglo sugerido**: usar `NoInfer<F>` en `fields` y `fillForm` dentro de `ActionDefinition` (igual que `ResourceDefinition` envuelve `I` con `NoInfer` en `types.ts:558-561`), y añadir un test de tipos con un campo enum en `fillForm` en `fase2.test.ts`.

#### I5 · Huecos y contradicciones en contratos de servidor y `protocol.md` (§13, §16–§18)
- **Dónde**: [`packages/nest/src/contracts.ts:52-60`](../../packages/nest/src/contracts.ts:52-60), [`packages/core/src/protocol/actions.ts:105-110,136-148`](../../packages/core/src/protocol/actions.ts:105-110), [`packages/nest/src/module/resource.service.ts:61-77`](../../packages/nest/src/module/resource.service.ts:61-77), [`docs/protocol.md:658-660,757-763,781-786,804,812,817-829`](../protocol.md:658-660).
- **Escenarios**:
  1. **`PrismaDelegateLike` omite `updateMany`** (`contracts.ts:52-60`), necesario para bulk soft delete y bulk `restore` en WP2.6.
  2. **`ActionHandlerResult.record` contradice §13.4** (`protocol/actions.ts:109`, `protocol.md:658-660`): el tipo deja devolver `record`, pero el protocolo dice que el servidor relee el registro por el scope. Además falta definir qué responde una row action si borra o saca el registro del scope (recomendación: `200` con `record: undefined`, permitiendo `redirect` a `list`).
  3. **`actionRedirectSchema.id` acepta strings arbitrarios** (`protocol/actions.ts:140`, Probe 9): `id: '../evil?x=1#y'` e `id: ''` pasan el schema. Debe exigir string no vacío sin `/`, `?`, `#` ni caracteres de control (o número finito), además de que el cliente valide contra el `id.codec` del destino y codifique el segmento.
  4. **Contradicción de `operation` en `POST /bulk/delete` con soft deletes**: §18.3 dice `operation: 'delete'`, pero Fase 1 (`resource.service.ts:204,215`) pasa `operation: 'bulkDelete'` a `scope` y hooks. Mantener `'bulkDelete'` para `POST /bulk/delete` y `'delete'` para `DELETE /:id`.
  5. **Ambigüedades de soft deletes y global search**: (a) §18.2 dice que `getMany` pide `trashed=with`, pero en resources sin soft deletes `parseListQuery` devuelve 400 → precisar *"solo cuando `resource.softDeletes` existe"*; (b) §16/§18.5 no dicen si `GET /:id/relations/:relation` admite un padre en la papelera (debe admitirlo como `GET /:id`, o la View de un registro borrado fallaría en sus relation managers); (c) §18.4 no dice cómo mapear `P2002` en `restore` con índices únicos parciales (409 `conflict` o 422 `_form`); (d) §17 no excluye explícitamente resources con `controller: false` de `GET /_search`.
  6. **Guardas de funcionalidades aún no implementadas**: `defineResourceServer` rechaza `policy` y `actions`, pero `FilaModule` ignora en silencio `strictPolicies: true` hasta WP2.1 y ejecutaría **hard delete** real en un resource con `softDeletes: true` hasta WP2.6.
- **Arreglo sugerido**: añadir `updateMany` a `PrismaDelegateLike`; retirar `record` de `ActionHandlerResult` (o documentar que se ignora y especificar el caso out-of-scope); endurecer `actionRedirectSchema.id`; corregir las 5 precisiones en `protocol.md`; rechazar `strictPolicies: true` en `onModuleInit` y `softDeletes` en `buildRegistry` hasta WP2.1/WP2.6.

#### I6 · `meUserSchema` admite `data:image/svg+xml` y URLs `https://` malformadas; `globalSearchResponseSchema` impone un límite no documentado de 1 020 caracteres en `details`
- **Dónde**: [`packages/core/src/protocol/me.ts:37-43`](../../packages/core/src/protocol/me.ts:37-43), [`packages/core/src/protocol/global-search.ts:130`](../../packages/core/src/protocol/global-search.ts:130), [`docs/protocol.md:572,784-786`](../protocol.md:572).
- **Escenario (Probes 10 y 12)**:
  - `meUserSchema` acepta `avatarUrl: 'data:image/svg+xml,<svg onload=alert(1)>'` y `'https:// not a url'`. Un SVG en `data:` es vector XSS si el usuario o un enlace lo abre fuera de `<img>`.
  - `globalSearchResponseSchema` limita cada valor de `details` a `SHORT * 4 = 1020` caracteres (`global-search.ts:130`), pero `protocol.md §17` no documenta truncado en servidor: un campo `notes`/`description` de 1 021 caracteres hará que el cliente rechace una respuesta 200 válida como `invalid_response`.
- **Arreglo sugerido**: validar `https:` con `new URL(url)` (`protocol === 'https:'`) y restringir `data:image/` a formatos raster (`/^data:image\/(?:png|jpeg|webp|gif|avif);base64,/`); exportar `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` en `limits.ts` y exigir en §17 que el servidor trunque los valores de `details` (y `title`) a ese límite.

#### I7 · Falta en el contrato la opción para desactivar `$abilities` en listas (Propuesta #4) y su fallback en cliente, más `fields` en `ActionResponse.record`
- **Dónde**: [`packages/core/src/policy/abilities.ts:311-319`](../../packages/core/src/policy/abilities.ts:311-319), [`packages/nest/src/contracts.ts:202-221`](../../packages/nest/src/contracts.ts:202-221), [`docs/protocol.md:579-590`](../protocol.md:579-590).
- **Escenario**: si se desactivan `$abilities` en listas por rendimiento, `abilityChecker(resourceAbilities, undefined)` devuelve `false` para toda `RecordAbility`, ocultando View/Edit/Delete/Restore en toda la tabla. Además, §12.4 incluye `fields` en `$abilities` de `get`, `create` y `update`, pero omite el `record` devuelto por una row action (p. ej. si una acción en la página Edit cambia `status` y con él los campos escribibles).
- **Arreglo sugerido**: añadir `listRecordAbilities?: boolean` (defecto `true`) en `ResourceServerOptions` — solo para listas, manteniendo `$abilities` + `fields` en toda respuesta de 1 registro (`get`, `create`, `update`, row `action`) — y documentar en §12.4 que, cuando una fila de lista no trae `$abilities`, la UI aplica botones optimistas (filtrados por `isActionVisible` y `appliesTo`) y delega el 403 al servidor.

#### I8 · `relationManagers` no exige registro del destino en `FilaModule` ni define el caso `controller: false`
- **Dónde**: [`packages/core/src/resource/relation-managers.ts:157`](../../packages/core/src/resource/relation-managers.ts:157), [`docs/protocol.md:753-768`](../protocol.md:753-768), [`docs/WORKPLAN.md:598`](../WORKPLAN.md:598).
- **Escenario**: a diferencia de `belongsTo` (§11.2, `registry.ts:144-165`), §16 y el brief de WP2.5 no exigen que el destino de `hasMany` esté registrado en `FilaModule` con la misma instancia (`===`). Además `relation-managers.ts:157` tolera `inverseTarget !== parent` si comparten `name`. Si el destino tiene `controller: false`, los botones Create/Edit/View del manager apuntarían a endpoints inexistentes.
- **Arreglo sugerido**: exigir en §16 y en el brief de WP2.5 que `buildRegistry` compruebe el registro por identidad (`===`) de todo destino de `relationManagers`, y especificar que si el destino tiene `controller: false`, el manager es de solo lectura (sin enlaces de escritura/navegación).

---

### Nit (N)

- **N1 · `parseGlobalSearchQuery` sin tope de errores y acepta array de 1 elemento** ([`packages/core/src/protocol/global-search.ts:84-98`](../../packages/core/src/protocol/global-search.ts:84-98), Probe 11): admite `{ q: ['a'] }` (a diferencia de WP1.0 N3) y ante N parámetros desconocidos devuelve N claves sin tope ni truncado (`parseListQuery` acota a 20). Alinear con `parseListQuery`.
- **N2 · `checkAbility` con `check = 'before'` invoca `before` dos veces** ([`packages/core/src/policy/abilities.ts:171-174`](../../packages/core/src/policy/abilities.ts:171-174), Probe 5): comprobar `ABILITY_SET.has(check)` antes de indexar `loose[check]`.
- **N3 · Nodos de layout mal formados lanzan `TypeError` no capturado en lugar de `ResourceDefinitionError`, y `columnSpan` no se valida** ([`packages/core/src/resource/define-resource.ts:580-583`](../../packages/core/src/resource/define-resource.ts:580-583), [`infolist.ts:121-128`](../../packages/core/src/resource/infolist.ts:121-128), [`actions.ts:489-500`](../../packages/core/src/resource/actions.ts:489-500), [`schema.ts:314-327`](../../packages/core/src/resource/schema.ts:314-327), Probe 13): `walkSchema`/`flattenSchema` corren aunque `checkSchemaLayout` haya detectado nodos `null` o sin `schema`/`tabs`/`steps`; `checkColumns` falla con `TypeError` si `columns: null` y no valida `columnSpan` ni claves de breakpoint.
- **N4 · `deriveFase2` no ejecuta `checkColumn` sobre las entradas de `infolist`** ([`packages/core/src/resource/derive-f2.ts:63-65`](../../packages/core/src/resource/derive-f2.ts:63-65)): un `money` sobre un string o un `badge.colors` con clave fuera del enum pasa `deriveWhitelist` en `infolist`, a diferencia de `table.columns`.
- **N5 · `applyFormRules` con `body` no-objeto y opciones mal formadas** ([`packages/core/src/resource/form-rules.ts:162,182`](../../packages/core/src/resource/form-rules.ts:162)): `{ ...body }` sobre un array/string produce claves `'0'`, `'1'`… y `option.value` lanzaría si una closure devolviera `[null]`. Proteger ambos.
- **N6 · `defaultTableActions` no añade `'view'` cuando el resource define `infolist`** ([`packages/core/src/resource/actions.ts:539-543`](../../packages/core/src/resource/actions.ts:539-543)): es razonable para preservar los tests de Fase 1, pero conviene aclarar en el brief de WP2.3 si la tabla muestra `'view'` solo cuando se declara en `table.actions` o mediante enlace en la fila.
- **N7 · Empaquetado y `tsconfig` de `@fila-ts/core`** ([`packages/core/tsconfig.json:1-8`](../../packages/core/tsconfig.json:1-8), [`packages/core/package.json:26-30`](../../packages/core/package.json:26-30)): hereda `types: ["node"]` (WP1.0 N5; fijar `"types": []` evita usar APIs Node por accidente) y `files` incluye `src/test/fixtures.ts` y `src/test/fixtures-f2.ts` (añadir `"!src/test/**"`).
- **N8 · `ActionDefinition` permite en TS declarar `fields` vacíos o `fillForm` sin `form`** ([`packages/core/src/resource/actions.ts:152-159`](../../packages/core/src/resource/actions.ts:152-159)): en runtime `checkActions` rechaza `fields` sin `form`; una unión discriminada (con `form` + `fields` obligatorios vs sin `form`, `fields?: never`, `fillForm?: never`) lo atraparía ya en compilación.

---

## 4. Recomendaciones sobre las 4 preguntas abiertas

| # | Propuesta del orquestador | Recomendación | Justificación y tradeoffs |
|---|---|---|---|
| **1** | Con `policy` en el resource, regla ausente → **DENEGAR** (fail closed, como Laravel); sin `policy` → **permitir**. | **Aprobar** (con `policy.fields` opt-in y `strictPolicies` para resources sin policy). | **Evidencia directa en WP2.0**: en `abilities.test.ts:100-112`, omitir `restoreAny`/`forceDeleteAny`/`actions.assignToMe` en una policy que restringe `viewer` le concedió acceso total a esas operaciones. Fail-closed evita que añadir una action o `softDeletes` abra brechas silenciosas. Tradeoff: una policy que solo quiera restringir `delete` deberá declarar las demás o usar `before`; es un coste pequeño frente a evitar escaladas accidentales. `policy.fields` debe seguir siendo opt-in (campo sin regla = escribible, incluso en modo estricto, corrigiendo **I1**), y `strictPolicies: true` sigue sirviendo para exigir policy en todos los resources en producción. |
| **2** | Sin `belongsTo` en formularios de acción en Fase 2. | **Aprobar** (mantener fuera en Fase 2). | Soportarlo bien requiere endpoint de `options` para actions, `checkForeignKeys` contra el `scope` del destino dentro de `POST /:resource/actions/:action`, y resolución de etiquetas en `fillForm`. Tradeoff: acciones como "reasignar a otro usuario" deberán usar `select` o esperar a Fase 3. Dejar explícito en `protocol.md §13.1` que cualquier id referencial en `action.form` debe validarse contra su scope dentro del handler. |
| **3** | `options/:relation` exige también `viewAny` del resource destino. | **Aprobar** (y aclarar la exigencia sobre el padre). | Sin `viewAny` del destino, `options/:relation?search=` filtra `titleAttribute` y permite usar `searchFields` (`email`) como oráculo sobre resources prohibidos, rompiendo la simetría con `relationManagers` (§16) y `_search` (§17). Tradeoff: un rol que crea `orders` pero no ve `customers` en el menú necesita que `customers` tenga `viewAny: true` + `scope`, `view/create/update/delete: () => false` y `navigation: { hidden: true }`. Precisar en §12.2 que se exige `viewAny` (o `viewAny \|\| create \|\| update`) del padre **+** `viewAny` del destino. |
| **4** | `$abilities` por registro activado por defecto (acotado por `perPage ≤ 100`) con opción de desactivarlo por resource. | **Aprobar** acotado a **listas** (`listRecordAbilities?: boolean`, defecto `true`). | Ocultar botones de fila según el estado del registro es básico en UX tipo Filament y `perPage ≤ 100` acota el coste cuando las reglas son puras en memoria. Condiciones: (a) solo desactivable en listas — respuestas de 1 registro (`get`, `create`, `update`, row `action`) siempre llevan `$abilities` + `fields` (coste O(1)); (b) definir fallback optimista en la UI cuando una fila llega sin `$abilities` (no pasar `undefined` a `abilityChecker`, que ocultaría todo: **I7**); (c) sin `policy` (y `!strictPolicies`), omitir llamadas `checkAbility` por fila en los built-ins. |

---

## 5. Veredicto y checklist previo a abrir las lanes

**Veredicto: listo con condiciones.** La arquitectura de contratos es limpia, mantiene la frontera cliente/servidor, respeta compatibilidad con Fase 1 y añade cero dependencias a `@fila-ts/core`. Sin embargo, conviene cerrar estos puntos en un commit corto sobre `wp/2.0-contracts` **antes** de lanzar las 8 lanes, porque cambiarlos después obligaría a rehacer varias lanes a la vez:

### Imprescindibles antes de abrir Ola A
1. **B1**: evaluación a punto fijo en `applyFormRules` (descartar valores falsificados de campos no escribibles antes de evaluar dependientes), validación de `options` dinámicas en `PATCH` y manejo de defaults del schema en `POST`/actions, con tests de ataque en `form-rules.test.ts`.
2. **B2**: discriminar `ResourcePolicy.actions` por `kind` (`header` / `row` / `bulk` con `{ any?, record? }`) y arreglar el orden de `isActionVisible` en `evaluateRecordAbilities` (+ añadir soporte `header` en `evaluateResourceAbilities`).
3. **I1 (Pregunta 1)**: fail-closed en `checkAbility` cuando el resource tiene `policy` y falta la regla de una operación/action (manteniendo `fields` opt-in incluso en `strict: true` sin policy).
4. **I2, I4, I5 (contratos core/nest)**: `{ hasForm? }` en `actionEnvelopeSchema`; `catchall` + `_form` en `checkActions`; `NoInfer<F>` en `ActionDefinition`; `updateMany` en `PrismaDelegateLike`; `listRecordAbilities?: boolean` en `ResourceServerOptions` (**I7**); endurecer `actionRedirectSchema.id` y `meUserSchema.avatarUrl` (**I6**); rechazar `strictPolicies: true` y `softDeletes` en `FilaModule` hasta WP2.1/WP2.6.
5. **B3 + precisiones de protocolo (I3, I5, I6, I7, I8)**: actualizar `docs/protocol.md` (§12.2 `options/:relation`, §12.4 fallback sin `$abilities` y `fields` en row action, §13.3 `findNulPath`, §13.4 row action out-of-scope, §16 registro obligatorio del destino y padre trashed, §17 `controller: false` y límite de `details`, §18 `bulkDelete`, `getMany` y `P2002` en `restore`) y corregir las olas y rutas de `docs/WORKPLAN.md §7`:
   - **Ola A**: `2.1` (Policies: servidor + `_me` + nav + `abilityChecker`), `2.3` (Infolist + View + layouts, sobre `orders.ts` en `example-resources`), `2.8` (Query builder, sobre `products.ts` en `example-resources`). Deslindar `panel/default-views.ts` (solo 2.3) y dejar la migración de botones de tabla por abilities a 2.2 (o coordinar explícitamente `table/`).
   - **Ola B** (tras `2.1` **y** `2.3` en `main`): `2.2` (Actions, con layouts de 2.3 y `actions.service.ts` propio) y `2.4` (Reactividad: mueve validación de `create`/`update` del pipe al servicio para ejecutar `applyFormRules` y cierra el orden 403→422).
   - **Ola C** (tras `2.2` y `2.4` en `main`): `2.5` (Relation managers: añade `table/`, `form/` prefill, `infolist/` y `registry.ts`) y `2.6` (Global search + soft deletes: añade `layout/`, `data/` y migración `deletedAt` en `Customer`).
   - **Ola D** (tras `2.6`, secuencial por tocar `packages/core` y `prisma/`): `2.7` (File upload + migración `avatar` en `User`).

Los nits **N1–N8** pueden entrar en el mismo commit de seguimiento (son cambios de pocas líneas) o al tocar cada archivo.

---

## 6. Correcciones (2026-12-06, rama `wp/2.0-review-fixes`)

Todas las condiciones del checklist (§5), las 4 decisiones del orquestador y todos los hallazgos **B1–B3**, **I1–I8** y **N1–N8** fueron cerrados con tests de regresión:

| Hallazgo | Commit | Qué se corrigió |
|---|---|---|
| **B1, N5** | `fa951b7` | `applyFormRules` evalúa a punto fijo acotado (`MAX_FIXED_POINT_PASSES = 16`), descarta claves no escribibles y revierte `effectiveValues` (`record` en `edit`, default de schema o ausente en `create`/`action`) antes de reevaluar dependientes (fallando cerrado si no converge); valida `options` dinámicas contra `effectiveValues` en `PATCH` aunque la clave se omita; incorpora `.default()`/`.prefault()` de `input.schema` en `create`/`action`; protege contra `body` no-objeto y entradas de `options` mal formadas. Tests de ataque en `packages/core/src/resource/form-rules.test.ts`. |
| **B2, I1, I7 (core), N2** | `0133f5d` | `ResourcePolicy.actions` discriminada por `kind` (`header`: `(user)`, `row`: `(user, record)`, `bulk`: `(user) \| { any(user), record(user, record) }`); `checkAbility` falla cerrado cuando el resource define `policy` y falta una regla de operación/action (sin `policy` permite salvo `strict: true`; `policy.fields` sigue opt-in en todos los modos) y comprueba `ABILITY_SET` antes de indexar (evita invocar `before` dos veces); `evaluateRecordAbilities` y `evaluateResourceAbilities` evalúan built-ins antes de `isActionVisible(name, can)` (con `headerActions`/`bulkActions` para evaluar `visible` solo en `header`); `abilityChecker` añade `fallbackRecordAbilities?: boolean`. Tests en `packages/core/src/policy/abilities.test.ts`. |
| **I2, I4, I5 (core), I6, N1, N8** | `c7cbcab` | `actionEnvelopeSchema(kind, codec, { hasForm })` rechaza `data` no vacío cuando `hasForm: false`; `checkActions` rechaza `passthrough`/`catchall`, `_form` y claves no-identificador en `action.form`; `ActionDefinition`/`ActionHelpers` usa firma única con `NoInfer` (inferencia literal en `fillForm`/`fields` y control en compilación de `form`↔`fields`); `ActionHandlerResult` retira `record`; `actionRedirectSchema.id` rechaza `/`, `?`, `#`, `\`, control chars, `.`, `..` y números no finitos; `meUserSchema.avatarUrl` valida `https:` con `new URL` y restringe `data:image/` a formatos raster base64 (nunca SVG); exportado `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` (1 020) aplicado a `title` y `details`; `parseGlobalSearchQuery` rechaza arrays en objeto plano y acota a 20 errores. |
| **I8 (core), N3, N4, N7** | `ab391bf` | `resolveRelationManagerTargets` exige identidad (`===`) del padre; `walkSchema`/`flattenSchema` y `checkSchemaLayout` toleran nodos mal formados sin `TypeError` y validan `columns: null`, breakpoints y `columnSpan`; `deriveFase2` ejecuta `checkColumn` en entradas de `infolist`; `packages/core/tsconfig.json` fija `"types": []` (`lib: ["ES2023", "DOM", "DOM.Iterable"]`) y `package.json` excluye `!src/test/**`. |
| **I5 (nest), I7 (nest), I8 (nest)** | `d3b56c1` | `PrismaDelegateLike.updateMany`; `ResourceServerOptions.listRecordAbilities?: boolean` propagado en `defineResourceServer` y validado en `registry.ts`; `buildRegistry` exige registro por identidad (`===`) de todo destino de `relationManagers` y rechaza `softDeletes` hasta WP2.6; `FilaResourceService.onModuleInit` rechaza `strictPolicies: true` hasta WP2.1. Tests en `packages/nest/src/{contracts,fila.module}.test.ts`. |
| **B3, Decisiones 1–4, I3, I5–I8, N6** | `45e0acf` | `docs/protocol.md` (§12–§18), `docs/WORKPLAN.md` (§7) y `packages/core/README.md` actualizados: decisiones 1–4 documentadas (fail closed con `policy`, sin `belongsTo` en actions F2, `options/:relation` padre `viewAny \|\| create \|\| update` + destino `viewAny` + patrón solo-lookup, `listRecordAbilities` + fallback optimista + `$abilities.fields` en row action), precisión de `findNulPath`, row action out-of-scope, padre trashed en `relations`, `controller: false` en `_search` y `relationManagers`, truncado `MAX_GLOBAL_SEARCH_DETAIL_LENGTH`, `bulkDelete`, `getMany` con `trashed=with` solo con `softDeletes` y `P2002` en `restore`. Olas reorganizadas en 5 olas sin colisiones (**Ola A**: 2.1 ║ 2.3 ║ 2.8; **Ola B**: 2.2 ║ 2.4; **Ola C**: 2.5; **Ola D**: 2.6; **Ola E**: 2.7), frontera 401→404→403→422 (validación movida al servicio en 2.1), ejemplos alineados con `schema.prisma` y migraciones ordenadas (2.6 `Customer.deletedAt`, 2.7 `User.avatar`). |

### Verificación post-correcciones
- `pnpm i` + `pnpm turbo build typecheck lint test --force`: ✅ **27/27 tareas** (0 en caché, 17,2 s). Unit tests: `@fila-ts/core` **560**, `@fila-ts/nest` **315**, `@fila-ts/react` **377**, `@fila-ts/example-resources` **29**, `@fila-ts/contract-tests` **3**, `@fila-ts/example-api` **1** (total **1 285**).
- Bundle `packages/core/dist/index.js`: ✅ único import externo `zod`.
- `E2E_API_PORT=4770 E2E_WEB_PORT=3770 E2E_NEXT_DIST_DIR=.next-e2e-wp20fix pnpm e2e` sobre Postgres nativo DBngin `:5432` (BD temporal `fila_test_wp20fix`, borrada al terminar): ✅ `@fila-ts/nest` **68**, `@fila-ts/example-api` **161**, `@fila-ts/example-web` Playwright **36** (total **265** e2e).

---

## 7. Re-check (Claude)

- **Alcance**: `origin/review/wp2.0` (`c01837d`) ... `origin/wp/2.0-review-fixes` (`f6a1db7`), 7 commits, 32 archivos (+1 730 / -304). Revisión cruzada de otra familia de modelos, 2026-12-06. Solo se escribió esta sección; los probes temporales se borraron.
- **Veredicto**: **MERGE tras R-I1–R-I4** (un cambio de una línea con su test en `form-rules.ts` y precisiones en `docs/protocol.md` / `docs/WORKPLAN.md §7`; ninguno obliga a rehacer los contratos). Los nits R-N1–R-N4 pueden ir en el mismo commit o en las lanes.

### Verificación ejecutada

| Comprobación | Resultado |
|---|---|
| `pnpm i && pnpm turbo build typecheck lint test --force` | ✅ 27/27 tareas, 0 en caché (18,3 s). `core` 560, `nest` 315, `react` 377, `example-resources` 29, `contract-tests` 3, `example-api` 1 (1 285, igual que §6). |
| B1: `form-rules.ts` revertido a `c01837d`, `vitest run form-rules.test.ts` | ✅ Los 5 tests nuevos (4 B1 + N5) **fallan** sin el arreglo y pasan con él. |
| B2/I1/N2/I7: `abilities.ts` revertido a `c01837d`, `vitest run abilities.test.ts` | ✅ Los 6 tests nuevos **fallan** sin el arreglo y pasan con él. |
| Probes de runtime sobre `applyFormRules` (borrados) | Detectaron **R-I1** (cadena > 16) y **R-I2** (divergencia cliente/servidor). |
| e2e | No ejecutado (los cambios de servidor son guardas de arranque cubiertas por unit tests; §6 ya registra 265 e2e en verde). |

### Estado de los hallazgos originales

| Hallazgo | Estado | Nota |
|---|---|---|
| **B1** | ✅ Arreglado (con R-I1) | Los 3 vectores se cierran. Terminación: cada campo cambia `data`/`effectiveValues` como mucho una vez (el destino de reversión es fijo: `record[name]`, default o ausente, y nunca se reinyecta el valor del body), así que `leaves + 1` pasadas bastan siempre; el tope `16` es lo único que puede impedir la convergencia, y esa rama no falla cerrado (R-I1). Defaults: solo para claves ausentes/`undefined` en `create`/`action`, y se usan también como destino de reversión; coherente con el `input.parse` posterior. |
| **B2** | ✅ Arreglado | Firmas por `kind` comprobadas con `@ts-expect-error` (`abilities.test.ts:153,161`); `{ any, record }` exige las dos ramas; `ownActionRule` elige `any` sin registro y `record` con registro; una bulk como función simple sirve de puerta y de filtro. Built-ins antes de `isActionVisible` en ambos evaluadores. |
| **B3** | ⚠️ Casi | Olas y dependencias correctas (2.1 y 2.2 comparten `controller.factory.ts`/`registry.ts` en olas distintas; 2.2 ∥ 2.4 reparten `resource.service.ts` vs `controller.factory.ts`); ejemplos de `orders` existen en `schema.prisma` (`delivered`, `shipped`, `cancelled`, `notes`). Quedan dos solapes reales y un ejemplo sin soporte (R-I4, R-N2). |
| **I1** | ✅ | Fail closed con policy; `field.*` opt-in en todos los modos (incluido `policy === undefined` + `strict`). |
| **I2** | ✅ (R-N4) | `hasForm`, `catchall`/`_form`/claves no-identificador, `findNulPath` documentado. |
| **I3** | ⚠️ (R-I3, R-N1) | Padre + destino documentados, pero `update` sin registro no es evaluable. |
| **I4, N8** | ✅ | `NoInfer` + tests de tipos (`fase2.test.ts:416-424`). |
| **I5** | ✅ | `updateMany`, `record` retirado, `redirect.id` endurecido, `bulkDelete`, 5 precisiones, guardas `strictPolicies`/`softDeletes` con tests (`fila.module.test.ts:295,330`). |
| **I6, I7, I8** | ✅ | Avatar, `MAX_GLOBAL_SEARCH_DETAIL_LENGTH`, `listRecordAbilities` + `fallbackRecordAbilities`, identidad de destinos de `relationManagers`. |
| **N1–N7** | ✅ | — |

### Hallazgos nuevos

#### R-I1 · El tope `MAX_FIXED_POINT_PASSES = 16` hace que `applyFormRules` falle **abierto** en cadenas de dependencia de más de 15 campos
- **Dónde**: [`packages/core/src/resource/form-rules.ts:71`](../../packages/core/src/resource/form-rules.ts:71), [`:258`](../../packages/core/src/resource/form-rules.ts:258), [`:322-332`](../../packages/core/src/resource/form-rules.ts:322).
- **Probe**: 20 campos, `f0` `disabled`, `f{i}` visible si `get('f{i-1}') === 'x'`; `PATCH` con todos a `'x'` sobre un registro con todos a `null`. Resultado: `data = { f16, f17, f18, f19 }`, marcados `writable`. La rama `!converged` solo marca como inestables los campos que cambiaron entre las dos últimas pasadas; `f16+` vieron el valor falsificado del anterior en ambas y se quedan. Contradice §14.2 ("los campos inestables fallan cerrado") y el JSDoc.
- **Arreglo**: quitar el tope (`maxPasses = leaves.length + 1`, convergencia garantizada por la monotonía de arriba; coste O(n²) closures puras, acotado por el tamaño del form) o, si se mantiene, en la rama `!converged` marcar no escribibles **todos** los campos cuyo estado se evaluó contra valores que luego se revirtieron (lo simple: todos los del body). Añadir el test de cadena larga.

#### R-I2 · El cliente (briefs de 2.3 y 2.4) renderiza con `evaluateFormState` en una pasada, que diverge del punto fijo del servidor
- **Dónde**: [`packages/core/src/resource/form-rules.ts:153`](../../packages/core/src/resource/form-rules.ts:153), [`docs/WORKPLAN.md:607`](../WORKPLAN.md:607) (2.3) y [`:610`](../WORKPLAN.md:610) (2.4, "Cliente: `evaluateFormState` en vivo").
- **Probe**: `type` (select), `companyName` visible si `type === 'company'`, `vatId` visible si `companyName` no vacío. El usuario rellena ambos y cambia `type` a `'person'`: el estado del form conserva `companyName` (oculto). `evaluateFormState` muestra `vatId` **visible**; `applyFormRules` descarta `companyName` y luego `vatId` (`data = { type }`). El usuario ve y rellena un campo que el servidor tira sin error. Mismo efecto con un campo deshabilitado en create cuyo `default` de campo (UI, `types.ts:330-334`) difiere del `.default()` del schema: el cliente evalúa dependientes con uno y el servidor revierte y persiste el otro.
- **Arreglo** (sin cambiar contratos): que §14 y los briefs de 2.3/2.4 indiquen que el cliente obtiene el estado de los campos de `applyFormRules(nodes, values, { … }).fields` (el mismo punto fijo; los valores no escribibles no cuentan para sus dependientes), o que `evaluateFormState` ejecute el mismo punto fijo. Documentar que el `default` de un campo no escribible en create es solo visual (o avisar en dev).

#### R-I3 · `options/:relation` exige "padre `viewAny || create || update`", pero `update` es una ability de registro y el endpoint no tiene registro
- **Dónde**: [`docs/protocol.md:576`](../protocol.md:576), brief de 2.1 ([`docs/WORKPLAN.md:606`](../WORKPLAN.md:606)).
- **Escenario**: `GET /orders/options/customer` no lleva `id`. Evaluar `update` exige llamar `policy.update(user, undefined)`, cuyo tipo es `(user, record: InferRecord<R>)`: una regla natural `(u, o) => o.status !== 'delivered'` lanza `TypeError` → 500, o devuelve un valor sin sentido. Es la misma trampa que B2 cerró para `actions`.
- **Arreglo**: fijar la regla como padre `viewAny || create` (un rol que solo edita sin listar no llega al form de edición desde la lista), o admitir un `?id=` opcional que pase por scope y evalúe `update(user, record)`. Elegir una y escribirla en §12.2 y en el brief de 2.1.

#### R-I4 · B3 residual: dos solapes reales de archivos dentro de una ola
- **Ola A, 2.1 ↔ 2.3**: 2.1 debe "bloquear rutas create/edit en `FilaPage`", pero `FilaPage` es [`packages/react/src/routing/fila-page.tsx`](../../packages/react/src/routing/fila-page.tsx) y la vista se elige en `routing/fila-view.tsx:35-41`; `routing/**` es propiedad de **2.3** ([`docs/WORKPLAN.md:607`](../WORKPLAN.md:607)). 2.3 no necesita `routing/` (la ruta `show` ya existe y la fila título ya enlaza a `urls.show`, `table/resource-table.tsx:187`): pasar `routing/**` a 2.1, o fijar que 2.1 aplica la guarda solo en `panel/**`.
- **Ola B, 2.2 ↔ 2.4**: 2.2 debe montar `resolveActions` en la cabecera de **edit**, pero `ResourceEditView` vive en `packages/react/src/form/resource-form.tsx` (propiedad de **2.4**) y `default-views.ts` queda sin dueño en Ola B. Fijar que 2.2 lo monta mediante un wrapper registrado en `panel/default-views.ts` (asignárselo en Ola B) usando `topBarActions`, sin editar `form/**`; y que el refresco del registro tras una row action en edit pasa por la caché de Refine, no por `resource-form.tsx`.

#### Nits
- **R-N1 · El patrón solo-lookup expone la lista completa** ([`docs/protocol.md:587-591`](../protocol.md:587)): `viewAny: () => true` en el destino también abre `GET /customers` (todas las columnas de la whitelist, p. ej. `email`, `phone`), no solo `options`. La frase "sin exponer un oráculo" es engañosa: decir que el rol obtiene la lista vía API (acotada por `scope`) y que una ability `lookup` separada queda para Fase 3.
- **R-N2 · Brief de 2.1 sin soporte en el ejemplo**: `enum Role` solo tiene `admin | editor` (`apps/example-api/prisma/schema.prisma:23-26`) y `DemoUser` es `{ id }` sin auth (`apps/example-api/src/fila/fila.config.ts:13-17`). Precisar que `viewer` es un rol sintético del usuario demo (cabecera/cookie, sin migración) y asignar a 2.1 los archivos no-test de `apps/example-web` que necesite para cambiar de rol en Playwright. Asignar también los barrels `packages/react/src/index.ts` / `packages/nest/src/index.ts` (o aceptar conflictos triviales de exports al integrar).
- **R-N3 · `ResourceAbilityOptions.actions` "legacy"** ([`packages/core/src/policy/abilities.ts:325`](../../packages/core/src/policy/abilities.ts:325)): no tiene consumidores (WP2.0 no está publicado) y permite pasar una row action a `GET /_me`, que llamaría `rule(user, undefined)` (→ 500) y evaluaría `visible` de bulk sin registro. Quitarla y dejar solo `headerActions`/`bulkActions`.
- **R-N4 · `hasForm` por defecto `true`** ([`packages/core/src/protocol/actions.ts:51,63`](../../packages/core/src/protocol/actions.ts:51)): olvidar la opción en 2.2 acepta `data` arbitrario en actions sin form. Hacerla obligatoria (o por defecto `false`).

### Correcciones del re-check (orquestador)

| Hallazgo | Arreglo |
|---|---|
| **R-I1** | `form-rules.ts`: sin tope fijo; `maxPasses = leaves.length + 1` (cada pasada que cambia revierte al menos un campo, que ya no vuelve a cambiar). La rama sin convergencia (inalcanzable salvo reglas no deterministas) marca todos los campos no escribibles. Test de cadena de 20 campos (falla con el tope de 16). |
| **R-I2** | Nuevo `resolveFormState(nodes, input)` en core (= `applyFormRules(...).fields`) para el cliente; §14.2 y briefs de 2.3/2.4 lo usan en lugar de `evaluateFormState`. Test con el probe `type`/`companyName`/`vatId`. |
| **R-I3** | `options/:relation`: padre `viewAny \|\| create` (sin `update`) en §12.2, decisiones WP2.0 y brief de 2.1. |
| **R-I4** | Ola A: `routing/**` pasa a 2.1 (2.3 no lo necesita). Ola B: 2.2 posee `panel/default-views.ts` y monta la cabecera de edit con un wrapper (`topBarActions`) sin tocar `form/**` (2.4). |
| **R-N1** | §12.2 y decisiones: el patrón solo-lookup oculta el destino de la UI, no de la API; ability `lookup` en Fase 3. |
| **R-N2** | `viewer` es un rol sintético del usuario demo (sin migración); 2.1 posee los barrels y los archivos no-test de `apps/example-web` que necesite. |
| **R-N3** | Quitada `ResourceAbilityOptions.actions`; solo `headerActions` / `bulkActions`. |
| **R-N4** | `actionEnvelopeSchema`: `hasForm` por defecto `false` (fail closed). |

