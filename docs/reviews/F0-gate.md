# Revisión del gate F0

> Fecha: 2026-12-04. Revisor: subtarea Opus nueva (rol `review`), sin el contexto de quien implementó.
> Alcance: `e6dbe89..cfc282e` (WP0.1 scaffold + WP0.2 CRUD de customers a mano), sin `pnpm-lock.yaml`.
> Referencia vinculante: WORKPLAN §5 (spikes y desviaciones WP0.1/WP0.2).

## 1. Verificación ejecutada

| Comando | Resultado |
|---|---|
| `pnpm i` | OK (lockfile al día, sin builds ignorados). |
| `pnpm turbo build typecheck lint test --force` | **21/21 tareas OK**: core 7 tests, nest 2, react 2, example-api 57, example-web 7. |
| `pnpm e2e` | **OK**: API 32 tests (supertest, `fila_test`) y Playwright 11 tests (build de producción en :3100 y API en :4100). |
| Clon limpio (`git clone` + `pnpm i --frozen-lockfile` + gate turbo **sin `.env` ni `DATABASE_URL`**) | **21/21 OK**: `prisma generate` funciona sin BD y nada depende de `dist/` previo. |
| `pnpm pack --dry-run` en `@fila-ts/react` | Contenido correcto (`dist/` con un archivo por módulo, `styles.css`, `src/`). |
| Pruebas manuales | API en :4200 y `next dev` en :3200 contra `fila_test`, con curl y Playwright headless (Chrome). Todo parado al terminar. `fila_dev` no se tocó. |

Para reproducir los hallazgos: `PORT=4200 DATABASE_URL=<fila_test> node apps/example-api/dist/main.js`, y en la web
`NEXT_PUBLIC_API_URL=http://localhost:4200/api/admin next dev --port 3200` (con `WEB_ORIGIN=http://localhost:3200` en la API).

### Qué está bien (verificado, no hace falta tocarlo)
- Whitelist de filtros y orden: `Object.hasOwn` (rechaza `__proto__` y `constructor`), sin rutas de relación (`customer.name` → 400), operadores por tipo, `null`/`nnull` solo en campos nullable, límites de profundidad, de número de condiciones, de `in` y de longitud. `perPage` > 100 → 400. Parámetros repetidos (`?sort=a&sort=b`) → 400. Parámetros desconocidos → 400 (`strictObject`). JSON malformado en `filters` → 400.
- Nunca se filtra el mensaje de Prisma. Lo comprobé con un error real de conexión, uno de encoding y uno de rango de fecha: los tres devuelven `{"statusCode":500,"message":"Internal server error"}` y el detalle solo va al log.
- El body pasa por un `z.object` no estricto, así que `id`, `createdAt` y cualquier otra clave extra se descartan (no hay mass assignment). `select` explícito en todas las lecturas.
- P2002 → 422 en `errors.email`, P2025 → 404 y P2003 → 409, con tests e2e.
- Conformidad con WORKPLAN §5: `exports` con `@fila-ts/source` (más `development` solo en core y react) y `publishConfig.exports` sin ellas, tsdown con `unbundle` en react, `platform`/`fixedExtension` correctos, `tsc --noEmit` por paquete, `--no-clean` en watch, `allowBuilds`, permiso `skills` de tsdown denegado, Biome 2.6.9 con `unsafeParameterDecoratorsEnabled` y `useImportType` desactivado en Nest, pins de TS ~6.0.3, Prisma 7.10.1 y TanStack Table 8.21.3.
- No hay secretos commiteados: solo `.env.example` con las credenciales locales de docker (`fila:fila`).
- `cacheComponents`: el catch-all lee `params` dentro de `<Suspense>`, `useId` en los forms y `reset()` al ocultarse. En `next dev` no aparece ningún aviso de hydration ni de "URL data outside Suspense" al navegar por home, lista, form y show.

## 2. Hallazgos

Resumen: **0 blocker · 9 important · 9 nit**, más 4 puntos `unverified` en §3.

Ninguno impide arrancar WP1.0. Casi todos están en código que WP1.7 va a borrar, pero **WP1.1, WP1.3 y WP1.5 los heredarían**
si copian el patrón. Por eso las condiciones del gate (§4) piden fijarlos en los contratos y en las tablas de ataque, y no
parchear el example.

### Important

**I1 · Los comodines de `LIKE` no se escapan en la búsqueda ni en `contains`/`startswith`/`endswith`**
- `apps/example-api/src/customers/customers.query.ts:153` y `:301-306`.
- Escenario, con 30 customers en `fila_test`:
  - `GET /customers?search=%` → `total: 30` (todos), aunque ningún registro contiene `%`;
  - `search=C_stomer 0` → 8 resultados (`_` actúa como "un carácter cualquiera");
  - con los 34 customers del seed de Playwright, `filters=[{"field":"email","operator":"contains","value":"%"}]` → 34 (todos), y `startswith` con `"%example.org"` → 14 (se comporta como un `contains`).

  Prisma 7 con `mode: insensitive` traduce a `ILIKE` sin escapar `%`, `_` ni `\`.
- Impacto: resultados incorrectos. Con `startswith`/`endswith` un `%` convierte el filtro en un `contains` arbitrario. No expone otras columnas ni tablas.
- Arreglo: escapar `\`, `%` y `_` (con `\`, el escape por defecto de Postgres) antes de pasar el valor a Prisma, en un helper del compiler. Test e2e con valores que contengan `%`, `_` y `\`.

**I2 · Un byte NUL (`\u0000`) en la búsqueda, en un filtro o en el body da 500**
- `customers.query.ts:70` (`search`), `:271` (`stringValue`) y `customer.schema.ts:10-30`.
- Escenario:
  - `GET ?search=a%00b` → 500;
  - `filters=[{"field":"name","operator":"contains","value":"a\u0000"}]` → 500;
  - `POST {"name":"Nul\u0000l","email":"nul@example.com"}` → 500.

  En el log: `22021 invalid byte sequence for encoding "UTF8": 0x00`.
- Impacto: un 5xx provocado por la entrada del cliente (ruido en alertas, y un 500 en vez de un 422 en el form).
- Arreglo: rechazar `\u0000` en todos los strings del protocolo (search, valores de filtro) con 400 y en los schemas de escritura con 422. Lo más limpio es un `z.string()` base del core que lo haga siempre. Alternativa: mapear `22021` a 400 en el filtro de errores.

**I3 · Una fecha fuera del rango de Postgres da 500**
- `customers.query.ts:312-336`.
- Escenario: `filters=[{"field":"createdAt","operator":"gte","value":"0000-01-01"}]` → 500 (`22008 date/time field value out of range`). `z.iso.date()` acepta el año 0000.
- Arreglo: acotar los valores de fecha a un rango seguro (por ejemplo 0001–9999) en el schema del valor y devolver 400.

**I4 · `ne` y `nin` sobre un campo nullable excluyen en silencio las filas con `NULL`**
- `customers.query.ts:288` (`nin`) y `:300` (`ne`).
- Escenario: con 30 customers y 12 con `phone = null`, `filters=[{"field":"phone","operator":"ne","value":"x"}]` → `total: 18`. Con `nin: ["x"]` también 18. El usuario espera 30: los clientes sin teléfono también son "≠ x". Es la lógica de tres valores de SQL (`NOT (phone ILIKE 'x')` es `NULL` cuando `phone` es `NULL`).
- Arreglo: en campos nullable, compilar `ne`/`nin` como `OR: [{ NOT: … }, { [field]: null }]`. Lo importante es **fijar la semántica en el contrato de WP1.0**, porque cambia según el campo sea nullable o no y la whitelist necesitará saberlo (metadata del generador de S1).

**I5 · La selección de filas sobrevive al cambio de página y a la búsqueda, y el bulk delete borra filas que no se ven**
- `apps/example-web/src/resources/customers/customer-list.tsx:111-122` (nada resetea `rowSelection`) y `:174`.
- Escenario, reproducido con Playwright en :3200:
  1. en `/admin/customers` marco "Select all rows on this page" (10 filas);
  2. voy a la página 2 (no hay ninguna fila marcada);
  3. busco "Ada" (se ve 1 fila).

  El botón sigue diciendo **"Delete selected (10)"** y el diálogo "Delete 10 customers?" borraría 10 registros que el usuario ya no ve. Además, con más de 100 filas seleccionadas el API responde 422 (`ids.max(100)`) y el toast solo dice "Validation failed".
- Arreglo: resetear la selección cuando cambian los filtros, la búsqueda, el orden o la página (Filament hace lo primero por defecto: `deselectAllRecordsWhenFiltered`). Si se quiere mantener entre páginas, mostrar "N seleccionadas (M fuera de esta página)". Debe ir en los criterios de aceptación de WP1.5.

**I6 · Un error de la lista se pinta como "No customers found" y los 4xx se reintentan 3 veces (unos 7 s)**
- `apps/example-web/src/components/admin/data-table/data-table.tsx:82-98` (no hay rama `tableQuery.isError`) y `apps/example-web/src/app/admin/admin-panel.tsx:24-29` (sin política de `retry`).
- Escenario: abrir `/admin/customers?pageSize=500`, o una URL guardada con `sorters[0][field]=phone`. El API responde 400 y React Query repite la petición a los 0.3, 1.3, 3.3 y 7.3 s (5 peticiones en total). Al final se ve "No customers found — Create the first one to get started.", sin toast ni mensaje de error. Al usuario le parece que la tabla está vacía.
- Arreglo: en `FilaPanel` (WP1.3), `reactQuery.clientConfig` con `retry: (n, e) => (e?.statusCode ?? 500) >= 500 && n < 2`. En `ResourceTable` (WP1.5), un estado de error con `message` y un botón "Reset filters". Opcional: que el cliente acote `pageSize` y quite de la URL los sorters que no están en la whitelist.

**I7 · Los errores del servidor que no son de un campo (`_form`) se descartan, y el toast remite a campos "resaltados" que no existen**
- `apps/example-api/src/common/errors.ts:21` (define `_form`), `apps/example-web/src/resources/customers/customer-form.tsx:48-52,79`, y en Refine `source-projects/refine/packages/react-hook-form/src/useForm/index.ts:161-169`.
- Escenario: Refine solo llama a `setError` con las claves que están en las variables enviadas (`isKeyInVariables`). Cualquier `errors._form`, o un error en un campo que no está en el form, se pierde. El protocolo lo genera en estos casos:
  - un P2002 cuyo constraint no está en el mapa (`prisma-exception.filter.ts:59`);
  - un body que no es un objeto;
  - en Fase 1, los uniques compuestos.

  El usuario ve "Please fix the highlighted fields" y ningún campo resaltado.
- Arreglo: `ResourceForm` debe mostrar, encima del form, `errors._form` y todas las claves que no correspondan a un campo registrado (leyéndolas del `HttpError` en `onMutationError`). Además, el `errorNotification` no debe decir "highlighted" si no hubo errores de campo. Recogerlo en el contrato de errores de WP1.0.

**I8 · `@fila-ts/core` declara `zod` como dependencia fijada (`4.6.7`), no como peer**
- `packages/core/package.json:38`.
- Escenario: un host con `zod@4.7` instalaría dos copias. Los resources se definen con el zod del host y el core validaría el protocolo y derivaría la whitelist con el suyo. Pasa lo mismo que con cualquier librería que exponga tipos de zod en su API: tipos `ZodType` de dos copias, `instanceof`, y el tamaño del bundle en la web. Además, `@fila-ts/nest` y `@fila-ts/react` ya lo tienen como peer (`^4.6.0` / `^4.0.0`), así que el monorepo es incoherente. Hoy el core ni siquiera importa zod.
- Arreglo: en WP1.0, antes de exponer tipos de zod, `peerDependencies: { zod: "^4.6.0" }` + `devDependencies`. Es un cambio de contrato y le toca al orquestador.

**I9 · `@fila-ts/react` declara `@base-ui/react` como dependencia fijada (`1.9.0`), en contra de la regla de WORKPLAN §5**
- `packages/react/package.json:42`.
- Escenario: WORKPLAN §5 dice que todo lo que tenga contexto global va como peer. Base UI tiene contextos compartidos (`DirectionProvider`, el árbol de floating-ui para popovers anidados y outside-click), y el host lo usa también: shadcn `base-nova` genera componentes sobre `@base-ui/react` (la app ya lo tiene en `1.9.0`). En cuanto las versiones se separen, el host tendrá dos copias. Un Select del paquete dentro de un Popover del host dejaría de compartir el árbol. Pasaría lo mismo con `cn`/`cva`, pero esos no tienen contexto y no importa.
- Arreglo: `@base-ui/react` como peer `^1.9.0` (+ devDependency). Debe resolverse en WP1.4, que es cuando el paquete empieza a tener primitivos con portales.

### Nit

**N1 · Editar un registro inexistente muestra el form vacío y editable**
- `customer-form.tsx:69,85`: solo se contempla `isLoading` y no `isError`.
- Escenario: `/admin/customers/999999/edit` muestra un skeleton durante unos 7 s (los reintentos de I6) y luego "Edit customer" con 3 inputs vacíos y Save. Al guardar se hace un PATCH → 404 → "Could not save". La vista show sí tiene su estado "Customer not found".
- Arreglo: el mismo estado de "no encontrado" en `ResourceForm`.

**N2 · La coerción de ids acepta formatos no canónicos, y en el body acepta booleanos y arrays**
- `apps/example-api/src/customers/customers.controller.ts:23-26`.
- Escenario:
  - `GET /customers/0x2` → devuelve el id 2;
  - `GET /customers/%201%20` → devuelve el id 1;
  - `POST /bulk/delete {"ids":[true,[999999]," 77 "]}` → 200 y **borra el id 1** (`Number(true) === 1`).

  No es una escalada, porque el cliente ya podría mandar `1`, pero un bug en un cliente borraría el registro equivocado.
- Arreglo: un codec de id por resource. En la ruta, solo `^\d+$` (o uuid). En el body, `z.number().int()` o strings canónicos, nunca `z.coerce`.

**N3 · Algunos 4xx no siguen el formato `{ statusCode, message, errors }`**
- `apps/example-api/src/common/prisma-exception.filter.ts:33` solo captura errores de Prisma.
- Escenario:
  - un JSON malformado en el body → `{"message":"Unexpected end of JSON input","error":"Bad Request","statusCode":400}`;
  - `content-type: text/plain` → 422 `_form: "expected object, received undefined"`, cuando debería ser 415;
  - las rutas desconocidas → el 404 por defecto de Nest.
- Arreglo: el filtro de errores del `FilaModule` normaliza todas las `HttpException` bajo su prefijo.

**N4 · El test de "drift" entre las dos copias del schema no se ejecuta si solo cambia la copia de la web: lo oculta la caché de Turbo**
- `apps/example-api/src/customers/customer.schema.spec.ts:6-11` y `turbo.json:19`.
- Escenario: en un clon limpio cambié `min(2,` → `min(3,` en `apps/example-web/.../customer.schema.ts`. `pnpm turbo test --filter=@fila-ts/example-api` → `cache hit, replaying logs` y 57 tests en verde. Los inputs de la tarea no incluyen archivos de otra app.
- Arreglo: no merece la pena arreglarlo, porque WP1.0 elimina la duplicación. Si se mantiene, añadir el archivo a `inputs` de `example-api#test`.

**N5 · Un comentario obsoleto contradice la desviación WP0.2**
- `apps/example-web/src/resources/customers/index.tsx:6`: "The page component picks the view from `useResourceParams()`". Es justo lo que WORKPLAN §5 prohíbe y la implementación no hace. Hay que corregirlo para que WP1.3 no lo copie.

**N6 · Un import relativo con `.js` dentro de `packages/*`**
- `packages/nest/src/fila.service.ts:3` importa `./fila.module-definition.js`. La convención (WORKPLAN §5, WP0.1) es `.ts`. Hoy funciona, porque Nest no se compila con Turbopack, pero rompe la regla y se copiará.

**N7 · `pagination.mode: 'off'` (y `'client'`) no tienen equivalente en el protocolo**
- `apps/example-web/src/lib/data-provider.ts:161-164`.
- Escenario: con `mode: 'off'`, el provider no envía `page`/`perPage` y el API aplica `perPage=25` sin avisar, así que el cliente cree tener "todos" los registros. Con `'client'` se pagina en el servidor igualmente. Además, los defaults no coinciden: el provider usa 10 y el API 25.
- Arreglo: decidir en WP1.0 si el protocolo admite "todo hasta MAX" o si el provider rechaza `off`. Compartir `DEFAULT_PER_PAGE` y `MAX_PER_PAGE` desde el core.

**N8 · `@fila-ts/react` publica los tests**
- `packages/react/package.json:30`: `files: ["dist","src","styles.css"]`, y `pnpm pack --dry-run` incluye `src/ui/button.test.tsx`. Lo mismo pasa con `core` y `nest`. Arreglo: `"!src/**/*.test.*"` en `files`.

**N9 · El vitest de `example-web` no usa la condición `@fila-ts/source`**
- `apps/example-web/vitest.config.ts:5`. Hoy ningún test importa `@fila-ts/react`. Cuando alguno lo haga, resolverá `dist/` (puede estar obsoleto o no existir), al contrario que el resto del monorepo. Arreglo: añadir `ssr.resolve.conditions` como en los paquetes (o `resolve.conditions` si el entorno pasa a `jsdom`).

## 3. Sin verificar (`unverified`)

- **U1 · Doble GET de la lista en `next dev`.** Al cargar `/admin/customers` en :3200 salieron dos `GET ?page=1&perPage=10&sort=-createdAt` idénticos y simultáneos. No averigüé si es StrictMode (por ejemplo, un `QueryClient` creado dos veces) o una instancia oculta del catch-all, y no lo comprobé contra el build de producción. Conviene mirarlo en WP1.3 (`FilaPanel`).
- **U2 · `npm publish` no aplica `publishConfig.exports`** (pnpm sí). Si alguien publica con npm, el paquete conserva `development` → `src/index.ts`, y el `next dev` del consumidor compilaría TS de `node_modules`. Como `src` está en `files` no se rompería la resolución. Es comportamiento documentado de npm; no lo probé. Sugerencia: un `prepublishOnly` que falle si no se publica con pnpm.
- **U3 · Posible flake de medianoche** en `e2e/customers.spec.ts` ("filters … created date (range)"): el seed crea "Recent One/Two" con `new Date()` y el test elige "hoy" en el calendario con la hora local. Si el seed y el test caen a ambos lados de la medianoche local, fallaría. No lo reproduje.
- **U4 · `/api/admin/*` no tiene autenticación** (con CORS `credentials: true`). Es lo previsto en F0 y no lo cuento como hallazgo, pero cualquier despliegue del example expone el CRUD y el bulk delete. Ver la recomendación 9.

## 4. Veredicto

**Pasa con condiciones.** El stack funciona de punta a punta, el gate turbo y los e2e están en verde también desde un clon
limpio, la toolchain cumple WORKPLAN §5 y la whitelist resiste los ataques estructurales (campos, relaciones, operadores,
prototype keys, profundidad, tamaño). Los fallos están en la **semántica de los valores** (comodines, NULL, NUL, rangos) y
en los **estados de error de la UI**. Son baratos de arreglar si se fijan ahora en los contratos, y caros si se copian a los
paquetes genéricos.

Condiciones (no hace falta parchear el example de WP0.2):
1. **WP1.0** fija en el contrato la semántica de cada operador (I1, I4), las restricciones de los valores (I2, I3), el formato de error con `_form` y las claves que no son de un campo (I7, N3), y el codec de id (N2).
2. **WP1.0** pasa `zod` a peer en `@fila-ts/core` (I8). **WP1.4** pasa `@base-ui/react` a peer en `@fila-ts/react` (I9).
3. La **tabla de ataques de WP1.1** incluye los casos de I1–I4 y N2 (lista en la recomendación 6).
4. Los **criterios de aceptación de WP1.3/WP1.5/WP1.6** incluyen: sin reintentos en 4xx y estado de error en la tabla (I6), reset de la selección al cambiar la query (I5), errores `_form` visibles y estado "no encontrado" en el form (I7, N1).
5. Corregir el comentario obsoleto de N5 antes de escribir el brief de WP1.3.

### La tabla de patrones de PLAN.md §6

Es correcta en lo esencial. Hay que matizar o añadir:
- **"Data provider… Nada: ya es independiente del resource"** no es del todo cierto. Le faltan:
  - la política de `retry` (I6);
  - `credentials`/cabeceras de auth (hoy no envía cookies, aunque el API tiene CORS `credentials: true`);
  - `getMany` (Refine lo emula con N × `getOne`, lo que afectará a la columna `customer.name` y a `belongsTo`);
  - `custom` para `options/:field` y actions;
  - los modos de paginación (N7).
- **"Pipe de validación y filtro de errores… Ya son genéricos"**: falta normalizar todas las `HttpException` (N3). Además, el texto de P2003 menciona "orders" (`prisma-exception.filter.ts:75`) y debe ser genérico o venir del resource.
- **`customers.query.ts` → `compileListQuery`**: además de derivar la whitelist, necesita `nullable` por campo (I4) y el escape de `LIKE` (I1).
- **Faltan filas**:
  - `notification-provider.ts` (sonner) → `react/src/panel`;
  - `admin-shell` / `admin-breadcrumbs` / `theme-toggle` → WP1.4;
  - `UnsavedChangesNotifier` → `react` (lo usa `ResourceForm` pero lo monta el panel);
  - el pseudo-campo de búsqueda `q` → constante del protocolo en `core`;
  - el estado de error de lista y form, y el reset de la selección → `ResourceTable`/`ResourceForm` (hoy no existen en el example, así que la tabla no los ve).

## 5. Recomendaciones para el brief de WP1.0 (contratos de `@fila-ts/core`)

1. **Semántica por operador, por escrito y con tests de tabla.**
   - `contains`/`startswith`/`endswith` son literales: el servidor escapa `%`, `_` y `\`.
   - Strings siempre case-insensitive (o configurable por campo, pero explícito).
   - `ne`/`nin` incluyen `NULL` en campos nullable (o lo contrario, pero decidido y documentado).
   - `in: []` no devuelve nada y `nin: []` lo devuelve todo.
   - Los valores vacíos (`undefined`, `null`, `''`) anulan el filtro; los grupos `and`/`or` vacíos se ignoran.
   - Fecha sin hora = el día UTC completo; date-time con offset obligatorio.
2. **Schemas de valor del protocolo**: strings con longitud máxima y sin `\u0000`; fechas en un rango seguro para Postgres; números finitos y seguros. Un solo `protocolString()`/`protocolDate()` que usen el parser del servidor y el serializador del cliente.
3. **Límites como constantes exportadas** (`DEFAULT_PER_PAGE`, `MAX_PER_PAGE`, `MAX_SORTERS`, `MAX_FILTERS`, `MAX_FILTER_DEPTH`, `MAX_IN_VALUES`, `MAX_BULK_IDS`), para que el cliente pueda acotar `pageSize` y sus opciones, y validar antes de enviar.
4. **Contrato de error**: `{ statusCode, message, errors?: Record<string, string[]> }`, con `_form` reservado. Todas las respuestas 4xx y 5xx bajo el prefijo admin lo cumplen. El cliente garantiza que se muestran `_form` y las claves que no son de un campo. Añadir `code` opcional (`unique`, `not_found`, `conflict`, `invalid_query`) facilitará la i18n de la Fase 3.
5. **Ids**: `idSchema` por resource (`int` | `uuid` | `string`), con un parser canónico para la ruta y otro estricto para el body (sin `z.coerce`). Lo usan `GET/PATCH/DELETE /:id`, `bulk` y `belongsTo`.
6. **Whitelist derivada**: por campo, `type`, `nullable`, `filterable`, `sortable` y `searchable`, con `nullable` sacado de la metadata del generador de S1. Tabla de ataques mínima para WP1.1:
   - campos fuera de la whitelist, `__proto__`/`constructor`/`toString`, rutas `a.b` no declaradas, operadores desconocidos o no admitidos por el tipo;
   - profundidad 4, 51 condiciones, `in` con 101 valores, string de 256;
   - `%`, `_` y `\` literales, `\u0000`, fecha `0000-01-01`, date-time sin offset;
   - `ne`/`nin` sobre un campo nullable;
   - `perPage` 0/101/`abc`, `page` enorme, parámetros repetidos, parámetros desconocidos;
   - `sort` con `--x`, `x;drop`, más de 3 campos o un campo duplicado.
7. **Búsqueda**: reservar el nombre del pseudo-campo de cliente (`q`) en el core y prohibir que un resource declare un campo con ese nombre, o usar uno que no pueda colisionar (`$search`). Fijar que `search` hace OR sobre los `searchable` con la misma semántica literal del punto 1.
8. **Bulk**: `ids.max === MAX_BULK_IDS === MAX_PER_PAGE`. Documentar que la selección es por página y se resetea al cambiar la query (I5). Respuesta `{ count }` (ya decidido).
9. **`defineResourceServer` / `FilaModule.forRoot`**: `getUser` (o un guard) **obligatorio**, que falle cerrado: sin usuario → 401. Así ningún host monta el CRUD abierto por olvido (U4). `scope` se aplica también a `count`, `getOne`, `update`, `delete` y `bulk`, no solo a la lista.
10. **Packaging**: `zod` como peer en el core (I8); revisar en el mismo PR que `@fila-ts/react` no tenga dependencias con contexto fuera de `peerDependencies` (I9).
