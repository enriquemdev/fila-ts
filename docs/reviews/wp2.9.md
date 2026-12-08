# Revisión WP2.9 · Campos virtuales, campo `password` y scope de options por relación

- **Alcance**: rama `wp/2.9-fields` (head `1c3d6ec`, 6 commits sobre `47f3bd6`): `70b53f2` (core/nest:
  `virtual`, `PasswordField`, `relations.<name>.scope`), `a7083fb` (ejemplo: password con scrypt, action
  "Set password", scope de `orders.customer`), `75767a4` (e2e API), `1911fee` (react: `PasswordInput`,
  confirmación en forms de resource y de action), `49d4f56` (Playwright) y `1c3d6ec` (protocol §19,
  `usage.md`). Leído `git diff 47f3bd6...wp/2.9-fields` completo (38 archivos, +3 660/−85).
- **Revisor**: revisión independiente de seguridad (otra lane, sin contexto de la implementación).
  Fecha: 2026-12-07. Firma: *Reviewer: independent review lane*.
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún Blocker. El servidor resistió: ningún ataque consiguió
  leer un valor virtual (ni el hash) por ninguna ruta de lectura, error o log, ni saltarse la confirmación
  de servidor ni el scope de options en escritura. **Condición**: **S1** (cliente): la página de create
  se renderiza en el servidor con un `<form>` sin `method`; antes de hidratar (red o dispositivo lentos,
  chunks que no cargan tras un deploy) Enter o "Create" hace un GET nativo y el password en claro acaba
  en la URL (historial, logs de acceso, Referer). Reproducido en Chrome. Además, cuatro Minor baratos
  que conviene cerrar antes de que Prime D2D copie el patrón: **M1** (`verifyPassword` del ejemplo
  acepta cualquier password contra un hash mal formado), **M2** (el password en claro queda en la caché
  de mutaciones de React Query), **M3** (`confirm.name` puede nombrar una columna real y esa columna
  deja de escribirse) y **M4** (parámetros scrypt por debajo de OWASP en el código que `usage.md` manda
  copiar). El resto son Nits de documentación y endurecimiento.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --concurrency=2` (y `test --force`) | ✅ **27/27** tareas. Unit: core **590 + 1 expected fail** (591), nest **360**, react **592 + 2 expected fail** (594), example-resources **31**, contract-tests **4**, example-api **2 + 1 expected fail** (3). |
| `pnpm e2e` (DBngin :5432, `fila_test_rv29`, puertos 4829/3829, `.next-e2e-rv29`) | ✅ nest integración **68/68**; API (supertest) **306/306** (20 archivos, incluye el nuevo de esta revisión); Playwright **61/61** (60 + el `test.fail` de S1; `exit 0`). |
| API manual (`fila_dev_rv29`, seed estándar, puerto 4839) | **67** ataques HTTP de una petición + 16 peticiones de timing + 180 en 3 ráfagas concurrentes de 60. Detalle en §4. |
| Mutation-check | 5 mutaciones del código de producción (revertidas, nada commiteado): las 5 las detecta algún test; una (no quitar la confirmación en forms de **resource**) solo la detecta el test nuevo de esta revisión. §5. |
| Tests nuevos | 5 archivos `*.review-wp2.9.*`, 17 tests: 5 `it.fails`/`test.fail` (S1, M1, M2, M3, N3) y 12 que fijan lo verificado. Cada `fails` se ejecutó también como test normal y falla **en la aserción del hallazgo**. |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **S1** | Serious (seguridad, cliente) | `packages/react/src/form/resource-form.tsx:910`, `:939` (`<form noValidate … onSubmit>` sin `method`); `form-field-renderer.tsx` (`name={…}` en los inputs de password) | Antes de hidratar, un submit nativo de la página de create (SSR, visible y editable) es un GET con todos los inputs en la query: `…/users/create?name=…&password=<en claro>&passwordConfirmation=…`. |
| **M1** | Minor (seguridad, ejemplo) | `apps/example-api/src/fila/passwords.ts:22-31` | `verifyPassword` falla **abierto**: con un hash guardado mal formado (`scrypt$aa$zz`) **cualquier** password es válido. |
| **M2** | Minor (seguridad, cliente) | `packages/react/src/form/resource-form.tsx:226` (Refine `useForm`), `packages/react/src/data/query-client.ts:20` | El password en claro queda en `queryClient.getMutationCache()` (`state.variables`) 5 min tras guardar (y visible en React Query Devtools). |
| **M3** | Minor (arranque / pérdida de datos) | `packages/core/src/resource/virtual.ts:199-207`, `:218-231` | `confirm: { name }` puede nombrar una columna real del `input` que no es campo del form: el servidor la quita de **todas** las escrituras y exige que sea igual al password. §19.2 dice que la clave se declara en `virtual`; no se comprueba. |
| **M4** | Minor (seguridad, ejemplo) | `apps/example-api/src/fila/passwords.ts:17-19`; `docs/usage.md` ("as the demo does") | scrypt con los parámetros por defecto de Node (N=2¹⁴, r=8, p=1, 16 MiB): por debajo del mínimo de OWASP (N=2¹⁷, r=8, p=1). Es el código que `usage.md` recomienda copiar. |
| N1 | Nit (doc) | `docs/protocol.md` §19.3, `docs/usage.md` (Relation options scope) | `targetScope: 'replace'` descarta **todo** el scope del destino, tenancy incluida; y con `replace` un `scope` que devuelve `undefined` ofrece el modelo entero. Correcto según el texto, pero ni §19.3 ni el ejemplo dicen que un host multi-tenant debe volver a añadir su condición de tenant. |
| N2 | Nit (doc) | `docs/protocol.md:1091` | "`?ids=` … Nunca más que lo que el usuario ya podía obtener por `search`" es falso con `replace`: `?ids=` etiqueta destino ∪ P (y la papelera de P), mientras `search` solo devuelve P activo. Lo que etiqueta sigue siendo visible por otra vía (scope del destino), así que no es fuga; corregir la frase. |
| N3 | Nit (cliente) | `packages/react/src/form/form-values.ts:167` (`field.default`), `:186` (`meta.hasDefault`) | Un `password` con `default` (o con `.default()` en zod) **sí** se rellena en create, contra "Nunca se rellena" (§19.2). Código del host, pero el contrato lo promete: rechazarlo al arrancar o ignorarlo. |
| N4 | Nit (logs) | `packages/nest/src/module/exception.filter.ts:218` | El filtro registra `exception.message` de los errores de Prisma no mapeados. Un `PrismaClientValidationError` imprime los argumentos de la llamada: si el `create`/`update` del resource falla por validación, el log lleva `passwordHash` (lo demostró la mutación 1: sin el strip, el **valor virtual** acaba en el log). Registrar código/nombre y no el mensaje, o redactar. |
| N5 | Nit (rendimiento) | `apps/example-api/src/fila/users.server.ts:18-26` | El hash (≈23 ms) corre dentro de la transacción y antes del `INSERT`: un email duplicado paga el scrypt (≈25 ms frente a 2 ms) y la conexión queda tomada durante el hash. 60 escrituras concurrentes: sin 500 ni agotamiento de pool (máx. 2,1 s), así que hoy no es un problema; un hook "fuera de transacción" (`prepareWrite`) lo evitaría. |
| N6 | Nit (diseño) | `packages/nest/src/contracts.ts:245`, `resource.service.ts:207` | En `options` el scope de relación no recibe `record`: si depende del registro (p. ej. "clientes de la misma región que el pedido"), el picker del edit ofrece ids que el `PATCH` rechaza con 422. Y en `update` recibe el registro **guardado**, no los valores nuevos del mismo `PATCH`. Documentar o pasar `values`. |
| N7 | Nit (tests) | `apps/example-api/test/fila-virtual-fields.e2e-spec.ts` | La confirmación de servidor en un form de **resource** (no de action) no tiene test e2e: la mutación 5 (no quitar `secretAgain`, que llega a `context.virtual`) pasa todos los tests de la rama. Cubierto ahora por `fila-fields.review-wp2.9.e2e-spec.ts`. |

### S1 · Antes de hidratar, el password viaja en la URL (Serious)

- **Código**: `ResourceForm` renderiza `<form noValidate aria-label=… onSubmit={handleFormSubmit}>`
  (`resource-form.tsx:910` y `:939`) sin `method` ni `action`; los inputs llevan `name`
  (`name`, `email`, `avatar`, `password`, `passwordConfirmation`). La ruta `/admin/users/create` se
  renderiza en el servidor con el form ya visible y editable (en create no hay nada que cargar). Hasta
  que React hidrata, el `onSubmit` no existe: Enter en un input, o el botón "Create" (`type="submit"`),
  hacen el submit nativo del navegador, que por defecto es `GET` a la URL actual.
- **Reproducción**: `apps/example-web/e2e/passwords.review-wp2.9.spec.ts` →
  `S1: before hydration, a native submit never puts the password in the URL` (`test.fail`). Bloquea los
  chunks JS de la app (los scripts inline siguen corriendo: es exactamente el estado "antes de hidratar"),
  escribe el password y pulsa Enter; la URL queda
  `http://localhost:3829/admin/users/create?name=&email=&avatar=&password=Rv29-prehydration-secret&passwordConfirmation=`.
  (Con JavaScript desactivado del todo el form no es visible: el problema es la ventana entre el primer
  pintado y la hidratación, o una hidratación que nunca llega.)
- **Impacto**: el password en claro en la barra de direcciones, en el historial (y su sincronización), en
  los logs de acceso del servidor Next/proxy/CDN, y en el `Referer` de los recursos de la página
  siguiente. La ventana es real: dispositivos lentos (el panel apunta a iPads, WP2.11), redes móviles, y
  sobre todo chunks que fallan tras un deploy (ChunkLoadError): la página queda servida pero sin
  hidratar, y el usuario rellena y envía. Afecta a cualquier form de resource con `password` en create
  (y a todos sus campos, no solo al password). El diálogo de la action no está afectado (solo se monta en
  cliente) ni el edit (carga el registro en cliente: esqueleto hasta hidratar).
- **Arreglo** (cualquiera, mejor los dos primeros): `method="post"` en los `<form>` de `ResourceForm` (un
  POST nativo no pone nada en la URL; Next responde sin usar el cuerpo); no poner `name` en los inputs de
  password ni en su confirmación (`autocomplete` basta a los gestores de contraseñas), o renderizarlos
  `disabled`/`readOnly` hasta hidratar (`useHydrated`, ya existe en `theme/use-hydrated.ts`); deshabilitar
  el botón de submit hasta hidratar. Quitar el `fail` del test.

### M1 · `verifyPassword` acepta cualquier password contra un hash mal formado (Minor)

- **Código** (`passwords.ts:22-31`): `Buffer.from(keyHex, 'hex')` de un hex inválido o de longitud impar
  da un buffer vacío; `scrypt(password, salt, 0)` devuelve un buffer vacío y
  `timingSafeEqual(<vacío>, <vacío>)` es `true`.
- **Reproducción**: `apps/example-api/src/fila/passwords.review-wp2.9.spec.ts` →
  `M1: verifyPassword fails closed on a malformed stored hash`. `verifyPassword('anything', s)` es `true`
  para `scrypt$aa$zz`, `scrypt$00$0`, `scrypt$zz$zz`, `scrypt$aa$a`.
- **Impacto**: hoy la API no tiene login, así que nada llama a `verifyPassword`. Pero el archivo es el
  patrón de referencia del ejemplo ("hash it in a hook, as the demo does") y la función se llama
  *verify*: un hash truncado por una migración, una edición manual o un bug de escritura se convierte en
  "cualquier password entra". El atacante no puede escribir `passwordHash` por la API (verificado: no está
  en `input`, se descarta), así que la explotación necesita un hash corrupto.
- **Arreglo**: validar el formato antes de derivar: `/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/` (o al menos
  `salt.length === 16 && expected.length === KEY_LENGTH`) y devolver `false` si no casa. Guardar también
  los parámetros (`scrypt$N$r$p$salt$key`) para poder subirlos (M4) sin romper hashes viejos.

### M2 · El password en claro queda en la caché de mutaciones (Minor)

- **Código**: `ResourceForm` guarda con `useForm` de Refine (`resource-form.tsx:226`) → `useCreate`/
  `useUpdate` → `useMutation` de React Query. La caché de mutaciones guarda `state.variables`
  (`{ values: { name, password } }`) durante el `gcTime` de mutaciones (5 min por defecto);
  `filaQueryClientConfig` (`query-client.ts:20`) solo fija `retry: false`. La action ("Set password") no
  tiene el problema: va por `dataProvider.custom` sin caché.
- **Reproducción**: `packages/react/src/form/password.review-wp2.9.test.tsx` →
  `M2: the plaintext password does not stay in the QueryClient mutation cache after a create`
  (falla con `expected '{"values":{"name":"Dee","password":"R…' not to contain 'Rv29-plaintext-7c1e'`).
- **Impacto**: memoria de la pestaña del propio admin; cualquier código con acceso al `QueryClient`
  (devtools montadas por el host, extensiones, un `persistQueryClient` futuro que persista mutaciones) lee
  el password después de que el form lo vació. §19.2 promete que no se conserva.
- **Arreglo**: en `ResourceForm`, `mutationOptions: { gcTime: 0 }` cuando el form tiene campos `password`
  (o siempre: el form no reutiliza el estado de la mutación), o quitar las claves de password de
  `variables` en `onSettled`. Añadir el test (sin `fails`).

### M3 · `confirm.name` puede nombrar una columna real (Minor)

- **Código**: `checkPasswordFields` (`virtual.ts:199-207`) solo rechaza que la clave de confirmación sea el
  propio campo u **otro campo del form**. Si es una clave del `input` que no está en el form (p. ej.
  `phone`, escrita por una integración), se acepta; con metadata `deriveWhitelist` tampoco protesta porque
  es columna. Después `checkPasswordConfirmations` (`:218-231`) la pone **siempre** en `drop` y exige
  `phone === password` cuando llega un password.
- **Reproducción**: `packages/core/src/resource/virtual.review-wp2.9.test.ts` →
  `M3: confirm.name naming a non-virtual input column is a startup error` (falla: no lanza) y
  `M3 impact: that column is dropped from every write, password or not` (pasa: `drop = ['phone']`).
- **Impacto**: error de configuración silencioso con pérdida de datos (esa columna nunca se escribe por la
  API) y un 422 incomprensible al fijar un password. §19.2 dice "con esa clave **en el schema** (el
  `input` del resource, **declarada en `virtual`**…)".
- **Arreglo**: en un resource, si la clave de confirmación está en `input`/`update`, DEBE estar en
  `virtual` (comprobación estructural en `defineResource`); si no está, es solo de cliente. En una action no
  aplica (todo el form es virtual).

### M4 · scrypt por debajo de los mínimos de OWASP (Minor)

- **Código**: `hashPassword` llama a `scrypt(password, salt, 64)` sin opciones: N=16 384, r=8, p=1 (16 MiB).
  OWASP Password Storage Cheat Sheet: scrypt con N=2¹⁷ (128 MiB), r=8, p=1 como mínimo (o Argon2id).
- **Impacto**: el ejemplo es el patrón que `usage.md` enseña ("accept a virtual `password` and hash it in a
  hook, as the demo does"). D2D probablemente tenga ya su función de hash (tiene login), pero un host
  nuevo copiará esta. El salt es aleatorio por usuario (16 bytes) y la comparación es `timingSafeEqual`
  (verificado, test fijado).
- **Arreglo**: `scrypt(pw, salt, 64, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })`, guardar los
  parámetros en el hash (M1), o decir en `usage.md` "usa la función de hash de tu módulo de auth" y
  dejar la del ejemplo como ilustrativa.

### N1–N7

Ver la tabla. Reproducciones: N1 `fila-fields.review-wp2.9.e2e-spec.ts` →
`N1: replace offers and accepts records of other tenants (Bob, and all with undefined)` (pasa: documenta el
comportamiento); N3 `password.review-wp2.9.test.tsx` → `N3: a password field is never prefilled, not even by
its own default` (`it.fails`); N4 por la mutación 1 (§5); N5 con timings en §4; N7 por la mutación 5.

---

## 3. Verificado como correcto

- **Ninguna ruta de lectura devuelve un virtual ni `passwordHash`**: list, `GET /:id`, getMany
  (`filters id in`), `search`, `_search` global, `_me`, `$abilities` (solo booleanos, `fields: { secret:
  false }`), options (`search`/`ids`), relation managers, respuesta de create/update y de la action. El
  `select` sale del `schema`; un virtual o `passwordHash` como `sort`/`filters`/`search`/`select`/`include`/
  `fields` → 400; `options/<virtual>` → 404.
- **Errores sin eco**: 422 de longitud, tipo (`number`, objeto, array, `null`), NUL (`\u0000`), cuerpo de
  2 MB (413), JSON mal formado (400 con mensaje fijo), unique (`email: Has already been taken`), 403 de
  policy (antes de validar), 404 de id inexistente, 500 de un hook que lanza (mensaje genérico, rollback).
  Los mensajes por defecto de zod 4.6.7 no copian el valor de un escalar (31 validadores probados: solo
  `z.record`/`z.map`/`strictObject` copian **claves**, nunca valores de un password). La garantía es de
  convención: un mensaje propio que interpole `issue.input` sí lo copia (mutación 3), como dice §19.1.
- **Separación**: los virtuales llegan congelados en `context.virtual` a `beforeCreate`/`beforeUpdate`/
  `afterSave`, ausentes si no se enviaron (`Object.hasOwn`), nunca en `data`; lo que un hook devuelve se
  escribe sin claves virtuales (sin el strip, Prisma recibe la clave → 500 y el valor en el log: mutación 1).
  `passwordHash` en el cuerpo se descarta (no está en `input`); `__proto__`, `constructor`, `$abilities`
  en el cuerpo se descartan.
- **Update**: ausente = sin cambios (hash intacto); `""` y `null` → 422; `policy.fields` que niega el
  virtual lo quita antes de validar y de los hooks; una regla `visible: false` sobre un virtual lo quita
  también (test fijado) y con el campo visible se valida y llega al hook.
- **Confirmación de servidor** (action y, ahora con test, resource): falta, `null`, número, array, otra
  string, `__proto__` → 422 `Passwords do not match` bajo la clave de confirmación, sin eco; la
  confirmación sola (sin password) se descarta sin error y nunca llega a hooks/handler/BD; con forma
  Unicode distinta (NFC vs NFD) es mismatch (conservador; el hash normaliza NFKC en los dos lados).
- **Hash**: salt aleatorio de 16 bytes por usuario, `timingSafeEqual`, NFKC en hash y verificación; el
  hash nunca sale por la API.
- **Scope de options**: `search` no ofrece el cliente bloqueado; `ids` lo sigue etiquetando; create,
  `PATCH` con la FK sin cambiar reenviada, `PATCH` de otro pedido, id inexistente → el **mismo** 422
  (`The selected customer does not exist`), sin oráculo por mensaje ni por timing (misma consulta
  `count`); id como string → 422 del codec; `customer: { connect }` → 422 (la FK es obligatoria, el objeto
  se descarta); parámetros extra en options → 400; filtros de la lista por esa FK solo estrechan filas
  visibles (decisión documentada). `replace` sustituye el scope del destino pero la papelera sigue
  excluida y un scope del destino que lanza sigue abortando. Un scope que devuelve algo que Prisma
  ensancharía (`undefined` en una hoja, Promise…) falla cerrado (`assertWhere`).
- **Arranque**: virtual que choca con `id`, clave del `schema`, relación, columna o relación del modelo,
  campo `file` o `belongsTo` → error; una clave no-columna no declarada sigue siendo error; `relations.<x>`
  que no es `belongsTo`, opciones desconocidas, `targetScope` inválido → error.
- **Cliente** (una vez hidratado; antes, S1): input enmascarado, `autocomplete="new-password"`, toggle `type="button"` con nombre
  accesible y `aria-pressed`/`aria-controls`, nunca relleno en edit aunque la API lo devuelva, vacío tras
  guardar, vacío = no se envía, confirmación de cliente nunca enviada, mismatch bloquea el envío con el
  error en la confirmación, `fillForm` no rellena passwords, el diálogo de la action cerrado con Cancel y
  reabierto empieza vacío (test fijado), la action no pasa por la caché de mutaciones.

## 4. Ataques HTTP (API manual en :4839, `fila_dev_rv29`)

| Grupo | Nº | Resultado |
|---|---|---|
| Lecturas (list/get/ids/search/_search/_me; sort/filters/select/include/fields por `password` y `passwordHash`) | 12 | Sin valor; 400 donde aplica. |
| 422 (corto, largo, número, objeto, array, `null`, `passwordHash` en el cuerpo, confirmación extra) | 8 | Sin eco; `passwordHash` ignorado. |
| unique, enum, 403 viewer (create/patch) | 4 | Sin eco, nada escrito. |
| `PATCH` (nuevo, `""`, `null`, 404, unique) | 5 | Hash cambia solo con password válido. |
| Action `setPassword` (envelope, ok, sin confirmación, mismatch, solo confirmación, `null`, número, array, extra key, `{}`, viewer, 404, corto, `__proto__`, NFC/NFD) | 17 | Todo 422/403/404 correcto, sin eco. |
| Scope de options (`search`, `ids`, create/patch fuera de scope, inexistente, FK reenviada, string, `connect`, filtro, parámetro extra, relation manager) | 14 | Mismo 422, sin bypass. |
| Cuerpos raros (NUL, `__proto__`, `constructor`, `$abilities`, 2 MB, NFKC 128×U+FDFA, JSON roto) | 7 | 422/413/400 sin eco; descartados. |
| Timing (`PATCH` con/sin password ×5; unique con/sin password ×3) | 16 | N5: 24 ms vs 2 ms; el duplicado paga el hash. |
| Concurrencia (3 ráfagas de 60 `PATCH` con password) | 180 | Sin 500; 409 `conflict` solo cuando 4 peticiones tocan la misma fila (esperado). |

## 5. Mutation-check (cambios temporales, revertidos con `git checkout`, nada commiteado)

| # | Mutación | Detectada por |
|---|---|---|
| 1 | `before()` no quita las claves virtuales de lo que devuelve el hook | `fila-virtual-fields.e2e-spec.ts` "a hook that returns a virtual key…" (500 en vez de 201) y el `afterEach` del logger en 7 tests más (el mensaje de Prisma lleva el valor → N4). 8 fallos. |
| 2 | `splitVirtual` deja las claves virtuales también en `columns` (lo que haría un "sanitizador" ausente: llegan a Prisma) | 3 tests de `fila-virtual-fields.e2e-spec.ts`. |
| 3 | No hay sanitizador de 422 en el servidor (la garantía son los mensajes de zod). Mutación equivalente: el mensaje `max` del password interpola `issue.input` | "a 422 never echoes the password (too short, too long, wrong type)". |
| 4 | `checkForeignKeys` usa solo el scope del destino (ignora el scope de relación) | 7 tests de `fila-relation-scope.e2e-spec.ts` y 3 de `fila-fields.review-wp2.9.e2e-spec.ts`. |
| 5a | `checkPasswordConfirmations` no compara | 2 tests de la rama (action e2e + core unit) y 2 de esta revisión. |
| 5b | `validateWrite` no quita la clave de confirmación (llega a `context.virtual`) | **Ningún test de la rama** (52 e2e + 360 nest pasan); solo `fila-fields.review-wp2.9.e2e-spec.ts` (2 fallos) → N7. |

## 6. Tests de esta revisión

| Archivo | Tests |
|---|---|
| `apps/example-api/src/fila/passwords.review-wp2.9.spec.ts` | M1 (`it.fails`); salt/timing-safe/NFKC fijados. |
| `packages/core/src/resource/virtual.review-wp2.9.test.ts` | M3 (`it.fails`); impacto de M3; confirmación declarada virtual aceptada; comparación estricta. |
| `packages/react/src/form/password.review-wp2.9.test.tsx` | M2 (`it.fails`), N3 (`it.fails`); diálogo cerrado y reabierto vacío. |
| `apps/example-api/test/fila-fields.review-wp2.9.e2e-spec.ts` | Confirmación de servidor en resource (create/PATCH), virtual oculto por `visible`, `replace` (pickable, mismo 422, `ids`), N1, query/cuerpo que intentan ensanchar el scope. |
| `apps/example-web/e2e/passwords.review-wp2.9.spec.ts` | S1 (`test.fail`): antes de hidratar (chunks bloqueados), un submit nativo pone el password en la URL. |

## 7. Notas para la lane de fixes

0. S1 primero: `method="post"` en los forms de `ResourceForm`, sin `name` (o `disabled` hasta hidratar)
   en los inputs de password y confirmación, submit deshabilitado hasta hidratar; quitar el `test.fail`.
1. M1 + M4 juntos: formato `scrypt$N$r$p$salt$key`, validación estricta del formato en `verifyPassword`
   (falla cerrado) y parámetros OWASP; o mover el ejemplo a "usa el hash de tu auth".
2. M2: `gcTime: 0` en las mutaciones de `ResourceForm` (al menos con campos `password`); quitar el
   `fails` del test.
3. M3: comprobación estructural en `defineResource` (clave de confirmación en `input`/`update` ⇒ en
   `virtual`); N3: rechazar `default` en `password` (o ignorarlo en `createDefaultValues`).
4. Docs: N1 (avisar de tenancy con `replace` y de `undefined`), N2 (frase de `?ids=`), N6 (`record` en
   options/`update`).
5. N4: el filtro de excepciones no debería registrar el mensaje completo de un `PrismaClientValidationError`.
6. Encaje con D2D: el filtro "Rep" de Sales funciona con `targetScope: 'replace'` (opciones = quien vendió,
   `?ids=` etiqueta Admins/Super Admins con ventas). El scope no distingue el dropdown de un filtro del
   picker de un form (los dos son `operation: 'options'`); en Sales (solo lectura) no importa. El endpoint
   de options sigue exigiendo `viewAny` de `users`.

---

## Fixes (wp/2.9)

Rama `wp/2.9-fields`, sobre `e4280d0` (fast-forward de `review/wp2.9-fields`). Cada `it.fails`/`test.fail`
de esta revisión pasó a `it`/`test` y pasa.

| Hallazgo | Arreglo | Commit | Tests |
|---|---|---|---|
| **S1** | `ResourceForm` y el diálogo de action con `method="post"`; botón de enviar deshabilitado hasta hidratar (`useHydrated`); los inputs de password y de confirmación sin `name` hasta hidratar. | `31de21c` (+ `7bc7da3` formato) | `passwords.review-wp2.9.spec.ts` S1 (Playwright, chunks bloqueados) ahora `test`; `password-field.test.tsx` "before hydration": HTML de servidor con `method="post"`, submit `disabled`, passwords sin `name`; el input recibe `name` al hidratar. |
| **M1 + M4** | `passwords.ts`: formato versionado `scrypt$N$r$p$salt$key`, parámetros OWASP (N=2¹⁷, r=8, p=1, `maxmem` = 2·128·N·r), parseo estricto (regex exacta, salt 16 B, clave 64 B, N potencia de 2 en [2¹⁴, 2²⁰], r ≤ 16, p ≤ 4) que devuelve `false` ante cualquier cosa mal formada (incluido el formato anterior sin parámetros), `timingSafeEqual` con longitudes iguales. `usage.md` lo describe y recomienda el hash del módulo de auth. | `5e84bf5` | `passwords.review-wp2.9.spec.ts` M1 ahora `it` (el test fijado actualiza la regex al formato nuevo); nuevo `passwords.spec.ts` (parámetros, verificación con parámetros guardados distintos, 14 hashes mal formados o fuera de rango → `false`); e2e `fila-virtual-fields` con la regex nueva. |
| **M2** | `ResourceForm`: `createMutationOptions`/`updateMutationOptions` con `gcTime: 0` y un `onSettled` que borra passwords y confirmaciones de `variables.values` (se ejecuta antes de que la mutación pase a `success`, así que nunca quedan en la caché). | `0d7fa79` | `password.review-wp2.9.test.tsx` M2 ahora `it`; `password-values.test.ts` "scrubPasswordValues". |
| **M3** | Regla: en un resource, una clave de confirmación que es clave de `input`/`update` (confirmación de servidor) DEBE estar en `virtual`; si no, `ResourceDefinitionError`. Fuera del schema = solo cliente. Las actions no cambian. Documentado en §19.2. | `4e55141`, doc `79c45df` | `virtual.review-wp2.9.test.ts` M3 ahora `it`; el test "M3 impact" se reescribió sin `defineResource` (que ahora lanza) para seguir fijando por qué hace falta la regla; `virtual.test.ts` nuevo caso. |
| N1, N2, N6 | §19.3 y `usage.md`: aviso de que `'replace'` descarta el scope del destino (tenancy incluida) y de que `undefined` ofrece todo; frase de `?ids=` corregida; el scope no recibe `record` en `options` y recibe el **guardado** en `update`. | `79c45df` | — |
| N3 | `createDefaultValues` ignora `default` del campo y `.default()` de zod en campos `password`. | `a4fef0a` | `password.review-wp2.9.test.tsx` N3 ahora `it`; `password-values.test.ts`. |
| N4 | `FilaExceptionFilter`: de un error de Prisma solo registra nombre, código y las líneas `at …` de la pila; nunca el mensaje (que cita los argumentos). Otros errores igual que antes. | `8799016` | `exception.filter.test.ts` "logEntryOf". |
| N5 | Solo documentado (`usage.md`): el hash del ejemplo corre dentro de la transacción; coste y alternativa. | `79c45df` | — |
| N7 | Cubierto por los tests fijados de `fila-fields.review-wp2.9.e2e-spec.ts` (confirmación de servidor en un form de resource, create y PATCH). | — | ya en la rama |

**Verificación** (carga alta en la máquina; turbo con `--concurrency=2`): `pnpm turbo build typecheck lint
test --force --concurrency=2` **27/27** (core 592, nest 362, react 598, example-api 6, example-resources 31,
contract-tests 4); `pnpm e2e` (DBngin, `fila_test_wp29`, puertos 4821/3821, `.next-e2e-wp29`) **7/7**: nest
integración 68, API 306, Playwright 61.

**Abierto**: nada de los hallazgos. Para después: el scope de relación no distingue el picker del form
del desplegable de un filtro (§19.3, nota 6 de la revisión); un hook "fuera de transacción" para el hash
(N5) si alguna vez hace falta.
