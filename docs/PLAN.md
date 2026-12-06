# fila-ts — Plan

> Estado: **propuesta**. Las decisiones marcadas con ❓ están pendientes de confirmar.
> Fecha del análisis: 2026-12-03.

## 1. Objetivo

Una base reutilizable para construir admin panels con la calidad y DX de Filament en proyectos con
**Next.js (frontend) + NestJS (backend)**: defines un *resource* una vez y obtienes listado, creación,
edición, vista, filtros, acciones, permisos y validación en ambos lados.

## 2. Repos de referencia (`source-projects/`, ignorados por git)

| Repo | Versión clonada | Para qué lo usamos |
|---|---|---|
| `filament` (rama 5.x, v5.12) | 2026-12-01 | **Diseño de API y UX**: conceptos, nombres, features, comportamiento. Docs en `docs/` y `packages/*/docs/`. No reutilizable como código (PHP/Livewire). |
| `refine` (v5) | 2026-09-10 | **Motor frontend**: `@refinedev/core` (data hooks, routing de resources, access control, notifications, auth), `react-hook-form` y `react-table` adapters, `nextjs-router`. `packages/refine-ui` = registry shadcn con DataTable, filtros, views, botones y layout → punto de partida de la UI. |
| `shadcn-ui` (CLI 4.24) | 2026-12-03 | Primitivos UI (usamos la base **Base UI**, default de shadcn 4.24). Componentes nuevos clave para formularios tipo Filament: `field`, `input-group`, `combobox`, `empty`, `item`, `spinner`, `kbd`, `button-group`, `sidebar`. Bases `radix`, `base` (Base UI), `aria`. |
| `tablecn` | 2026-12-03 | Mejor referente de **UX de tabla avanzada** en shadcn: filter list con operadores por tipo, sort list, action bar para bulk actions, estado en URL. |
| `shadcn-admin` | 2026-11-29 | Referente de **shell de admin** (sidebar, header, command palette, settings, auth pages). |
| `nestjsx-crud` | 2022-12-07 (abandonado) | Solo ideas para el backend: parser/validator de query, whitelist (`allow`/`exclude`), joins. **No depender de él.** |

Todos MIT.

## 3. Hallazgos del análisis

### Filament: qué lo hace bueno (lo que hay que replicar)

1. **Un resource = una pantalla CRUD completa** con List/Create/Edit/View auto-ruteadas, navegación y breadcrumbs.
2. **Schemas unificados** (v4+): forms e infolists comparten componentes de layout (`Section`, `Grid`, `Tabs`, `Fieldset`, `Wizard`).
3. **Fields reactivos**: closures con *utility injection* (`$get`, `$set`, `$record`, `$operation`, `$state`) para `visible`, `disabled`, `required`, `options`, `afterStateUpdated`, etc.
4. **Tablas potentes**: columnas tipadas (text, badge, icon, image, boolean, toggle editable), búsqueda global/individual, sort, filtros (select, ternary, trashed, query builder), row actions, bulk actions, grouping, summaries, empty states.
5. **Actions**: botón → modal (confirmación o form) → handler en servidor → notificación. Reutilizables en tabla, header, fila y bulk.
6. **Relaciones**: `Select::relationship()` buscable, relation managers (tabla de hijos dentro de edit/view), repeaters.
7. **Policies** que gobiernan UI y servidor a la vez. Global search, notifications, widgets, multi-tenancy, plugins.
8. **Convenciones y generadores**: `make:filament-resource --generate` crea el resource leyendo la BD.

La diferencia de arquitectura: Filament es *server-driven* (Livewire); todo corre en PHP. Nosotros
tenemos TypeScript en ambos lados, así que la definición declarativa se comparte y la lógica reactiva
corre en el cliente sin round-trips. La autoridad (validación, permisos, queries) sigue en el servidor.

### Refine: qué aporta y qué riesgo tiene

- Aporta lo que no queremos hacer a mano: cache e invalidación (TanStack Query), `useTable` con estado
  de filtros, sort y paginación sincronizado a URL, `useForm` con **mapeo de errores de validación del servidor**
  (`HttpError.errors`), modos de mutación (optimistic/undoable), `useCan`/`CanAccess`, auth, notifications,
  breadcrumbs, i18n.
- Su modelo de filtros (`CrudFilters`: `{ field, operator, value }` con `and`/`or` anidados y ~30 operadores)
  es suficiente para todo lo de Filament (incluido el query builder). **Lo adoptamos tal cual como protocolo.**
- ⚠️ **Riesgo**: los paquetes `@refinedev/*` no se publican desde 2026-04-20 (core 5.0.12) y el repo no tiene
  commits desde 2026-09. Mitigación:
  - depender solo de `core`, `react-hook-form`, `react-table` y `nextjs-router` (APIs estables y MIT);
  - el data provider es nuestro y la UI se copia de `refine-ui` (queda en nuestro código);
  - nuestros componentes no exponen tipos de Refine en su API pública, así que se podría reemplazar por TanStack Query directo sin romper a los consumidores.
- Versiones: Refine y shadcn usan **TanStack Table v8**. `tablecn` ya usa v9. Nos quedamos en **v8** y portamos la UX de tablecn.

### Backend

- `nestjsx/crud` está muerto y solo soporta TypeORM. El adapter de Refine para Nest depende de él.
  → Escribimos nuestro propio **query compiler** (CrudFilters → query del ORM) con whitelist derivada del resource.
- Validación con **zod** compartido (zod 4) para tener un solo schema en ambos lados. `nestjs-zod` 5.6 no soporta Nest 12 → pipe de validación propio.
- **Metadata del modelo**: Prisma 7 no la expone en runtime con suficiente detalle → `@fila-ts/nest` incluye un **generador Prisma propio** que el host añade a su `schema.prisma` (ver `docs/spikes/S1-prisma.md`).

## 4. Arquitectura propuesta

### Paquetes (monorepo pnpm + Turborepo)

```
packages/
  core/     @fila-ts/core       Isomórfico, sin deps salvo zod. DSL (resource, fields, columns, filters,
                               actions), tipos, derivación de schemas zod, protocolo de query
                               (tipos + zod + serialize/parse), tipos de policy.
  nest/     @fila-ts/nest      FilaModule.forRoot({ resources, orm, getUser }). Controlador genérico,
                               query compiler con whitelist, validación, policies, hooks de ciclo de vida,
                               handlers de actions, endpoints de options/search, errores en formato Refine.
  react/    @fila-ts/react     Panel provider (envuelve Refine), data provider de nuestro protocolo,
                               auto-rutas, <ResourceTable>, <ResourceForm>, <ResourceInfolist>, fields,
                               filtros, modales de actions, layout (sidebar, topbar, user menu, dark mode).
apps/
  example-api/        NestJS + Prisma 7 + Postgres (docker)
  example-web/        Next.js 16 (App Router) + Tailwind v4
  example-resources/  @fila-ts/example-resources (privado): customers, products y orders, definidos
                      una vez e importados por las dos apps (WP1.0)
```

### Dónde vive la definición de un resource

El host (cada proyecto que use esto) tiene un paquete compartido entre su Nest y su Next:

```ts
// shared/resources/orders.ts  — isomórfico, se importa en Next y en Nest
export const OrderResource = defineResource('orders', {
  recordTitle: 'reference',
  schema: z.object({ reference: z.string().max(50), status: z.enum(OrderStatus), customerId: z.string() }),
  form: [
    section('Detalles', [
      text('reference').required(),
      select('status').options(OrderStatus).default('pending'),
      belongsTo('customerId', 'customers').searchable(['name', 'email']),
    ]),
  ],
  table: {
    columns: [col('reference').searchable().sortable(), badge('status'), col('customer.name')],
    filters: [selectFilter('status')],
    actions: ['edit', 'delete'],
    bulkActions: ['delete'],
  },
});

// api/src/admin/orders.server.ts  — solo servidor
export const OrderServer = defineResourceServer(OrderResource, {
  policy: { delete: (user, order) => user.isAdmin && order.status !== 'paid' },
  scope: (query, user) => query,                       // equivalente a getEloquentQuery()
  hooks: { beforeCreate: (data, ctx) => data },        // mutateFormDataBeforeCreate
  actions: { markPaid: async (records, data, ctx) => { /* ... */ } },
});
```

La separación shared/server evita que código de ORM o secretos lleguen al bundle del navegador.
Las policies puras pueden ejecutarse también en el cliente para ocultar UI, pero **el servidor siempre decide**.

### Protocolo HTTP (Nest ↔ data provider)

```
GET    /admin/:resource?page=1&perPage=25&sort=-createdAt,name&search=foo&filters=<CrudFilters JSON>
GET    /admin/:resource/:id
POST   /admin/:resource
PATCH  /admin/:resource/:id
DELETE /admin/:resource/:id
POST   /admin/:resource/bulk/delete             { ids }
POST   /admin/:resource/actions/:action         { data? } | { id, data? } | { ids, data? }   (WP2.0)
GET    /admin/:resource/options/:relation?search=|ids=  (belongsTo y filtros de relación)
GET    /admin/:resource/:id/relations/:relation (relation managers, WP2.0)
GET    /admin/_search?q=                         (global search)
GET    /admin/_me                                (usuario + abilities para la UI)
```

WP2.0 unió `bulk/:action` y `:id/actions/:action` en una sola ruta de actions; el cuerpo dice si es de
cabecera, de fila o bulk (protocol.md §13, WORKPLAN §7).

Errores: `{ statusCode, message, errors?: { [field]: string[] }, code? }`, con `_form` reservado para lo
que no es de un campo. El servidor rechaza cualquier campo, operador o relación que no esté declarado en
el resource (whitelist). **La especificación normativa es [`docs/protocol.md`](protocol.md)** (WP1.0):
semántica por operador, valores, límites, ids, errores, paginación, bulk, options, `getUser` y `scope`.

### UI: cómo se distribuye

✅ Decidido: **paquete npm** (`@fila-ts/react`) con sus propios primitivos shadcn incluidos, estilado
con los mismos tokens CSS de shadcn (`--primary`, `--radius`, …) para que el tema del host aplique, y el host
añade `@source` del paquete en Tailwind v4. Actualizar es un `pnpm up`, y la personalización se hace con props, slots y
custom fields/columns registrables (como Filament con sus vistas publicables). Más adelante, opcionalmente, un
registry shadcn para hacer "eject" de componentes concretos.

La alternativa (todo como registry shadcn copiado al proyecto) da control total pero convierte cada actualización en
un merge manual entre N proyectos.

### Rutas en Next

Un catch-all `app/admin/[[...slug]]/page.tsx` que resuelve resource y página desde el registry del panel.
Así, añadir un resource al panel lo publica sin crear archivos de ruta, igual que en Filament. Las páginas del admin
son client-rendered (Refine + React Query). La auth la provee el host mediante un `authProvider`.

## 5. ORM ✅ Prisma 7 (decidido 2026-12-03)

**Recomendación: Prisma 7.**
- Su `where`/`orderBy`/`include` es un objeto JSON, así que compilar `CrudFilters` (incluido `customer.name`
  y `and`/`or` anidados) a Prisma es una transformación directa y fácil de testear.
- Expone metadata del modelo (campos, tipos, relaciones), útil para validar la whitelist y para un futuro
  `make:resource --generate`. *(Verificar en Fase 0 cómo se expone en Prisma 7 con el generador `prisma-client`.)*
- Es el ORM más usado en proyectos Nest + Next.

Segunda opción: **MikroORM 7** (unit of work, metadata excelente, filtros en objetos parecidos a Prisma; la
experiencia más cercana a Eloquent, pero con menos comunidad). Drizzle (0.45, aún pre-1.0) y TypeORM son menos adecuados
para queries dinámicas guiadas por metadata.

El query compiler interno se diseña contra una interfaz mínima (`compile(filters, sort, page) → args`) para no
cerrar la puerta, pero **solo implementamos un ORM**.

## 6. Roadmap

### Fase 0 — Esqueleto y spike (la base funciona de punta a punta)
- Monorepo pnpm + Turborepo, TS estricto, tsdown/tsup, vitest, biome o eslint.
- `example-api` (Nest 12 + ORM + seed) y `example-web` (Next 16 + Tailwind v4 + shadcn + Refine core).
- Un resource (`customers`) hecho **a mano**, sin DSL: list (search, sort, paginación), create y edit con validación del servidor.
- Spikes: Refine 5 con Next 16 y React 19.3; metadata del ORM; `@source` de Tailwind desde un paquete.

**Listo cuando:** CRUD de customers funciona end-to-end y los errores de validación del servidor aparecen en el form.

### Fase 1 — MVP "middle ground" (como dice CLAUDE.md)
- `core`: protocolo de query y builders mínimos de fields y columns.
- `nest`: controlador genérico + query compiler con whitelist + validación zod + hooks + errores Refine.
- `react`: data provider, panel layout (sidebar, breadcrumbs, dark mode, toasts), `<ResourceTable>` y `<ResourceForm>`.
- Columnas: text, badge, boolean/icon, date, relación (`customer.name`).
- Filtros: select, ternary, rango de fechas.
- Fields: text, textarea, number, select, toggle, date, belongsTo buscable.
- Acciones: edit, delete y bulk delete con confirmación.
- Example: `customers`, `products`, `orders` (con relaciones).

**Listo cuando:** añadir un 4º resource cuesta menos de ~60 líneas y cero archivos de ruta.

**Qué extraer, según el CRUD de customers a mano (WP0.2).** Cada pieza ya tiene la forma de la abstracción. Falta sacarla del example y parametrizarla por resource:

| Hoy en `apps/*` | Pasa a | Qué falta para generalizarlo |
|---|---|---|
| `customers.query.ts`: whitelist de campos filtrables, ordenables y buscables, operadores por tipo de campo, fechas, límites | `nest`: `compileListQuery(query, whitelist)` | Derivar la whitelist del resource en vez de escribirla |
| Pipe de validación (422 para el body, 400 para el query y los params) y filtro de errores de Prisma (P2002 → 422 con el campo, P2025 → 404, P2003 → 409) | `nest` | Ya son genéricos. Falta el mapa constraint → campo, que debe salir del generador de Prisma (S1) |
| Controlador de 6 rutas | `nest`: controlador genérico | Solo depende del schema, del delegate de Prisma y de la whitelist |
| Data provider (filtro `q` → `search=`, errores 422 → errores por campo) | `react/src/data` | Ya es independiente del resource. Falta lo que pide el gate F0 (retry, credentials, `getMany`, `custom`, modos de paginación) y pasar de `q` a `$search` (docs/protocol.md §6, §10) |
| `components/admin/data-table` + `customer-list.tsx` | `react`: `<ResourceTable>` | El resource solo debe declarar columnas, filtros por columna (texto, rango de fechas), acciones por fila y bulk delete |
| `customer-form.tsx`: schema + campos + `useForm`, redirect, errores del servidor bajo el campo, aviso de cambios sin guardar, `reset()` al ocultarse | `react`: `<ResourceForm>` | Generar los campos desde los builders de `core` |
| `customer-show.tsx`: lista de campos con formato | `react`: infolist mínima (adelanta parte de la Fase 2) | Formatters por tipo |
| `resolveView(slug)` + switch por resource | `react`: `FilaPage` (WP1.3) | Elegir la vista con los `params` de la ruta, **nunca** con `useResourceParams()` (WORKPLAN §5, desviación WP0.2) |
| Schema zod duplicado en API y web, con un test que compara las dos copias | `core` | Una sola definición, importada por los dos lados |

**Resultado (WP1.7, 2026-12-06):** cumplido. `users` cuesta **51 líneas en un archivo + 2 en
`index.ts`** (42 antes de los mensajes `required` de la review I2), sin migración (el modelo `User` ya existía), sin código en la API y sin archivos de ruta.
Los cuatro resources se sirven con `FilaModule` y se pintan con `FilaPanel` en `/admin`; el CRUD de
WP0.2 ya no existe. Guía: [`docs/usage.md`](usage.md).

### Patrones repetidos en Fase 1 → candidatos a DSL

Medido sobre `customers` (67 líneas), `products` (73), `orders` (98) y `users` (51). Ningún resource
necesitó `defineResourceServer`, así que todo lo repetido está en la definición compartida. Por orden de
cuánto ahorraría:

| # | Qué se repite | Dónde | Candidato a API fluida |
|---|---|---|---|
| 1 | **Cada campo se nombra 3–5 veces**: en `schema` (record), `input`, `table.columns`, `form.fields` y `search`. `name` aparece 5 veces en customers, products y users. | los 4 | Un builder por campo que genere las cinco piezas: `text('name').required().min(2).max(100).searchable().sortable()`; `form`/`columns` por defecto en el orden de declaración, con `.hiddenOnTable()` / `.hiddenOnForm()` para excepciones. |
| 2 | **El record `schema` repite tipos que ya sabe la metadata**: `id: z.number().int()`, `createdAt`/`updatedAt: z.iso.datetime()`, `nullable()` según `?`, `decimalString()` según `Decimal`. 6–8 líneas por resource, sin decisiones. | los 4 | Derivar el record desde la metadata del generador + los campos declarados; `timestamps()` para `createdAt`/`updatedAt`. El zod explícito queda como escape. |
| 3 | **Valores de enum copiados a mano** (`ORDER_STATUSES`, `USER_ROLES`) con un test que los compara con la metadata. | orders, users | Que `fila-prisma-generator` emita las tuplas (`filaEnums.Role`) o que `select('role').enum('Role')` las lea de la metadata. |
| 4 | **Una relación `belongsTo` se declara en 5 sitios**: `customerId: customers.id.schema` en `input`, `relations.customer`, el field `belongsTo`, el filtro `select` con `relation` y la columna/búsqueda `customer.name`. | orders | `belongsTo('customer', () => customers).titleAttribute('name').searchable(['name','email']).filterable().column()` que derive FK, codec, field, filtro y columna. |
| 5 | **Normalizaciones de texto**: `.trim()` en todo string; email `trim().toLowerCase().max(255).pipe(z.email())`; opcional `nullish().transform(v => v \|\| null)` (phone, notes). | los 4 | Defaults del builder: `text()` recorta y pasa `''` a `null` si es nullable; `email()` normaliza y valida; `max` por defecto desde `@db.VarChar(n)`. |
| 6 | **Mensajes de validación escritos a mano** ("Name must have at least 2 characters", "Name is required"). | customers, products, orders, users | Mensajes por defecto en core (con el label del campo) e i18n en Fase 3; el string propio queda como opción. |
| 7 | **`createdAt` como columna "Created" ordenable + filtro `dateRange` + `defaultSort` desc**. | customers, orders (+ columna en products, users) | Preset `createdAtColumn()` / `timestamps({ column: true, filter: true, defaultSort: 'desc' })`. |
| 8 | **Regex de decimales por precisión** (`PRICE` para `Decimal(10,2)`, `TOTAL` para `Decimal(12,2)`). | products, orders | `money('price')` / `decimal('total')` que lea precisión y escala de `nativeType` y genere el regex, el `step` y la columna `money`. |
| 9 | **Colores de badge por valor de enum** y `select` de enum sin opciones (salen de `z.enum`). | orders, users | `badge('status').colors({...})` sobre el mismo builder del campo; opciones del select desde el enum. |
| 10 | **`form.fields` replica el orden y los nombres de `input`** con hints (`autoComplete`, `placeholder`, `helperText`). | los 4 | Form derivado de los campos (punto 1), con los hints como métodos (`.autoComplete('email')`). |

**Restricciones de diseño para Fase 3** (review WP1.7, I5). Fijarlas antes de elegir la forma de la DSL:

1. **Frontera servidor/cliente.** La metadata del generador (`filaMetadata`: todas las tablas, columnas,
   constraints y tipos nativos) **solo vive en el servidor** (`apps/example-api/src/generated/fila`) y
   **nunca entra en el bundle del cliente**: el paquete compartido de resources es isomórfico, lo importa
   Next, y todo lo que lea en runtime acabaría en el navegador, incluidas columnas que el resource
   deliberadamente no expone (`passwordHash`). Además invertiría la dependencia: hoy es
   `example-api → example-resources` (y `example-web → example-resources`); si el paquete compartido
   importara la metadata, apuntaría a `example-api` y se crearía un ciclo. Los puntos **2, 3, 5 y 8** (que
   leen la metadata para derivar el record, los enums, `max` desde `@db.VarChar(n)` o `money` desde
   `nativeType`) deben resolverse **sin** que la definición compartida importe la metadata, por una de
   estas dos vías:
   - *En generación:* la CLI `make:resource --generate` (Fase 3) lee la metadata una vez y **escribe** el
     código resultante (tipos, tuplas de enum, `max`, regex) en el archivo del resource, que queda
     estático y sin dependencias.
   - *En el servidor:* la definición declara solo lo que el cliente necesita y `FilaModule` completa el
     resto al arrancar (como ya hace con la whitelist y las constraints únicas), sin devolverlo al cliente.
   Si el cliente necesita algo de la metadata (p. ej. las tuplas de los enums para el `select`), se emite un
   artefacto aparte, **solo con lo público** (un segundo generador cuyo `output` esté en el paquete
   compartido), nunca el objeto completo.
2. **`select` estrictamente opt-in.** Derivar el record (punto 2) no cambia la regla de que el `select`
   salga **solo de los campos declarados**: nunca "todas las columnas del modelo menos las excluidas". Con
   una lista de exclusión, una columna nueva en Prisma (un `passwordHash`, un token) saldría en la API en
   cuanto se migra; con opt-in falla cerrado. La derivación ayuda a escribir el tipo de cada campo
   declarado, no a decidir qué campos hay.
3. **Tensión del punto 1 con los layouts de Fase 2.** Un solo builder que genere `schema`, `input`, columnas
   y campos de formulario asume que tabla y formulario comparten campos, orden y nombres. Fase 2 añade
   secciones, tabs, wizards y reactividad (`visible`/`disabled` con `get`/`set`) en el formulario, y la tabla
   tiene sus propias columnas (relaciones `customer.name`, columnas calculadas, otro orden). Es la razón por
   la que Filament separa `form()` y `table()`. Antes de fijar la DSL hay que contrastar el punto 1 con esos
   layouts: probablemente el builder de campo deba ser la **fuente de tipo y validación** y que `form` y
   `table` sean proyecciones **separadas** (con defaults derivados), no una sola lista.

Lo que **no** se repitió y no necesita DSL todavía: wiring del servidor (una lista de resources), rutas
(un catch-all), navegación (dos claves), y `defineResourceServer` (ningún resource del ejemplo tiene scope
ni hooks; sí los e2e). Estimación con los puntos 1–3 y 5: `users` pasaría de 51 a ~15 líneas, y
`orders` (con el 4) de 98 a ~30. Sigue en pie la decisión de WP1.0: la forma de la DSL se fija en Fase 3,
cuando haya 5–10 resources reales; esta tabla es su entrada.

### Fase 2 — Paridad con el núcleo de Filament
- View page + infolists; layout de schemas (section, grid, tabs, fieldset, wizard).
- Reactividad: `visible`/`disabled`/`required`/`options` como closures con `get`/`set`/`operation`/`record`.
- Actions custom con modal + form + handler en el servidor + notificación; header, row y bulk actions.
- Policies integradas (UI vía `_me` + `useCan`, y el servidor como autoridad); soft deletes; global search.
- Relation managers (hasMany como tabla dentro de edit/view), repeater, file upload.
- Filtro query builder (UX de tablecn: filter list y sort list) y estado en URL.

### Fase 3 — DSL definitiva y ecosistema
- Extraer y estabilizar la DSL fluida cuando haya 5–10 resources reales.
- Widgets (stats, charts), import/export CSV, multi-tenancy, i18n.
- CLI generador (`make:resource Order --generate` desde el schema del ORM).
- Sistema de plugins, custom pages, documentación y publicación npm.

## 7. Fuera de alcance (por ahora)
- Varios ORMs, GraphQL, live updates, SSR de las páginas del admin, UI server-driven tipo Livewire.

## 8. Decisiones
- ✅ ORM: Prisma 7.
- ✅ UI: paquete npm con tokens shadcn (registry opcional más adelante).
- ✅ BD del ejemplo: Postgres en Docker.
- ✅ Nombre: **fila-ts**; paquetes `@fila-ts/core`, `@fila-ts/nest`, `@fila-ts/react`. No usamos "Filament" como nombre de producto ni de paquete (es marca de otro proyecto); en la documentación sí decimos "inspirado en Filament" y le damos crédito.
- ✅ Protocolo admin v0 fijado en [`docs/protocol.md`](protocol.md) (WP1.0, 2026-12-04). Resumen de lo que cambia respecto a este plan: el endpoint de options es por **relación** (`options/:relation`, no `:field`) y resuelve también etiquetas (`?ids=`); la búsqueda viaja en Refine como el pseudo-campo `$search` (no `q`); no hay modo "sin paginar"; `getUser` es obligatorio y falla cerrado; `scope` se aplica a todas las operaciones, también a las escrituras y a las options del destino.
- ✅ Resource v0 = objetos planos (`defineResource`), aún sin DSL fluida. El `schema` zod es el record JSON (sus claves son el `select`), `input` es el payload de create y el de update se deriva sin defaults (`deriveUpdateSchema`). La forma de la DSL fluida se decide en Fase 3 con los patrones de 1.7.
- ❓ Supuesto: los proyectos host son monorepos (o publican un paquete compartido) para que Next y Nest importen los mismos resources.
