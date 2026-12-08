# Revisión WP2.7 · File upload (`FilaStorage`, multipart, claves, `FileFieldControl`, ejemplo)

- **Alcance**: el código de WP2.7 tal como está en `main` (`a2a8b66`). Merge original `7e16370` (commits
  `be7a74a` core, `23acaf4` nest, `1ae0d7e` react, `a483284` guard, `efde911` ejemplo). Archivos:
  `packages/nest/src/storage/{upload.service.ts,multipart.ts,storage.types.ts}`,
  `packages/nest/src/module/{fila.guard.ts,controller.factory.ts,resource.service.ts}` (reserva/commit de
  claves), `packages/core/src/resource/file-upload.ts` (+ validación del campo `file`),
  `packages/react/src/form/file-field.tsx`, `packages/react/src/data/data-provider.ts` (`FormData`),
  `apps/example-api/src/fila/{local-storage.ts,uploads.controller.ts}`, `User.avatar` y sus tests.
- **Revisor**: revisión independiente de seguridad (otra lane, sin contexto de la implementación).
  Fecha: 2026-12-07.
- **Veredicto**: **LISTO CON CONDICIONES**. Ningún bloqueante: el núcleo de autorización es correcto
  (401 → 404 → 403 antes de leer un byte del cuerpo, límite de tamaño mientras se lee, firmas binarias,
  claves de 256 bits ligadas a usuario/resource/campo/registro, reclamo único, rollback y limpieza al
  reemplazar) y resistió los ataques. Cinco hallazgos serios deben cerrarse antes de que Prime D2D suba
  archivos que no sean avatares públicos o lo despliegue con más de un usuario que pueda subir:
  **S1** (archivos huérfanos sin recolección ni cuota), **S2** (un usuario expulsa las subidas
  pendientes de todos en 5 s), **S3** (`image/*` y los tipos sin firma confían en el MIME que declara el
  cliente: SVG con script aceptado), **S4** (los archivos son capacidades públicas y eternas; nada lo
  documenta) y **S5** (el protocolo y `usage.md` no describen las subidas en absoluto).

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --concurrency=2` | ✅ **27/27** tareas. Unit: core **613**, nest **369** (incluye el test nuevo), react **616 + 1 expected fail** (617), example-resources **31**, contract-tests **4**, example-api **6**. |
| `pnpm e2e` (DBngin :5432, `fila_test_rv27`, puertos 4831/3831, `.next-e2e-rv27`) | ✅ nest integración **68/68**; API (supertest) **335 + 8 expected fail** (343, 24 archivos); Playwright **85/85** (incluye los proyectos WebKit iPad/phone de WP2.11). |
| API manual (`fila_dev_rv27`, seed estándar, puerto 4841, `FILA_UPLOADS_DIR` en un directorio temporal) | 57 ataques HTTP de una petición (31 con sockets crudos: framing, partes, cabeceras), 1 carrera (2 `POST` en paralelo con la misma clave) y 1 escenario de volumen (10 001 subidas). Resultados en §5. |
| Mutation check | 20 mutantes sobre la verificación previa al parseo, el límite de tamaño, las firmas, el `accept`, la ligadura de claves, `resolveUrl` y el guard: **13 muertos, 7 vivos** con la suite original; con los tests de esta revisión mueren los 7 (uno es equivalente y solo muere junto con la poda, §6). |
| Tests nuevos | 3 archivos, 17 tests: **9 `it.fails`** (hallazgos) + **8 que fijan lo verificado** (los que matan a los mutantes vivos). Cada `it.fails` se ejecutó también como `it` normal para comprobar que falla **en la aserción del hallazgo** y no por otra causa. |

---

## 2. Hallazgos

| Id | Sev. | Dónde | Resumen |
|---|---|---|---|
| **S1** | Serious | `packages/nest/src/storage/upload.service.ts:363-376` (`pruneExpired`), `:171-185`; `module/resource.service.ts:435` (bulk delete); `actions/actions.service.ts:270`, `:342` (force delete) | Nada borra del storage una subida que no se adjuntó: al caducar el ticket, al expulsarlo por el tope, al reiniciar el proceso o al borrar el registro en bloque/forzado, el archivo queda para siempre. Sin cuota por usuario: cualquiera con `create` llena el disco. |
| **S2** | Serious | `upload.service.ts:47`, `:369-375` | El almacén de tickets pendientes es global con tope de 10 000 y expulsión FIFO sin mirar el dueño: un usuario hace 10 000 subidas en 4,7 s y todas las subidas en curso de los demás dan 422 al guardar. |
| **S3** | Serious | `multipart.ts:125-158` (`default: return true`, AVIF `:152-153`), `:244-256`; `core/src/resource/file-upload.ts:36-48`; `storage.types.ts:19` | El tipo que se guarda es el que declara el cliente; las firmas solo se comprueban para 6 tipos. Con `accept: ['image/*']` (el ejemplo de la doc del tipo) entra `image/svg+xml` con `<script>`, e `image/avif` acepta cualquier ISO-BMFF (un MP4). Un adapter S3 que sirva con ese `type` inline da XSS almacenado. |
| **S4** | Serious (diseño/doc) | `apps/example-api/src/fila/uploads.controller.ts:1-43`; `local-storage.ts:43-46`; `upload.service.ts:195-245` | `GET /api/uploads/:key` no autentica y la clave no caduca; las claves salen en cada registro (`list`/`get`) para todo rol con `view`/`viewAny`. Quien vio una clave una vez la descarga siempre, sin sesión. El control de acceso de `GET /:resource/uploads/:field?key=` es decorativo. No está documentado como decisión ni hay guía para archivos privados. |
| **S5** | Serious (doc/protocolo) | `docs/protocol.md` (§2, §9.1, sin sección de subidas); `docs/usage.md` (sin sección) | El contrato vinculante no menciona `POST /:resource/uploads/:field`, `GET …/uploads/:field?key=`, el orden de errores, el ciclo de claves ni `FilaStorage`; §9.1 dice que 415 es "cuerpo que no es JSON". El código cita "§12.2" para el orden, que no habla de subidas. Un host no tiene guía para S3. |
| **M1** | Minor (diseño) | `upload.service.ts:77-78` | Los tickets viven en la memoria del proceso: con dos instancias detrás de un balanceador, subir en una y guardar en otra da 422; un reinicio pierde los tickets (y deja huérfanos, S1). No hay almacén enchufable ni está documentado. |
| **M2** | Minor | `module/fila.guard.ts:44-54`; `controller.factory.ts:138-145` | La subida es la única escritura que acepta una petición "simple" (multipart sin preflight): sin comprobación de `Origin` ni cabecera propia. Con cookies `SameSite=None` (o un subdominio hermano) otra web sube archivos como la víctima: no puede leer la clave, pero sí ejecutar S1/S2 con la cuenta de la víctima. |
| **M3** | Minor | `apps/example-api/src/fila/uploads.controller.ts:31-36` | Un archivo no-imagen cuyo nombre tiene caracteres fuera de Latin-1 (`合同.pdf`, `—`, emoji) responde **500**: `setHeader('Content-Disposition', …filename="…")` lanza `ERR_INVALID_CHAR`. Hay que usar `filename*=UTF-8''…` con un `filename` ASCII de respaldo. |
| **M4** | Minor (rendimiento) | `multipart.ts:194-197`, `:236`; `storage.types.ts:16` | "Streaming" solo en el límite: `Response.formData()` guarda todo el cuerpo en memoria y luego se copia dos veces (`File` → `arrayBuffer` → `Buffer`); `FilaStoragePutInput.body` es un `Buffer`, sin stream. Con `maxSize` de 10–20 MB (fotos de iPad en D2D) y subidas concurrentes son ~3× el tamaño por petición. Documentarlo o pasar un stream. |
| **M5** | Minor (cliente) | `packages/react/src/form/file-field.tsx:203-260`; `form-field-renderer.tsx:487` | El formulario se puede enviar mientras una subida está en curso: se guarda el registro sin el archivo (`avatar: null`) y la clave llega después (huérfana). El botón de guardar no sabe nada de la subida. |
| **M6** | Minor (cliente/UX) | `file-field.tsx:183-260`, `:316-377` | Con `multiple`, si falla el archivo 2 de 3 se descarta también la clave del 1 (ya subido: huérfano y hay que repetir); sin progreso, cancelación ni `AbortController` (desmontar a mitad deja un `setState` colgado); las claves guardadas se muestran como "Uploaded file" (el servidor no devuelve nombre/tipo de una clave adjunta); sin reducir fotos: una foto de cámara de iPad (3–6 MB) supera el `maxSize` de 2 MB del ejemplo y solo se ve el error. |
| N1 | Nit | `upload.service.ts:235-239` | `GET …/uploads/:field?key=` de una clave guardada en un registro sin `view` da 403, una clave desconocida 404: confirma que la clave existe. Hace falta conocer la clave (256 bits), así que es solo coherencia; responder 404. |
| N2 | Nit | `uploads.controller.ts:39-40` | `Cache-Control: private, max-age=3600` sigue sirviendo desde la caché del navegador un archivo reemplazado o borrado durante una hora; `Cross-Origin-Resource-Policy: cross-origin` permite incrustarlo desde cualquier origen. Coherente con S4, pero conviene `no-cache` (o claves inmutables + `immutable`) y `same-site` salvo que se quiera CDN. |
| N3 | Nit | `multipart.ts:107-119` | `sanitizeFilename` quita C0 y DEL pero no C1 (`U+0080–U+009F`) ni los controles bidi (`U+202E` RTL override, `U+2066–2069`): `factura‮fdp.exe` se muestra como `factura.exe.pdf`-like en la UI y en `Content-Disposition`. El nombre nunca se usa como ruta, así que es solo suplantación visual. |
| N4 | Nit | `upload.service.ts:278-279` | En un campo `multiple`, una clave ya guardada repetida (`[k, k]`) se acepta y se guarda dos veces (las nuevas repetidas sí dan 422). |
| N5 | Nit | multipart / Node | Sin plazo propio por subida: un cliente autenticado que envía 1 byte/s mantiene un buffer de hasta `maxSize + 64 KiB` durante el `requestTimeout` de Node (300 s). Acotado; documentar o añadir un plazo de inactividad. |
| N6 | Nit (futuro) | `upload.service.ts:228-240` | `resolveUrl` comprueba `view` del registro, no la visibilidad del campo: cuando llegue la visibilidad de campos en lectura (wave 2, G), una clave de un campo oculto para el rol seguirá resolviéndose (y S4 la sirve igual). |

---

### S1 · Archivos huérfanos sin recolección ni cuota (Serious)

- **Código**: `pruneExpired` (`upload.service.ts:363-376`) borra el **ticket** del `Map` al caducar o al
  superar `MAX_PENDING_UPLOADS`, pero nunca llama a `storage.delete`. `upload()` escribe en el storage
  (`:163-169`) antes de que exista ningún registro. Solo se borra del storage al reemplazar/vaciar en un
  `PATCH` y en el `DELETE` individual sin soft deletes (`resource.service.ts:347-350`). No borran:
  `bulkDelete` con borrado físico (`resource.service.ts:435`), `forceDelete` individual y en bloque
  (`actions.service.ts:270`, `:342`), un reinicio del proceso (el `Map` desaparece) ni M5/M6 (claves que el
  cliente sube y abandona).
- **Impacto**: el storage crece sin límite. Reproducido sobre la API: después de los ataques quedaban
  **20 036 archivos** en el directorio de subidas (≈ 10 000 subidas no adjuntadas × `.bin` + `.meta.json`),
  ninguno referenciado. Sin cuota ni límite de ritmo, cualquier usuario con `create` (o `update` con
  `?id=`) sobre un resource con campo `file` llena el disco o la factura de S3 a `maxSize` por petición;
  con M2 también una web ajena usando la sesión de un admin.
- **Reproducción**: `apps/example-api/test/fila-uploads.review-wp2.7.e2e-spec.ts` →
  `S1: an expired, never attached upload is deleted from storage` (TTL 300 ms) y
  `S1: a hard delete through bulk delete removes the record files from storage`.
- **Arreglo**: (1) al caducar o expulsar un ticket no reservado, `storage.delete(key)` en mejor esfuerzo
  (fuera del bucle síncrono); (2) `deleteKeysForRecord` también en `bulkDelete` físico y en `forceDelete`
  (individual y en bloque) después del commit; (3) para reinicios y varias instancias, documentar que el
  storage debe tener una regla de caducidad para objetos no confirmados (p. ej. prefijo `pending/` +
  lifecycle de S3, y "mover" o re-etiquetar al confirmar) o añadir `FilaStorage.list?/sweep?`;
  (4) cuota por dueño (nº de pendientes y bytes) configurable (`maxPendingPerUser`).

### S2 · Expulsión de subidas ajenas (Serious)

- **Código**: `MAX_PENDING_UPLOADS = 10_000` (`:47`) es global. Al llegar al tope, `pruneExpired`
  (`:369-375`) expulsa en orden de inserción el primer ticket no reservado, sea de quien sea.
- **Impacto**: denegación de servicio entre usuarios. Sobre la API del ejemplo, una subida "víctima" y
  luego 10 000 subidas de 67 bytes con 16 conexiones tardaron **4,7 s**; el `POST /users` de la víctima con
  su clave respondió **422 "Invalid or unauthorized file key"**. En D2D cualquier rol que pueda subir
  (reps en iPad) puede romper los formularios de todos, y cada intento deja huérfanos (S1).
- **Reproducción**: `… → S2: one user filling the pending store does not evict another user's upload`
  (rellena el `Map` con 9 999 tickets de `mallory` en lugar de 9 999 peticiones reales, por velocidad; luego
  dos subidas HTTP de `mallory` expulsan la de `victim`).
- **Arreglo**: tope **por dueño** (p. ej. 50–100 pendientes y N bytes); al superarlo, 429/422 a **ese**
  usuario (o expulsar solo sus propios tickets más viejos, borrando el objeto, S1). Mantener un tope global
  como último recurso, pero respondiendo 503 a quien sube en vez de expulsar trabajo ajeno.

### S3 · El MIME declarado por el cliente decide el tipo (Serious)

- **Código**: el tipo es `normalizeMimeType(uploaded.file.type)` (`multipart.ts:244`), es decir el
  `Content-Type` de la parte, que escribe el cliente. `matchesMagicBytes` solo conoce PNG, JPEG, GIF, WebP,
  AVIF y PDF y devuelve `true` para cualquier otro (`:156-157`). `matchesMimeType` acepta `type/*`
  (`core/file-upload.ts:45`), y `FileField.accept` documenta `['image/*']` como ejemplo
  (`core/src/resource/types.ts:405`). `FilaStoragePutInput.type` se describe como "Validated concrete MIME
  type" (`storage.types.ts:19`), y es lo que un adapter usará como `ContentType`.
- **Impacto**: con `accept: ['image/*']` se sube `image/svg+xml` con `<script>` (201) y se guarda con ese
  tipo. El `UploadsController` del ejemplo lo sirve como `attachment` con `CSP: sandbox` (seguro), pero el
  adapter natural de un host (`PutObject({ ContentType: type })` en un bucket o CDN público, o un
  `res.type(type)` sin `sandbox`) lo sirve inline: **XSS almacenado** en ese origen. Lo mismo con
  cualquier `image/x-…` inventado, o con `text/*`/`application/*` si un host los acepta. `image/avif` solo
  mira `ftyp` en el offset 4: pasa un MP4/MOV/HEIC (verificado con un MP4).
- **Reproducción**: `… → S3: a wildcard image/* field refuses an SVG carrying a script` y
  `… → S3: image/avif is only accepted with an AVIF brand (an MP4 is refused)`.
- **Arreglo**: derivar el tipo de los bytes, no del cliente: para un patrón comodín aceptar solo tipos con
  firma conocida (`image/*` = PNG/JPEG/GIF/WebP/AVIF detectados); `image/svg+xml` (y cualquier tipo
  activo: `text/html`, `application/xhtml+xml`, `text/xml`…) solo si aparece **literal** en `accept`, y
  documentado como peligroso; comprobar la marca AVIF (`avif`/`avis` en `major_brand` o
  `compatible_brands`); renombrar el campo a "tipo detectado" y decir en `FilaStorage` que el adapter DEBE
  servir con `nosniff` y `Content-Disposition: attachment` todo lo que no sea imagen rasterizada.

### S4 · Archivos públicos y eternos sin decirlo (Serious, diseño/doc)

- **Código**: `UploadsController` (`uploads.controller.ts:23-42`) está fuera de `/api/admin`, así que ni
  `FilaAuthMiddleware` ni `FilaGuard` lo cubren; el comentario de cabecera dice que la clave es "un token de
  capacidad (como una URL prefirmada)", pero una URL prefirmada caduca y esta no. `LocalFilaStorage.url`
  (`local-storage.ts:43-46`) es determinista (`/api/uploads/<key>`), y la clave misma va en cada registro
  que devuelven `GET /:resource` y `GET /:resource/:id` a todo rol con `viewAny`/`view`. Por eso el control
  de `GET /:resource/uploads/:field?key=` (`upload.service.ts:200-245`: ticket propio o `scope` + `view`)
  no protege nada: quien tiene la clave ya tiene la URL. Una subida pendiente (sin adjuntar) también se
  sirve sin sesión.
- **Impacto**: revocar el acceso a un usuario (baja, cambio de rol, scope) no le quita los archivos que ya
  vio; una clave en un log, un ticket de soporte o un historial basta para descargar sin sesión, sin
  caducidad (y CORP `cross-origin` deja incrustarla desde cualquier sitio). Para avatares es aceptable; para
  lo que D2D probablemente suba después (fotos de propiedades, documentos de clientes, contratos) es una
  fuga, y un consumidor copiará el ejemplo.
- **Reproducción**: `… → S4: a stored file is not served to a request without a user` (`GET /api/uploads/:key`
  sin `x-user` → 200).
- **Arreglo**: decidirlo y escribirlo. Mínimo: (1) en `usage.md`/protocolo, "las claves son portadoras
  públicas; para archivos privados `url()` DEBE devolver una URL firmada de vida corta y el endpoint que
  sirve DEBE autenticar"; (2) que el ejemplo muestre el patrón privado: `url(key)` devuelve
  `/api/uploads/<key>?exp=…&sig=HMAC(key,exp,userId)` y `UploadsController` verifica firma y caducidad (o
  pasa por `getUser`), con `Cache-Control: private, no-store`; (3) opcional: no exponer la clave cruda en el
  registro, sino que el cliente pida siempre la URL a `GET …/uploads/:field?key=` (que entonces sí sería el
  punto de control).

### S5 · El protocolo no describe las subidas (Serious, doc)

- `docs/protocol.md` no contiene "upload", "multipart" ni "storage": §2 no lista los dos endpoints; §9.1
  dice que `unsupported_media_type` es "cuerpo que no es JSON" y que 413 es "cuerpo demasiado grande", sin
  el `errors[campo]` que devuelve el 413 de subida; no hay orden de errores (401 → 404 campo/registro →
  403 `create`/`update` + `field.<campo>` → 415 → 413 → 422), ni respuesta `{ key, name, size, type }`, ni
  el ciclo de la clave (ticket por usuario/resource/campo/registro, TTL, reclamo único, 422 en el
  `POST`/`PATCH`, borrado tras reemplazar). `upload.service.ts:119` cita "docs/protocol.md §12.2" para el
  orden, que no habla de subidas. `docs/usage.md` no tiene sección: un host que quiera S3 no sabe qué deben
  hacer `put`/`url`/`delete`, que `url` puede ser prefirmada, que necesita lifecycle para huérfanos (S1), que
  los tickets son de un proceso (M1), ni qué cabeceras servir (S3/S4).
- **Arreglo**: §20 "Subidas" en el protocolo (endpoints, orden, códigos, ciclo de claves, límites,
  `FILA_MULTIPART`) + sección "File uploads" en `usage.md` con un adapter S3 de ejemplo (prefijo de
  pendientes, `url` prefirmada corta, cabeceras al servir), y añadir los dos endpoints a §2.

### M1–M6 (resumen de reproducciones)

- **M2**: `… → M2: a cross-site multipart upload (simple request, no preflight) is refused` (201 con
  `Origin: https://evil.example`). Arreglo: en la ruta multipart exigir una cabecera propia
  (`X-Fila-Upload: 1`, que el data provider ya puede poner; fuerza preflight) o comparar `Origin`/`Sec-Fetch-Site`
  con una lista; documentarlo en §20.
- **M3**: `… → M3: a download whose name is not Latin-1 is served` (500, `ERR_INVALID_CHAR`).
- **M5**: `packages/react/src/form/file-field.review-wp2.7.test.tsx` → `M5: the form is not submitted while a
  file is still uploading` (el `POST /profiles` sale con `avatar: null` mientras la subida tarda 800 ms).
  Arreglo: el control registra "subida en curso" en el contexto del form (`setError` transitorio o un
  contador que `ResourceForm` usa para deshabilitar el envío y mostrar "Uploading…").
- **M1, M4, M6**: por lectura; ver la tabla.

---

## 3. Mutation check

Cada mutante se aplicó sobre el árbol de trabajo, se corrieron los unit de `packages/nest/src/storage` +
`fila.guard.test.ts` y los e2e `fila-uploads.e2e-spec.ts` + `fila.e2e-spec.ts` (y en la segunda columna
también `fila-uploads.review-wp2.7.e2e-spec.ts` y `multipart.review-wp2.7.test.ts`), y se restauró con
`git checkout`. Nada de esto está en los commits.

| Mutante | Suite original | + tests de la revisión |
|---|---|---|
| Parsear el multipart **antes** de policy/scope | muerto (unit + e2e) | muerto |
| Quitar el límite de bytes del stream (`limitedWebStream` sin tope) | **vivo** (el 413 lo da igual el `file.size` posterior, después de bufferizar) | muerto (`multipart.review-wp2.7.test.ts`: lee < tope + 256 KiB de 16 MiB) |
| Quitar la comprobación previa de `Content-Length` | muerto (unit) | muerto |
| Quitar las comprobaciones de `maxSize` por archivo (tope de stream intacto) | muerto | muerto |
| Quitar la comprobación de firmas | muerto | muerto |
| Quitar la comprobación de `accept` | muerto | muerto |
| Ticket: no comprobar el dueño | muerto | muerto |
| Ticket: no comprobar el resource | **vivo** (el test "otro resource" usa otro nombre de campo: lo para la comprobación de campo) | muerto (`staff/avatar` → `users`) |
| Ticket: no comprobar el campo | **vivo** (mismo test, lo para la comprobación de resource) | muerto (`contacts/phone` → `contacts.name`) |
| Ticket: no comprobar `recordId` | muerto (e2e) | muerto |
| Ticket: no comprobar la caducidad | **vivo** | vivo: **equivalente** (`pruneExpired` borra antes los caducados); quitando también la poda, muere (`an expired upload can no longer be attached`) |
| No comprobar la reserva (dos escrituras con la misma clave) | **vivo** | muerto (carrera de dos `POST`) |
| No consumir el ticket en el commit (replay) | muerto | muerto |
| `rollback` no libera la reserva | muerto | muerto |
| No borrar las claves reemplazadas | muerto | muerto |
| `?id=` sin `scope` | **vivo** | muerto (`scoped` + admin → 404 antes del cuerpo) |
| `?id=` sin `field.<campo>` del registro | **vivo** | muerto (`lockedadmins` → 403) |
| `resolveUrl`: no comprobar el dueño del ticket | muerto (e2e) | muerto |
| `resolveUrl`: no comprobar `view` | **vivo** | muerto (`noview` → 403) |
| Guard: todo handler tratado como multipart | muerto (`fila.e2e-spec.ts`, 415 en JSON) | muerto |

---

## 4. Lo revisado y correcto (el siguiente revisor puede saltarlo)

- **Orden antes del cuerpo**: sin usuario, 401 en `FilaAuthMiddleware` (antes del body parser y del
  router); campo inexistente o que no es `file` → 404; `?id=` mal formado, inexistente o fuera del scope →
  404 (se probó con un cuerpo `text/plain` que, de llegar al parser, daría 415); `create` o `update` +
  `field.<campo>` (con el registro leído) → 403 con un cuerpo de 3 MB anunciado y sin enviar: la respuesta
  sale de inmediato. Query: solo `id`, una vez (400 `invalid_query` si no). El orden real tras la policy es
  415 → 413 (`Content-Length`) → 413 (stream) → 422 (partes, vacío, `accept`, firma).
- **Framing y partes**: `Content-Length` > tope → 413 sin leer; `Content-Length` mentiroso (menor) → Node
  corta el cuerpo en esa longitud (400 malformed); chunked de 5 MB → 413 (curl); el tope de bytes del
  stream deja de leer (nuevo unit test); dos archivos → 422; 2 000 partes de archivo → 422; parte con otro
  nombre → 422 (solo `file` o el nombre del campo); partes de texto extra se ignoran (acotadas por los
  64 KiB de margen); sin archivo / archivo vacío → 422; sin boundary final → 400; `multipart/form-data` sin
  `boundary` o `application/octet-stream` → 415; cabeceras de 70 KB → 431 (Node).
- **Contenido**: HTML declarado `image/png` → 422 (firma); parte `multipart/mixed` anidada → 422 (`accept`);
  parte sin `Content-Type` → 422; `IMAGE/PNG; charset=utf-8` se normaliza; un PNG con HTML detrás se
  acepta y se sirve como `image/png` + `nosniff` (inofensivo).
- **Nombres**: se quita la ruta (`../../etc/passwd\0.png` → `passwd.png`), NUL y C0, longitud ≤ 255; el
  nombre nunca se usa como ruta (el archivo es `<clave>.bin`); UTF-8 se conserva (`fotografía 文件.png` con
  curl y `fetch`); en la respuesta JSON y en React se muestra como texto.
- **Claves**: 32 bytes de `randomBytes` en base64url (43 caracteres); patrón validado antes de cualquier
  acceso al disco; ligadas a dueño + resource + campo + `recordId` (con `?id=` no valen ni en `create` ni
  en otro registro); reclamo único (dos `POST` en paralelo con la misma clave: 201 + 422, un solo
  registro); consumida tras el commit (replay → 422); `rollback` libera (reintento tras P2002 → 201);
  reemplazar o vaciar (`null`) borra el archivo anterior después del commit (verificado en disco, y
  `GET /api/uploads/<vieja>` → 404); clave de otro registro, de un registro borrado o ya desvinculada → 422;
  `""` y tipos que no son string → 422. Claves desconocidas → 404 uniforme en `GET …?key=` (sin oráculo de
  existencia salvo N1).
- **Campos con policy**: una clave subida sin `?id=` (con `create`) usada en el `PATCH` de un registro donde
  `field.<campo>` está denegado se descarta como cualquier campo denegado (`deniedFields`), no se adjunta.
- **Servir (ejemplo)**: `Content-Type` de los metadatos guardados en el servidor; `nosniff`;
  `CSP: default-src 'none'; sandbox`; `inline` solo para PNG/JPEG/WebP/GIF/AVIF, `attachment` para lo
  demás; `:key` no admite `/` y se valida con el patrón (`..%2F..%2Fpackage.json`, `<clave>.meta` → 404);
  sin rangos (200 completo), correcto para el tamaño.
- **Guard**: `FILA_MULTIPART` solo lo pone `controller.factory.ts` en el handler generado `upload`; los demás
  endpoints siguen exigiendo JSON (el mutante "todo multipart" muere). Un host podría ponerlo en sus propias
  rutas, pero esas rutas no usan `FilaGuard`.
- **Cliente**: object URLs revocadas al quitar, reemplazar y desmontar; la URL de vista previa del servidor
  solo se acepta `http:`/`https:`; `<img>` para claves guardadas solo si `accept` es solo de imágenes
  rasterizadas; enlaces con `rel="noopener noreferrer"`; validación previa de tamaño y tipo; errores del
  servidor bajo el campo (`role="alert"`); reseleccionar el mismo archivo tras quitarlo vuelve a disparar
  `onChange`.

---

## 5. Ataques

| Grupo | Nº | Resultado |
|---|---|---|
| Orden y autorización (viewer, `?id=` inexistente/basura/repetido, query desconocida, campo inexistente, cuerpo grande sin enviar con 403) | 8 | Todos correctos (403/404/400 antes del cuerpo) |
| Framing (`Content-Length` grande, mentiroso, chunked 5 MB, sin boundary final, cabeceras 70 KB, no multipart, sin boundary) | 9 | Correctos (413/400/431/415) |
| Partes (2 archivos, 2 000 partes, nombre de parte `avatar`/otro, partes de texto extra, 600 partes pequeñas, sin archivo, vacío, anidado, sin tipo) | 11 | Correctos |
| Contenido y nombres (HTML como PNG, SVG, PNG+HTML, tipo con parámetros, `../`+NUL, RTL, UTF-8 ×3) | 9 | Correctos salvo S3 (SVG/AVIF con `image/*`, en e2e) y N3 (bidi) |
| Servir (cabeceras, rango, traversal ×2, `GET …?key=` admin/viewer, sin sesión) | 7 | Correctos salvo S4 (sin sesión → 200) y M3 (500 en e2e) |
| Claves (reuso en otro registro, `?id=` en create y en otro registro, reemplazo + borrado en disco, servir la vieja, replay, `""`, array, `null`) | 11 | Todos correctos |
| Concurrencia (2 `POST` paralelos con la misma clave) | 1 | 201 + 422 |
| CSRF (multipart con `Origin` ajeno; JSON como `text/plain`) | 2 | Multipart aceptado (M2); JSON → 415 |
| Volumen (10 001 subidas en 16 conexiones) | 1 | 4,7 s; expulsa la subida de la víctima (S2); 20 036 archivos huérfanos (S1) |

---

## 6. Notas para la lane de fixes

- Orden sugerido: S3 (pequeño y de seguridad) → S2 + S1 juntos (mismo código: tope por dueño, borrar el
  objeto al expulsar/caducar, `deleteKeysForRecord` en bulk/force delete) → S5 + S4 (doc §20 y `usage.md`,
  con la decisión sobre archivos privados y el ejemplo de URL firmada) → M2 (cabecera propia en el data
  provider + comprobación en la ruta multipart) → M3, M5.
- Al arreglar, cambiar `it.fails` por `it` en `apps/example-api/test/fila-uploads.review-wp2.7.e2e-spec.ts` y
  `packages/react/src/form/file-field.review-wp2.7.test.tsx`. El test S2 rellena el `Map` privado
  `pending`: si el almacén cambia de forma (tope por dueño, almacén enchufable), adaptar el relleno.
  El test S4 solo exige "no 200 sin usuario": si se decide mantener las claves públicas, sustituirlo por la
  documentación y un test del patrón firmado.
- Los 8 tests "verificados" de la revisión matan los 7 mutantes que la suite original dejaba vivos;
  mantenerlos.
- El mutante de caducidad es equivalente mientras `pruneExpired` corra antes de comprobar el ticket; si S1
  saca la poda del camino síncrono, la comprobación `expiresAt >= now` pasa a ser la única defensa.

### Archivos de la revisión

- `apps/example-api/test/fila-uploads.review-wp2.7.e2e-spec.ts` (15 tests: 7 verificados, 8 `it.fails`: S1 ×2,
  S2, S3 ×2, S4, M2, M3).
- `packages/nest/src/storage/multipart.review-wp2.7.test.ts` (1 test verificado: el tope del stream deja de
  leer).
- `packages/react/src/form/file-field.review-wp2.7.test.tsx` (1 `it.fails`: M5).

Reviewer: independent review lane.
