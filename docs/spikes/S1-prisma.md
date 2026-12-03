# Spike S1 · Prisma 7 para un CRUD genérico guiado por metadata

> Fecha: 2026-12-03. Hecho con un proyecto desechable (no se ha commiteado) contra **Postgres 17.12** en Docker.
> Versiones: `prisma` / `@prisma/client` / `@prisma/adapter-pg` / `@prisma/generator-helper` **7.10.1**, `pg` 8.23,
> TypeScript **6.0.3**, Node **26.14**, pnpm **12.25**, tsx 4.23. Generador `prisma-client` (el nuevo).
> Todos los snippets y resultados de este documento se han ejecutado. Lo que no se ha ejecutado se marca como *(sin verificar)*.

Schema de prueba: `User`, `Customer(name, email @unique, tags String[])`, `Product(name, price Decimal(10,2), active)`,
`Order(reference @unique, status OrderStatus, customerId → Customer, notes?, createdAt, updatedAt)`,
`OrderItem(@@id([orderId, productId]), qty)`.

## TL;DR

1. **El cliente `prisma-client` no expone suficiente metadata en runtime.** No existe `Prisma.dmmf` (es `undefined`).
   El `_runtimeDataModel` interno solo trae `name/kind/type/relationName` por campo: no incluye opcional, lista, id,
   unique, default, FKs ni valores de enum. → **Necesitamos un generador propio** (`@prisma/generator-helper`) que
   emita un `metadata.ts` desde el DMMF completo. Está verificado y funciona.
2. **Delegate dinámico:** `client[lowerFirst(Model)]` funciona en runtime. El cliente también expone las claves
   en PascalCase (`client.Order`), pero sin tipos, así que no hay que usarlas. En la librería se tipa con interfaces
   estructurales `PrismaClientLike` / `PrismaDelegateLike`; el `PrismaClient` del host (también el que pasa por
   `$extends`) y el `tx` de una transacción interactiva son asignables a ellas.
3. **Filtros:** todo lo pedido se traduce de forma directa y está verificado: `mode: 'insensitive'`, `in` y `notIn`,
   rangos, null, to-one con `is`, to-many con `some` (incluido con 2 saltos), `has` en listas escalares, AND/OR
   anidados y búsqueda multicampo con relaciones.
4. **Errores:** en Prisma 7 con driver adapter, **`P2002` ya no trae `meta.target`** (los campos). Solo trae el
   **nombre del constraint** en `meta.driverAdapterError.cause.constraint.index`. Para devolver 422 con el campo
   correcto, el generador emite un mapa `constraint → fields`. Not found = `P2025`.
5. **Config:** funciona `prisma.config.ts`, aunque `prisma init` ahora genera `prisma7.config.ts`. `migrate dev`
   **ya no ejecuta `generate`**. El cliente generado es TS fuente y sirve tanto en ESM como en CJS
   (`moduleFormat`, `importFileExtension`).

---

## 1. Metadata en runtime

### Lo que trae el cliente generado (APIs públicas, pero insuficientes)

| API | Pública | Qué da | ¿Basta? |
|---|---|---|---|
| `Prisma.ModelName` | ✅ | `{ User: 'User', … }` | Solo los nombres |
| `Prisma.<Model>ScalarFieldEnum` | ✅ | Nombres de los campos escalares | No |
| `import { OrderStatus } from './generated/prisma/enums'` | ✅ | Valores de cada enum (objeto `as const`) | Solo para los enums |
| `prisma.order.fields.<f>` (FieldRef) | ✅ | `name`, `typeName`, `isEnum`; `isList` sale `undefined`; no aparecen las relaciones | No |
| `Prisma.dmmf` | ❌ | **`undefined`** con `prisma-client` | — |
| `prisma._runtimeDataModel` / `_engineConfig.runtimeDataModel` | ❌ interno | `{name, kind, type, relationName}` por campo, `dbName` | No (no trae required, list, id, unique, default ni FKs) |
| `prisma._engineConfig.inlineSchema` + `@prisma/internals.getDMMF()` | ❌ interno | DMMF completo (17 ms) | Funciona, pero ver la nota |

`getDMMF` a partir de `inlineSchema` funciona, pero depende de dos internos: `_engineConfig`, y `@prisma/internals`,
que ocupa 3 MB, arrastra `@prisma/engines` y sus `.d.ts` rompen `tsc` sin `skipLibCheck` (`fp-ts`, `execa`,
`jest`…). **Lo descartamos.**

### Recomendado: generador propio (API de generadores, documentada y estable)

```prisma
generator client {
  provider     = "prisma-client"
  output       = "../src/generated/prisma"
  moduleFormat = "esm"            // o "cjs"
}
generator fila {
  provider = "tsx ./generator/fila-generator.ts"   // en el producto: un bin de @fila-ts/nest, p. ej. "fila-ts-prisma"
  output   = "../src/generated/fila"
}
```

```ts
// generator/fila-generator.ts (verificado: "✔ Generated fila-ts metadata to ./src/generated/fila in 2ms")
import helper from "@prisma/generator-helper"; // CJS-only: `import { generatorHandler }` FALLA en ESM
const { generatorHandler } = helper;

generatorHandler({
  onManifest: () => ({ prettyName: "fila-ts metadata", defaultOutput: "../src/generated/fila", requiresGenerators: ["prisma-client"] }),
  async onGenerate({ dmmf, generator, datasources }) {
    const models = Object.fromEntries(dmmf.datamodel.models.map((m) => [m.name, {
      name: m.name, dbName: m.dbName,
      primaryKey: m.primaryKey?.fields ?? null,       // @@id compuesto: ["orderId","productId"]
      uniqueFields: m.uniqueFields,                   // @@unique compuestos
      fields: m.fields.map((f) => ({
        name: f.name, kind: f.kind /* scalar|enum|object|unsupported */, type: f.type,
        isList: f.isList, isRequired: f.isRequired, isId: f.isId, isUnique: f.isUnique,
        isReadOnly: f.isReadOnly /* true en FKs escalares */, isUpdatedAt: f.isUpdatedAt ?? false,
        hasDefaultValue: f.hasDefaultValue, default: f.default ?? null, nativeType: f.nativeType ?? null,
        relationName: f.relationName ?? null, relationFromFields: f.relationFromFields ?? null,
        relationToFields: f.relationToFields ?? null, relationOnDelete: f.relationOnDelete ?? null,
        documentation: f.documentation ?? null,      // los `///` del schema → hints para el DSL
      })),
    }]));
    const enums = Object.fromEntries(dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    const constraints = /* ver §5 */ {};
    // escribe `export const filaMetadata = {...} as const` en `${generator.output.value}/metadata.ts`
  },
});
```

Valores reales que emite (verificados):

```
Customer.id default:     {"name":"cuid","args":[1]}
Product.id default:      {"name":"autoincrement","args":[]}
Product.price:           type "Decimal", nativeType ["Decimal",["10","2"]]
Product.active default:  true            Order.status default: "pending"
Order.createdAt default: {"name":"now","args":[]}
Order.customerId:        isReadOnly: true   (FK escalar)
Order.customer:          kind "object", type "Customer", isList false, relationFromFields ["customerId"], relationToFields ["id"]
Customer.orders:         kind "object", isList true, relationFromFields [] (lado inverso)
Customer.tags isList:    true             Order.notes isRequired: false
OrderItem.primaryKey:    ["orderId","productId"]
```

Cómo derivar la cardinalidad: `isList` indica to-many. Si `relationFromFields.length > 0`, el modelo es el dueño de
la FK (belongsTo). To-one inverso = `!isList && relationFromFields.length === 0`.

Notas:
- `@prisma/generator-helper` solo publica CJS. Desde ESM hay que importarlo por defecto (`import helper from …`).
- Un generador que es un comando (`provider = "tsx …"`) funciona. Para el paquete, lo natural es un bin
  (`provider = "fila-ts-prisma"`), como hacen los generadores de la comunidad *(no verificado como bin publicado)*.
- En el DMMF, los tipos (`@prisma/dmmf`) son públicos. `@prisma/generator-helper` re-exporta `DMMF` como deprecated
  y recomienda importar `@prisma/dmmf` directamente.

## 2. Delegate dinámico y tipado en la librería

En runtime el cliente tiene `user, customer, product, order, orderItem` y además `User, Customer, …` (PascalCase,
sin tipos). Cada delegate expone `findUnique(OrThrow)`, `findFirst(OrThrow)`, `findMany`, `create(Many(AndReturn))`,
`update(Many(AndReturn))`, `upsert`, `delete(Many)`, `groupBy`, `count`, `aggregate` y `fields`.

```ts
// packages/nest/src/prisma/types.ts — sin importar nada del cliente del host
export interface PrismaDelegateLike {
  findMany(args?: any): PromiseLike<any[]>;
  findFirst(args?: any): PromiseLike<any | null>;
  findUnique(args: any): PromiseLike<any | null>;
  findUniqueOrThrow(args: any): PromiseLike<any>;
  count(args?: any): PromiseLike<number>;
  create(args: any): PromiseLike<any>;
  update(args: any): PromiseLike<any>;
  delete(args: any): PromiseLike<any>;
  deleteMany(args?: any): PromiseLike<{ count: number }>;
}
export interface PrismaClientLike {
  $transaction<P extends PromiseLike<any>[]>(arg: [...P]): Promise<{ [K in keyof P]: Awaited<P[K]> }>;
  $transaction<R>(fn: (tx: any) => Promise<R>, options?: any): Promise<R>;
}
export function delegateOf(client: PrismaClientLike, model: string): PrismaDelegateLike {
  const d = (client as any)[model.charAt(0).toLowerCase() + model.slice(1)]; // "OrderItem" → "orderItem"
  if (!d || typeof d.findMany !== "function") throw new Error(`Unknown Prisma model: ${model}`);
  return d;
}
```

Verificado con `tsc` (TS 6.0.3, strict, exit 0):

```ts
const a: PrismaClientLike = prisma;                                 // ✅ cliente concreto
const b: PrismaClientLike = prisma.$extends({ query: { $allModels: { findMany: ({ args, query }) => query(args) } } }); // ✅
const d: PrismaDelegateLike = prisma.order;                         // ✅
await client.$transaction(async (tx) => delegateOf(tx, "Customer").count()); // ✅ también en runtime
const [rows, total] = await client.$transaction([dd.findMany({ take: 1 }), dd.count()]); // total: number
// Tipado opcional para el host (generics sobre su cliente):
type ModelKey<C> = { [K in keyof C]: K extends `$${string}` | `_${string}` ? never
  : C[K] extends { findMany: (...a: any) => any } ? K : never }[keyof C] & string;  // "user" | … | "orderItem"
type OrderWhere = NonNullable<Parameters<typeof prisma.order.findMany>[0]>["where"];
```

**Recomendación:** dentro de `@fila-ts/nest` el código trabaja con `any` en los args y aplica la seguridad en nuestro
compilador, usando la whitelist y la metadata del generador. El tipado fuerte se reserva para la API pública que ve
el host: los hooks y el `scope` reciben `Prisma.OrderWhereInput` mediante generics que el host instancia
(`defineResourceServer<typeof prisma, 'order'>`). Las queries dinámicas no se pueden tipar con los tipos generados de
forma útil, y tampoco vale la pena intentarlo.

## 3. Filtros (CrudFilters → `where`)

Se ha verificado con un compilador mínimo: valida contra la whitelist, resuelve cada path con la metadata y envuelve
los saltos de relación (to-one → `{ is }`, to-many → `{ some }`). Resultados reales con el seed (5 orders):

| Caso | `where` generado | Resultado |
|---|---|---|
| contains (ci) | `{"reference":{"contains":"ord-00","mode":"insensitive"}}` | ORD-001…ord-005 ✅ |
| startsWith + endsWith | `{"startsWith":"ORD","mode":"insensitive"}` y `{"endsWith":"5",…}` | ord-005 ✅ |
| eq (ci) en string | `{"equals":"ORD-005","mode":"insensitive"}` | ord-005 ✅ |
| in / notIn (enum) | `{"status":{"in":["paid","shipped"]}}` / `{"notIn":…}` | ✅ |
| between | `{"createdAt":{"gte":…,"lte":…}}` (acepta `Date` o ISO completo) | ✅ |
| null / not null | `{"notes":{"equals":null}}` / `{"notes":{"not":null}}` | ✅ |
| to-one | `{"customer":{"is":{"name":{"contains":"ALICE","mode":"insensitive"}}}}` | ✅ |
| to-many, 2 saltos | `{"items":{"some":{"product":{"is":{"name":{"startsWith":"mo",…}}}}}}` | ✅ |
| lista escalar | `{"customer":{"is":{"tags":{"has":"vip"}}}}` | ✅ |
| and/or anidados | `{"OR":[{status eq pending},{"AND":[{status eq paid},{customer.is.email endsWith}]}]}` | ✅ |
| búsqueda multicampo | `{"OR":[{reference contains},{notes contains},{customer:{is:{name contains}}},{customer:{is:{email contains}}}]}` | ✅ |

```ts
// Núcleo del compilador (verificado)
function wrap(hops: { field: DmmfField }[], cond: object) {
  let acc: any = cond;
  for (let i = hops.length - 1; i >= 0; i--) {
    const f = hops[i].field;
    acc = i === hops.length - 1 ? { [f.name]: acc } : { [f.name]: f.isList ? { some: acc } : { is: acc } };
  }
  return acc;
}
// operadores: eq→equals(+mode si String), ne→not:{equals,mode}, lt/lte/gt/gte, in→in, nin→notIn,
// contains/ncontains/startswith/endswith (+mode), between→{gte,lte}, null→{equals:null}, nnull→{not:null}, has (listas)
```

SQL generado (Prisma 7 usa el query compiler en TS/wasm, sin motor Rust):
- to-one → `LEFT JOIN "Customer" … AND ("j0"."id" IS NOT NULL)`
- to-many → `EXISTS(SELECT … FROM "OrderItem" …)`, así que **no duplica filas** y el `count` es correcto sin `distinct`.
- `contains` + `insensitive` → `ILIKE '%'||$1||'%'`. No usa índices B-tree. Si las tablas son grandes, hace falta `pg_trgm` (GIN).

Comportamientos de Prisma que el compilador debe prevenir (todos lanzan `PrismaClientValidationError`):
- `mode` solo existe en campos `String`. **En un enum da error** (`Unknown argument 'mode'`). Hay que decidir el `mode` según el tipo.
- DateTime solo acepta `Date` o ISO-8601 completo. **`"2026-11-01"` falla** (`premature end of input`), así que hay que coercer las fechas sin hora.
- Int no acepta `"1"`. Decimal acepta `"20.00"` y rechaza `"abc"`. Hay que coercer por tipo con la metadata, idealmente con zod.
- Un valor de enum inválido falla, así que lo validamos antes (`enums[type]`).
- `in: []` devuelve `[]`, no da error.
- El atajo to-one sin `is` (`customer: { name: … }`) también funciona, pero emitimos siempre `is` para ser explícitos.

## 4. Orden y paginación

```ts
orderBy: [{ customer: { name: "asc" } }, { createdAt: "desc" }]
// → Alice/ORD-002 | Alice/ORD-001 | Bob/ORD-003 | carol/ord-005 | carol/ORD-004   ✅ (LEFT JOIN "orderby_1")
orderBy: { orders: { _count: "desc" } }               // ✅ ordenar por número de hijos (to-many)
orderBy: { notes: { sort: "asc", nulls: "last" } }    // ✅ control de nulls
```
- No se puede ordenar por un campo escalar a través de una relación to-many. El compilador lo rechaza (`Cannot sort by to-many path items.qty`).
- Añadir siempre un desempate por PK (`{ id: 'asc' }`) para que la paginación con offset sea estable.

```ts
const [data, total] = await prisma.$transaction([
  d.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * perPage, take: perPage }),
  d.count({ where }),
]); // page=2, perPage=2 → total=4, data=ORD-002,ORD-001 ✅
```
`$transaction([...])` envía las dos queries en `BEGIN … COMMIT` (verificado en el log SQL). `count` se compila a
`SELECT COUNT(*) FROM (SELECT id … WHERE …) sub`.

## 5. Errores

Todos los errores conocidos son `PrismaClientKnownRequestError` (`name` con ese mismo valor, `code`, `meta` y
`clientVersion`). Los de validación son `PrismaClientValidationError`, sin `code` ni `meta`. `instanceof` funciona
tanto con `Prisma.PrismaClientKnownRequestError` del cliente generado como con la clase de
`@prisma/client/runtime/client`, siempre que haya una sola copia instalada.

| Caso | code | `meta` (real) |
|---|---|---|
| create o update con valor unique duplicado | **P2002** | `{"modelName":"Customer","driverAdapterError":{"name":"DriverAdapterError","cause":{"originalCode":"23505","kind":"UniqueConstraintViolation","constraint":{"index":"Customer_email_key"},"table":"Customer",…}}}` |
| PK compuesta duplicada | P2002 | `…constraint.index: "OrderItem_pkey"` |
| `update` o `delete` de un registro inexistente | **P2025** | `{"modelName":"Customer","operation":"an update"}` / `"a delete"` |
| `findUniqueOrThrow` sin resultado | P2025 | `{"modelName":"Customer","operation":"a query"}` |
| `findUnique` sin resultado | — | devuelve `null` |
| FK: borrar un padre con hijos | **P2003** | `…constraint.index: "Order_customerId_fkey"` (el constraint **de la tabla hija**) |
| FK: `customerId` inexistente en create | P2003 | `…constraint.index: "Order_customerId_fkey"` |
| `connect` a un registro inexistente | P2025 | `{"model":"Customer","relation":"CustomerToOrder","operation":"a nested connect",…}` |

⚠️ **No hay `meta.target`**: el error no trae la lista de campos, solo el nombre del constraint. El generador emite
`constraints` a partir de `dmmf.datamodel.indexes`. Usa `dbName` si el schema tiene `map:`. Si no lo tiene, aplica
la convención de Prisma: `{table}_pkey`, `{table}_{cols}_key` y `{table}_{cols}_fkey`, con `table = dbName ?? model`
y `cols` = nombres de columna en BD.

```ts
// Mapper verificado (duck typing para no depender de la clase del host)
export function mapPrismaError(e: any) {
  if (e?.name === "PrismaClientValidationError") return { status: 400, body: { message: "Invalid query" } };
  if (e?.name !== "PrismaClientKnownRequestError") return null;
  const idx = e.meta?.driverAdapterError?.cause?.constraint?.index;
  const c = idx ? metadata.constraints[idx] : undefined;
  switch (e.code) {
    case "P2002": return { status: 422, body: { message: "Unique constraint failed",
      errors: Object.fromEntries((c?.fields ?? ["_form"]).map((f) => [f, ["has already been taken"]])) } };
    case "P2003": return { status: 409, body: { message: "Related record constraint failed" } };
    case "P2025": return { status: 404, body: { message: `${e.meta?.modelName ?? "Record"} not found` } };
  }
  return null;
}
// → {"status":422,"body":{"errors":{"email":["has already been taken"]}}}
// → {"status":422,"body":{"errors":{"reference":["has already been taken"]}}}
// → {"status":404,"body":{"message":"Customer not found"}}
```

- En P2003, que sea un create/update con FK mala o un delete de un padre con hijos depende de la operación:
  se distingue por `meta.modelName` frente al modelo dueño del constraint (en el delete es `Customer`, mientras el
  constraint es de `Order`). En el delete conviene responder 409 "record in use" y no un error de campo.
- **Nunca reenviar `e.message` al cliente.** Incluso con `errorFormat: "minimal"`, los errores de validación listan
  todos los campos del `WhereInput`, y con el formato por defecto incluyen un extracto del código fuente del servidor.

## 6. Configuración, módulos e integración en la librería

```ts
// prisma.config.ts — verificado: "Loaded Prisma config from prisma.config.ts."
import "dotenv/config";                       // Prisma 7 NO carga .env automáticamente
import { defineConfig } from "prisma/config";
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  datasource: { url: process.env["DATABASE_URL"] },   // la URL ya no va en el schema
});
```
```ts
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.ts";
export const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
```

- **Output:** `prisma-client` genera **TS fuente** (`client.ts`, `browser.ts`, `enums.ts`, `models/*.ts`,
  `internal/*`) en la ruta de `output`, que es obligatoria. No va a `node_modules`. Se compila junto con la app del
  host y hay que ignorarlo en git y en el lint (los ficheros ya llevan `@ts-nocheck` y `biome-ignore-all`).
- **ESM** (`moduleFormat = "esm"`, por defecto): los imports internos usan la extensión `.ts`, así que hace falta
  `allowImportingTsExtensions` (con `noEmit`), o `rewriteRelativeImportExtensions: true` al emitir con `tsc`. Las dos
  opciones están verificadas. `tsx` y Node 26 (type stripping nativo) lo ejecutan directamente.
- **CJS** (`moduleFormat = "cjs"` + `importFileExtension = ""`): imports sin extensión. Verificado con
  `tsc` (`module: nodenext`, paquete `"type": "commonjs"`) → `require("./generated/prisma/client")` →
  `node dist/main.js` OK. En TS 6, `moduleResolution: node10` está deprecado (error TS5107), así que hay que usar `nodenext`.
  La elección entre ESM y CJS la cierra el spike S2.
- **Librería que no conoce el schema:** `@fila-ts/nest` **no importa el cliente generado**. Recibe:
  ```ts
  FilaModule.forRoot({
    prisma: PrismaService /* token o instancia: PrismaClientLike */,
    metadata: filaMetadata, /* emitido por el generador de fila-ts en el host */
    resources: [...],
  })
  ```
  Dependencias de `@fila-ts/nest`: `@prisma/client` solo como `peerDependency` y solo si usamos
  `@prisma/client/runtime/client` (p. ej. para `Decimal`). Con duck typing en los errores ni siquiera hace falta.
  El generador va en un subpath o bin (`@fila-ts/nest/prisma-generator`) con
  `@prisma/generator-helper@7.10.x` como dependencia. Ese paquete es pequeño: 92 KB, frente a 3 MB de `internals`.
- `migrate dev` **ya no ejecuta `generate`** (después de la migración no existía el cliente). Los scripts del
  ejemplo deben hacer `prisma migrate dev && prisma generate`. `generate` ejecuta todos los generadores del schema,
  incluido el nuestro.
- pnpm 12 bloquea los build scripts: hay que añadir `allowBuilds: { '@prisma/engines': true, prisma: true }` en
  `pnpm-workspace.yaml` (`pnpm approve-builds @prisma/engines prisma`).

## 7. Sorpresas y limitaciones

- **`Decimal`** llega como `Decimal.js` y se serializa con `JSON.stringify` como **string sin escala**
  (`49.90` → `"49.9"`). El protocolo debe definir Decimal como string; el formateo, si hace falta, va en la UI.
  `BigInt` no se serializa con JSON *(conocido, sin verificar aquí)*: el serializador de respuestas debe convertirlo.
- `include` y `select` de relaciones hacen **una query por relación** (`WHERE id IN (…)`), no un JOIN. Es aceptable
  para tablas paginadas.
- El orden de los strings depende de la collation de la BD (`en_US.utf8` en la imagen `postgres:17`): "carol cruz"
  va después de "Bob Brown", es decir, no separa mayúsculas y minúsculas como haría `C`.
- `prisma init` en 7.10 genera **`prisma7.config.ts`** e instala "skills" de agentes (`.claude/skills`, `.agents/skills`,
  `skills-lock.json`) descargados de GitHub. **No usar `prisma init` en el monorepo.** Los ficheros se escriben a mano.
- El preinstall de `prisma` avisa *"Prisma only supports Node.js 20.19+, 22.12+, 24.0+"* en **Node 26**. Todo
  funcionó, pero oficialmente Node 26 no está soportado.
- El CLI muestra un aviso de actualización hacia `latest` (8.0 RC). Se desactiva con `PRISMA_HIDE_UPDATE_MESSAGE=1` en los scripts.
- La API de FieldRef (`prisma.order.fields`) es pública, pero no sirve para metadata (`isList` sale `undefined` y no incluye relaciones).

## 8. Recomendación para `packages/nest/src/{prisma,query}`

```
packages/nest/src/
  prisma/
    types.ts            PrismaClientLike, PrismaDelegateLike, delegateOf()          (§2)
    metadata.ts         tipos FilaMetadata (models/fields/enums/constraints) + helpers:
                        getModel, getField, resolvePath(model, "customer.name") → hops, isToMany, pkOf
    errors.ts           mapPrismaError() con duck typing → HttpException con formato Refine (§5)
    serialize.ts        Decimal → string, BigInt → string, Date → ISO
  query/
    compile-filters.ts  CrudFilters → where (whitelist + operador por tipo + coerción vía metadata) (§3)
    compile-search.ts   término → OR de contains/insensitive sobre los campos searchable (incl. relaciones)
    compile-sort.ts     sorters → orderBy[] (+ desempate por PK; rechaza paths to-many)
    paginate.ts         $transaction([findMany, count])
  generator/            bin "fila-ts-prisma" (subpath export) → emite metadata.ts en el host
```

- El compilador es **puro** (entrada: filtros + metadata + whitelist; salida: objeto `where`). Se testea con vitest
  sin BD y además tiene una suite de integración contra Postgres, como en este spike.
- La whitelist sale del resource (`searchable`, `sortable`, `filters`). La metadata solo resuelve tipos y relaciones;
  **nunca autoriza nada por sí misma**.
- La coerción de valores es por tipo de campo: String (añade `mode`), Int/Float (`Number`, rechaza `NaN`), Decimal
  (string validado), DateTime (date-only → `Date` UTC; o `between` [inicio del día, fin del día]), Boolean
  (`"true"`/`"false"`), Enum (valor de la lista).
- El `scope` del host (equivalente a `getEloquentQuery`) se combina como `{ AND: [scopeWhere, compiled] }`.
- Encapsular todo lo de Prisma en `prisma/`, para que una migración a Prisma 8 sea local (WORKPLAN §1).

## 9. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| El host olvida ejecutar `prisma generate`, o la metadata queda desfasada respecto al cliente | Whitelist o relaciones erróneas | Comprobación al arrancar: comparar `metadata.models` con las claves del delegate (y con `Prisma.ModelName`, que el host puede pasar) y fallar en el arranque si no coinciden |
| Nombre de constraint calculado por convención (sin `map:`) mal en casos límite (nombres > 63 caracteres que Postgres trunca, `@map` raros) | P2002 sin campo → error genérico `_form` | Fallback a `_form`. Test de que todos los `@unique` del ejemplo se mapean. Documentar que con `map:` funciona siempre |
| `@prisma/generator-helper` y el formato DMMF son públicos pero cambian entre majors (Prisma 8 RC ya publicado) | Hay que adaptar el generador | Aislado en `generator/`. Fijar 7.10.x. Spike de Prisma 8 cuando salga estable |
| Node 26 no figura como soportado por Prisma 7 | Posibles fallos sutiles | Hoy funciona. Si aparece algo, CI con Node 24 LTS |
| `contains` + `insensitive` hace un escaneo secuencial | Búsqueda lenta en tablas grandes | Documentar `pg_trgm` + índices GIN. Limitar los campos searchable |
| `mode: 'insensitive'` en String con `@db.Uuid` *(sin verificar)* | Posible error SQL al buscar por id | Excluir de `mode` y de `contains` los campos con `nativeType` Uuid |
| Mensajes de error de Prisma que filtran el schema o el código | Fuga de información | Mapper propio. Nunca reenviar `e.message` |
