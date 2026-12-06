# Revisión WP2.1 · Policies (`@fila-ts/nest` + `@fila-ts/react` + ejemplo)

- **Alcance**: `origin/main` (`5586674`) ... `origin/wp/2.1-policies` (`d8e4256`), 44 archivos (+2 169 / -125).
- **Revisor**: revisión cruzada independiente (otra cuenta), escéptica por ser la lane de seguridad de la Fase 2. Fecha: 2026-12-06.
- **Veredicto**: **MERGE tras I1** (una línea por operación + un test de regresión). Ningún bloqueante; el resto son nits y avisos para las lanes 2.2/2.3/2.4.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --force` | ✅ **27/27** tareas (0 en caché). Unit: core **562**, nest **322**, react **384**, example-resources **29**, contract-tests **4**, example-api **1**. |
| `pnpm e2e` (DBngin :5432, BD `fila_test_wp21rv`, puertos 4721/3721, `.next-e2e-wp21rv`) | ✅ API (supertest) **193/193** (11 archivos). Playwright: 1.ª pasada **38/40** (falla `admin-smoke › orders`, flaky previo, ver **N6**; `users` no corre por el fallo anterior), 2.ª pasada solo Playwright **40/40**. |
| Mutaciones en servidor (revertidas) | Validar antes de la policy en `create`; bulk sin `delete` por registro; `options` sin `viewAny` del destino; `dropDeniedFields` desactivado en `update` → **8 tests fallan** (`fila-policies`, `fila-policy-rules`, incluido el de `strictPolicies`). |
| Mutaciones en cliente (revertidas) | Guarda de edit siempre `allowed`; nav sin filtrar por `viewAny`; data provider reenvía `$abilities` → **3 tests fallan** (`route-access.test.tsx`, `data-provider.test.ts`). |
| Probe de concurrencia (e2e temporal, borrado) | Confirma **I1**: `DELETE` de un order `pending` que otra petición pasa a `shipped` tras la decisión de la policy → **200 y el order `shipped` borrado**. Con `RepeatableRead` en `remove` → **409** y el registro intacto. |

Limpieza: BD `fila_test_wp21rv` borrada, `.env` temporal, `.next-e2e-wp21rv` y `test-results` borrados, `apps/example-web/tsconfig.json` revertido.

---

## 2. Lo revisado y correcto

- **Orden 401 → 404 → 403 → 422** en todas las rutas: `list` (policy antes de `parseListQuery`), `get` (scope/404 → `view`), `options/:relation` (relación desconocida 404 → padre `viewAny || create` → destino `viewAny` → query), `create` (policy → `dropDeniedFields` → validación → scope), `update`/`delete` (id/scope 404 → regla sobre el registro → cuerpo), `bulk/delete` (`deleteAny` → cuerpo 422 → scope → `delete` por registro), `_me` (guard 401). La validación sale de `controller.factory.ts` (`@Body()` crudo) y pasa a `FilaResourceService.validateBody`, que reutiliza `FilaValidationPipe` (comprobación de NUL incluida). Un `viewer` con cuerpo inválido o un array recibe 403 (cubierto).
- **Fail closed**: todo pasa por `checkAbility` de core (regla ausente con policy → deny; solo `=== true`; una regla que lanza aborta con su status o 500; cubierto con `down`/`broken`). `strictPolicies` y `describeUser` validados en `onModuleInit`; `checkPolicy` en `buildRegistry` rechaza reglas, actions y campos desconocidos o mal formados (`deleteany`, bulk `{ any }` sin `record`).
- **Bulk delete parcial**: scope primero (en el `findMany`), luego `delete` por registro; `deleteMany` solo con los permitidos y `count` real; `RepeatableRead` cuando hay policy o hooks.
- **`options/:relation`**: padre `viewAny || create` + destino `viewAny`, con el scope `options` del destino; los 404 de relación desconocida van antes del 403, así que no hay oráculo nuevo.
- **`$abilities`**: listas con `listRecordAbilities` (sin `fields`), un registro siempre con `fields`, `resourceAbilities` una sola vez por petición. `DELETE` sin `$abilities` (documentado). Un `$abilities` del cliente no vuelve: el data provider lo quita (`withoutAbilities`) y los schemas zod de `input`/`update` descartan claves desconocidas.
- **`dropDeniedFields`**: solo claves propias de nivel superior (las de `policy.fields` se validan contra las claves de `input`/`update`), copia con spread (sin mutar el cuerpo ni riesgo de prototipo: `__proto__` de `JSON.parse` es propiedad propia y no puede ser regla). Update conserva el valor almacenado; `deriveUpdateSchema` ya rechaza defaults que reseteen claves omitidas.
- **`_me`**: solo `id`, `name`, `email`, `avatarUrl` de `describeUser`, validados con `meUserSchema` (500 si no cumplen, nunca se envían); `resources` con `defineProperty`.
- **Rol demo**: cabecera `x-fila-demo-role` / cookie `fila_demo_role` en `apps/example-api/src/fila/demo-user.ts`, marcado como demo en código y en `docs/usage.md` ("never do that in a real app"). Solo puede *bajar* de `admin` (por defecto) a `viewer`, así que no abre nada que el demo no abriera ya. CORS ya tenía `credentials: true` con origen fijo (`WEB_ORIGIN`); `credentials: 'include'` solo en el panel de ejemplo.
- **UI**: `useAbilities` optimista mientras carga o si `_me` falla (el servidor sigue siendo la autoridad; decisión documentada en WORKPLAN y §12.6); nav y home filtradas por `viewAny`; `FilaForbidden` en list/create/edit. La guarda de edit lee la caché de Refine; su dependencia del formato de clave está cubierta por un test con el `ResourceEditView` real (la mutación lo detecta).
- **Propiedad de archivos**: nada en `react/src/{infolist,schema,form,table}/**`, `panel/default-views.ts` ni `apps/example-resources/**`: sin choque con 2.3 ni 2.8. Fuera de la lista de 2.1 solo `nest/src/fila.module.ts`, comentarios de `contracts.ts`, READMEs y tests existentes, todo declarado en las desviaciones WP2.1.

---

## 3. Hallazgos

### Bloqueantes
Ninguno.

### Importantes

**I1. `update` y `delete` deciden la policy de registro sobre una lectura que no protege la escritura (TOCTOU).**
`packages/nest/src/module/resource.service.ts:222` (`update`) y `:253` (`remove`) abren `this.transaction(...)` sin nivel de aislamiento: Read Committed de Postgres, y el `findFirst` no bloquea la fila. Si otra petición cambia el registro entre la evaluación de la regla y el `update`/`delete` (que solo filtra por `id` + scope), la escritura se aplica a un estado que la policy habría denegado.
- *Escenario (reproducido)*: `orders.delete = order.status === 'pending'`. `DELETE /orders/1` lee `pending` y la regla dice sí; antes del `delete`, otra petición hace commit de `status: 'shipped'` → **200 y se borra un order `shipped`**. Lo mismo con `update` (p. ej. `update: order.status !== 'cancelled'` frente a una cancelación concurrente). El bulk delete ya evita esto con `RepeatableRead` (WP1.2 I6), y la desviación WP2.1 dice que la regla se evalúa "sobre el registro leído en la transacción de la escritura", algo que hoy solo es cierto en bulk.
- *Arreglo*: pasar `'RepeatableRead'` a `this.transaction` en `update` y `remove` cuando hay `policy` (o siempre: es lo que hace bulk con policy u hooks). Con ese cambio el probe da **409** (P2034) y el registro queda intacto. Añadir un e2e de regresión con una regla async que, mientras decide, hace commit del cambio concurrente (como el probe descrito en §1). WP2.4 hereda este punto (`applyFormRules` sobre `{ ...record, ...body }`).

### Nits / avisos

**N1. `checkPolicy` acepta una instancia de clase y la deniega entera en silencio.**
`packages/nest/src/policy/policy.ts:172`/`:197`: `isPlainObject` no mira el prototipo. Con `policy: new OrderPolicy()` (estilo Laravel, métodos en el prototipo), `Object.keys` está vacío: no hay error al arrancar y `checkAbility` (reglas propias) lo deniega todo. Es fail-closed, pero justo el "deniega en silencio" que `checkPolicy` quiere evitar. *Arreglo*: exigir prototipo `Object.prototype` o `null` ("policy must be a plain object; class instances are not supported").

**N2. Coste de `$abilities` en listas.**
`resource.service.ts:127`: `Promise.all` sobre todas las filas, así que con reglas async con I/O se lanzan hasta `perPage × (3 + row actions)` llamadas a la vez, fuera de la transacción, y pueden agotar el pool. §12.4 ya pide reglas baratas. *Arreglo* (opcional): evaluar en serie o con concurrencia limitada, y, como permite §12.4, saltarse `checkAbility` por fila sin policy y sin `strictPolicies`.

**N3. La FK de una escritura no exige `viewAny` del destino, y `options` sí.**
`resource.service.ts:493` (`checkForeignKeys`): un rol con `create` en `orders` y sin `viewAny` en `customers` no puede usar el select (403), pero por API puede asignar cualquier `customerId` dentro del scope `options` del destino y distinguir ids existentes (422 frente a 201). Encaja con §12.5 (filtrar datos es cosa del scope), pero conviene decirlo en la tabla de §12.2 o alinearlo (exigir `viewAny` del destino en la FK) en 2.4 o en Fase 3 junto con la ability `lookup` (R-N1).

**N4. Relevo a WP2.4: `applyFormRules` no sustituye 1:1 a `dropDeniedFields`.**
`canWriteField` de `packages/core/src/resource/form-rules.ts:51` es síncrono y solo se evalúa para las hojas del form. `policy.fields` se valida contra las claves de `input`/`update`, no del form. Al cambiar la llamada: (a) evaluar antes las abilities de campo (async: `recordAbilities(..., { fields: true })` o `resourceAbilities().fields`) y pasar `(name) => canWriteField(abilities, name)`; (b) seguir quitando del cuerpo las claves denegadas que no son campos del form (o restringir `checkPolicy` a campos del form). Conservar el test `policy.fields (opt-in)` de `fila-policy-rules.e2e-spec.ts`.

**N5. La ruta `show` no se bloquea con `$abilities.view: false`.**
`packages/react/src/routing/route-access.tsx:30` solo protege `edit` (`ACTIONS.show` existe en `:99`, pero sin guarda). El servidor ya responde 403 al `GET /:id`, así que la página muestra un estado de error en vez de "Not allowed". No lo pedía el brief, pero como 2.3 no toca `routing/` (R-I4), queda en 2.1: lo natural es una línea `case 'show'` que reutilice `useCachedRecordAbility(..., 'view')`, ahora o en un follow-up.

**N6. `admin-smoke › orders` falla a veces (previo a WP2.1).**
`apps/example-web/e2e/admin-smoke.spec.ts:128`: el seed de Playwright trunca `Order` y no inserta ninguno, así que cuando la lista vacía llega antes del click hay dos enlaces "New order" (cabecera y CTA del estado vacío) y el modo estricto de Playwright falla. Pasó en la 2.ª pasada. *Arreglo*: acotar al header (`page.getByRole('main').getByRole('link', { name }).first()` o el contenedor de la cabecera), o sembrar algún order.

**N7. Fragilidad aceptada de la guarda de edit.**
`route-access.tsx` (`useCachedRecordAbility`) depende de la forma `['data', provider, resource, 'one', id, …]` de las claves de Refine 5. Está cubierta por el test con la vista real, así que una subida de Refine que la cambie rompe CI en vez de fallar en silencio. Si 2.2 añade una forma más directa (p. ej. el registro de la vista en un contexto), conviene migrar a ella.

---

## 4. Decisión

**MERGE tras I1**: `RepeatableRead` en `update`/`remove` (al menos con policy) + e2e de regresión. N1–N7 no bloquean: N1, N2 y N6 son baratos de hacer ya; N3, N4 y N5 pasan como relevo a 2.4, 2.2/2.3 o Fase 3 y conviene anotarlos en WORKPLAN §7 al integrar.

## Correcciones (orquestador)

| Hallazgo | Arreglo |
|---|---|
| **I1** | `update` y `remove` corren en `RepeatableRead` (`RECORD_ISOLATION` en `resource.service.ts`), como `bulkDelete`: un cambio concurrente entre la decisión de la policy y la escritura es P2034 → 409 y el registro queda intacto. Regresión en `fila-policy-rules.e2e-spec.ts` (usuario `racer`: la regla decide y otra conexión cambia el registro antes de escribir); ambos tests fallan sin el arreglo. |
| **N6** | `admin-smoke.spec.ts`: el enlace "New …" se elige con `.first()` (la lista vacía añade un segundo enlace). e2e completo tras I1 y N6: API 195/195, Playwright 40/40. |
| N1–N5, N7 | Sin cambios en esta lane. N3, N4 y N5 pasan como relevo: N4 a 2.4 (`applyFormRules` en lugar de `dropDeniedFields`), N5 a 2.3/2.2 (guarda de `show` con `view: false`), N3 a Fase 3 (`viewAny` del destino al escribir una FK). |
