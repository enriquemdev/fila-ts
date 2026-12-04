# Revisión WP1.1 · Generador Prisma + query compiler

Rama `wp/1.1-query-compiler` (head `a8d9d12`, 7 commits) contra `main` (`7e2c082`). Revisión adversarial
de seguridad y de corrección, centrada en lo que los tests no cubren. Fecha: 2026-12-04.

**Veredicto: merge tras arreglar B1.** El compiler es sólido. Ningún campo, path, operador u objeto
del cliente sale de la whitelist, y la semántica de §5–§6 está verificada contra Postgres de verdad. El
único bloqueante es que el `scope` falla abierto ante valores que Prisma ignora en silencio. Los I1–I7 son
pequeños y conviene cerrarlos en esta WP: el 2, el 3 y el 4 son de este código. Los demás pueden ir
en WP1.2, pero antes de que esta mergee.

## 1. Verificación ejecutada

- `pnpm i --frozen-lockfile`, build de `core` y `nest`.
- `pnpm test` de `packages/nest`: 232/232.
- `pnpm test:e2e` de `packages/nest` con `TEST_DATABASE_URL=…/fila_test_wp11r`: 47/47 (schema
  `fila_nest_it`).
- **Fuzz parse → compile** (test temporal, no commiteado): 600 000 queries aleatorias sobre `people`,
  `teams` y `tickets`, con operadores, campos (`__proto__`, inexistentes) y valores hostiles
  (límites, `-0`, `1e21`, NUL, exponentes, offsets que cruzan `MIN_DATE`/`MAX_DATE`, 9 dígitos de
  fracción…). De ellas, ~19 000 pasan el parser. La invariante "si `parseListQuery` acepta, el
  compiler no lanza" se rompe en un solo caso (I2); quitado ese valor, 19 095/19 095 compilan.
- **Spec de ataque temporal** contra Postgres (`fila_test_wp11r`, no commiteado). Para tener columnas
  `@db.Uuid`, `@db.VarChar(3)` y `@db.Timestamptz(6)` se añadió un modelo `Gadget` a `extra.prisma` y
  se revirtió después. Resultados en B1, I1, I3, I4 e I5.
- **Generador en un schema de prueba** con `@map`, `@@map`, `@unique(map:)`, `@@unique` compuesto (con y
  sin `map:`), `@@id` compuesto, `@relation(map:)`, enum con `@map` y nombres de más de 63 bytes. Se
  comparó la salida con `prisma migrate diff --script`: ver §3.
- Colación de la BD de test (`en_US.utf8`): `ILIKE` y `LOWER(…) IN` coinciden en `É/é`, `ẞ/ß` e `İ/i`,
  y los dos fallan igual en `Σ/ς`. `eq` e `in` tienen la misma semántica insensible.

No se tocaron `fila_dev`, `fila_test` ni las BDs de otras lanes. El suite de `packages/nest` solo
hace `DROP SCHEMA fila_nest_it` en la BD que se le pasa.

## 2. Hallazgos

### B1 · blocker — El `scope` falla abierto: un `undefined` dentro del where o un scope que no es un objeto plano quitan la restricción

- **Dónde**:
  - [compile.ts:129-133](../../packages/nest/src/query/compile.ts) (`list` → `and([scope, where])`);
  - [compile.ts:181](../../packages/nest/src/query/compile.ts) (`andWhere`), que el README recomienda para
    "scope + `{ id }`";
  - [compile.ts:522-535](../../packages/nest/src/query/compile.ts): `and()` descarta las partes sin
    claves enumerables propias.
- **Escenarios** (ejecutados):
  - Prisma 7 ignora las claves con valor `undefined` en un `where`. Con dos clientes en la tabla,
    `compiler.list(q, { scope: { id: undefined } })` y `{ AND: [{ email: { equals: undefined } }] }`
    devuelven `count` = 2, es decir, todos. El caso real es
    `scope: ({ user }) => ({ tenantId: user.tenantId })` con un usuario sin `tenantId` (claim ausente,
    usuario de servicio, typo en el nombre): **lectura cruzada de todos los tenants**, y en WP1.2 también
    update y delete.
  - `andWhere(Promise.resolve({ tenantId: 1 }), { id: 1 })` → `{"id":1}`. El scope desaparece porque
    `Object.keys(promise)` está vacío. Pasa lo mismo con cualquier instancia cuyas claves no sean
    enumerables. Basta un `async scope` o un `await` olvidado en WP1.2 para que el scope se descarte
    **sin error**.
- **Por qué es B**: el compiler es el único punto que aplica el `scope` a todas las operaciones (§11.2), y
  el resto del protocolo falla cerrado (`getUser`). Prisma convierte el error típico del host en acceso
  total, sin ningún síntoma.
- **Arreglo** (unas 20 líneas):
  - `assertScope(where)` recorre el scope en profundidad (los límites ya existen):
    - exige objetos planos (prototipo `Object.prototype` o `null`) y arrays;
    - rechaza cualquier valor `undefined`, función, `Promise` o símbolo;
    - lanza `QueryCompileError("scope contains undefined at tenantId")` → 500, fallando cerrado.
  - Se llama desde `list()` y `andWhere()`. Los `Date`, `Decimal` y `bigint` que una hoja puede llevar
    se permiten.
  - Documentar en el README la preview `strictUndefinedChecks` de Prisma como defensa adicional del host.
  - Tests: unitarios con `{ x: undefined }`, `{ AND: [{ x: undefined }] }`, una `Promise` y una clase; y
    uno de integración que demuestre que, sin el arreglo, `count` devolvería todo.

### I1 · important — `andWhere(scope, { id })` no sirve para `update`/`delete`, aunque el README lo propone

- **Dónde**: [README.md:69](../../packages/nest/README.md) ("e.g. scope + `{ id }`") y
  [compile.ts:181](../../packages/nest/src/query/compile.ts).
- **Escenario** (ejecutado):
  - `prisma.customer.update({ where: andWhere(scope, { id }), data })` →
    `PrismaClientValidationError: Argument where of type CustomerWhereUniqueInput needs at least one…`,
    que el mapeo de errores convierte en 500;
  - `where: { id, AND: [scope] }` funciona, y fuera del scope da P2025 → 404, que es justo lo que pide
    §11.2.
- **Arreglo**:
  - Exportar `uniqueWhere(idField, id, scope?) → { [id]: id, AND: [scope] }`, que pasa también por
    `assertScope` (B1).
  - Corregir el README: `andWhere` para `findFirst`/`count`, `uniqueWhere` para
    `update`/`delete`/`findUnique`.
  - Test de integración: update y delete fuera del scope → P2025 → 404.

### I2 · important — Un string con caracteres fuera del BMP pasa el parser y hace lanzar al compiler → 500

- **Dónde**: [compile.ts:550-551](../../packages/nest/src/query/compile.ts) (`value.length > MAX_STRING_LENGTH`).
  - En zod 4.6, `z.string().max(255)` cuenta **code points**: `'😀'.repeat(128)` tiene `.length` 256 y
    `'😀'.repeat(200)` pasa `protocolString()`.
  - El compiler cuenta unidades UTF-16.
- **Escenario** (encontrado por el fuzz): `GET /people?search=😀…(128)`, o un filtro `contains`/`eq` con
  ese valor → `parseListQuery` ok → `QueryCompileError: Invalid string value for name` → 500.
  - Lo puede provocar cualquier cliente con texto CJK de los planos suplementarios, emojis o símbolos
    matemáticos.
  - No es una fuga (la respuesta es un 500 genérico), pero rompe la invariante que documenta
    `QueryCompileError` y llena el log de "bugs".
- **Arreglo**: que `checkString` use el mismo predicado que el parser (`protocolString().safeParse`), en
  vez de reimplementarlo. Añadir el caso a la tabla de ataques. Conviene también que protocol.md §7 diga
  "caracteres (code points)".

### I3 · important — Un `String` con tipo nativo no textual (`@db.Uuid`, `@db.Inet`…) arranca bien y falla en runtime con 500

- **Dónde**: [compile.ts:211](../../packages/nest/src/query/compile.ts) (`resolvePaths` no mira `nativeType`)
  y `reconcile` en core ([whitelist.ts](../../packages/core/src/resource/whitelist.ts)), que tipa todo
  `String` como `string`.
- **Escenario** (ejecutado): un modelo con `serial String @db.Uuid`, un filtro `text` sobre `serial` y
  `search: ['serial']`. `deriveWhitelist` y `createListQueryCompiler` lo aceptan, y luego:

  | Petición | Error de Prisma | Respuesta |
  |---|---|---|
  | `eq` | P2039, `operator does not exist: uuid ~~* unknown` | 500 |
  | `in` | P2039, `function lower(uuid) does not exist` | 500 |
  | `contains` y `search` | `PrismaClientValidationError: Unknown argument contains` | 500 |

  protocol.md §3 exige lo contrario: "cualquier inconsistencia entre el resource y la base de datos es
  un error de arranque, no un 500 en runtime". Una columna uuid que no es PK ni FK (`externalId`,
  `publicId`) es normal en un esquema real.
- **Arreglo**:
  - En `resolvePaths`, aceptar `string` solo con `nativeType` ausente o `Text`/`VarChar`/`Char`/`Citext`;
    cualquier otro lanza al arrancar, diciendo que se use el tipo `id` (un codec `uuidId()`) o que se
    quite el filtro o la búsqueda.
  - Ídem para `@db.Time`/`@db.Timetz` en campos `datetime`, donde los días de §5.3 no tienen sentido.
  - Lo ideal es moverlo también a `deriveWhitelist`, para que el cliente no ofrezca esos operadores.

### I4 · important — Un `select` de una whitelist derivada sin metadata puede filtrar una relación to-many entera

- **Dónde**: [compile.ts:166-168](../../packages/nest/src/query/compile.ts). `compileSelect` copia
  `whitelist.select` sin cruzarlo con la metadata. El compiler sí la recibe, y la usa para validar
  `fields`, pero no para `select`.
- **Escenario** (ejecutado):
  - Un resource sobre `Customer` cuyo `schema` incluye `orders: z.array(z.any())`.
  - `deriveWhitelist(r, metadata)` lo rechaza ("orders is a relation").
  - Pero `createListQueryCompiler(deriveWhitelist(r), metadata)`, con la whitelist derivada sin
    metadata, compila `select: { …, orders: true }` y Prisma devuelve **todos los pedidos con todas sus
    columnas** (`notes: "internal secret note"`). Lo mismo pasaría con `_count` o con una clave de
    `relation.select` que fuese una relación del destino.
  - El serializer lo reenvía, porque `pick` copia la clave y `deep` la convierte.
  - WP1.2 siempre deriva con metadata, así que hoy no es explotable. Pero el README vende el compiler
    como "defense in depth" y `compileListQuery`/`createListQueryCompiler` son API pública.
- **Arreglo**:
  - En `createListQueryCompiler`, comprobar que cada clave de `whitelist.select` y de cada
    `relation.select` es un campo `scalar`/`enum` del modelo (o del destino) según la metadata, y lanzar
    si no.
  - `compileSelect(whitelist)` sin metadata debería dejar de exportarse, o recibirla.

### I5 · important — Errores de datos de Prisma que no son P2002/P2003/P2025 acaban en 500

- **Dónde**: [errors.ts:80-81](../../packages/nest/src/prisma/errors.ts).
- **Escenario** (ejecutado, Prisma 7.10 + adapter-pg):

  | Petición | Código | `driverAdapterError.cause.kind` | Respuesta |
  |---|---|---|---|
  | Escribir `'abcd'` en `@db.VarChar(3)` | P2000 | `LengthMismatch` | 500 |
  | `price: '123456789012'` en `Decimal(10,2)` | P2020 | `ValueOutOfRange` | 500 |
  | `'not-a-uuid'` en `@db.Uuid` | P2007 | `InvalidInputValue` | 500 |

  - Son cuerpos que el schema zod del host no acotó bien: no son bugs del servidor.
  - §2/§9 piden 422 para un cuerpo inválido.
  - El adapter no informa de la columna en P2000 ("Column: (not available)").
- **Arreglo**: P2000, P2007, P2011 (NOT NULL), P2020 → 422 `validation`, con
  `{ _form: ['A value is too long or out of range for the database'] }` (genérico, sin mensaje de
  Prisma). P2034 (conflicto de serialización o deadlock) → 409. El resto sigue en 500. Añadirlos al
  `errors.e2e-spec.ts` con errores reales.

### I6 · important — Los tests de integración no ejercitan el schema que más riesgo tiene

Lo que hoy **solo** se afirma con mocks o tablas de formas, y no contra Postgres:

- **Generador**:
  - `@map`, `@@map`, `@@id` compuesto, `@unique(map:)` y `@relation(map:)` solo se prueban con un DMMF
    escrito a mano (`dmmf-metadata.test.ts`). Yo lo verifiqué a mano (§3).
  - El fixture `extra.prisma` debería incluir al menos un `@map`, un `@@map` y un `@@unique(map:)`,
    comprobando P2002 con esos nombres.
- **Scope**:
  - En integración solo hay un scope trivial (`{ customerId }` + search).
  - Falta un scope relacional (`{ customer: { is: { email: … } } }`) combinado con un grupo `or`, `ne` y
    `getMany`. Es justo donde un error de precedencia AND/OR abriría datos.
  - El caso de B1 y el `uniqueWhere` de I1, contra la BD.
- **Ids**: `uuidId()`/`stringId()` en filtros, `in` y `getMany`. No hay ningún modelo con PK uuid.
- **Otros sin integración**:
  - `between` con un extremo abierto (fechas y números);
  - `nin` a través de una relación opcional;
  - `DateTime @db.Timestamptz` (yo lo probé: `eq` de un día funciona);
  - serializer de `Bytes`/`Json`/listas.
- **Arreglo**: ampliar `extra.prisma` con un modelo `@@map` con PK uuid, `@map` y `@@unique(map:)`, y
  añadir esos casos. Cuesta poco y cubre lo que WP1.2 va a usar.

### I7 · important — API para WP1.2: faltan las piezas de `options/:relation` y el mapeo de errores de arranque

No son errores de esta WP, pero WP1.2 los necesitará y conviene fijarlos aquí, donde está el
conocimiento de Prisma:

- **`options/:relation`** (§10.4) hoy obliga a WP1.2 a montar a mano el `where`
  (`compileSearchWhere` + `id in` + scope del destino), el `orderBy` (`titleAttribute asc, id asc`), el
  `select` (`{ id, [title]: true }`), el `take` (`MAX_OPTIONS`) y el label (`String(title)`, con un
  `titleAttribute` nullable que daría `"null"`).
  - Propuesta: `compileOptionsQuery(relation, { search? | ids? }, targetScope)` →
    `{ where, orderBy, take, select }`, más `toOption(row)`.
- **Errores de arranque**: `createListQueryCompiler` y `createRecordSerializer` lanzan
  `QueryCompileError`/`Error` al arrancar, mientras que `deriveWhitelist` lanza
  `ResourceDefinitionError` con la lista de problemas.
  - Propuesta: que el compiler acumule y lance `ResourceDefinitionError` (como core) para que el
    arranque falle con un solo formato.
  - En runtime, `QueryCompileError` → 500 genérico y mensaje solo al log: el diseño es correcto.

### N1 · nit — `count` y `findMany` en `$transaction([…])` con READ COMMITTED

- Cada sentencia ve su propio snapshot, así que con escrituras concurrentes `total` puede no coincidir
  con `data`.
- El comentario de [types.ts:27](../../packages/nest/src/query/types.ts) ("so `total` always matches
  `data`") promete más de lo que hay.
- Bastaría con documentarlo, o con usar `{ isolationLevel: 'RepeatableRead' }` en WP1.2 si se quiere la
  garantía.

### N2 · nit — Igualdad de strings por `ILIKE` y `LOWER(…) IN` no usa índices btree

- `email eq …` sobre un `@unique` hace seq scan (`ILIKE`), y lo mismo `in`.
- Es la semántica decidida en §5.4, pero el README debería recomendar índices `lower(col)` o `pg_trgm`
  para resources grandes.

### N3 · nit — `@db.Date` fuera de 4 dígitos y precisión de microsegundos

- [serialize.ts:71](../../packages/nest/src/prisma/serialize.ts): `isoString(value).slice(0, 10)` da
  `+010000-01` para fechas posteriores a 9999 escritas fuera de la app.
- `MAX_INSTANT` (`…59.999Z`) deja fuera de `lte 9999-12-31` los instantes de `…59.9995` en columnas
  `Timestamp(6)`.
- Ninguno de los dos es alcanzable con datos escritos por fila-ts; basta un comentario.

### N4 · nit — Packaging del generador

- [package.json:47](../../packages/nest/package.json): `@prisma/dmmf` es una dependencia de runtime que no
  se importa en ningún sitio (solo se nombra en un comentario). Quitarla.
- `@prisma/generator-helper` está fijado exacto (`7.10.1`) en `dependencies`. En un host con Prisma 7.11
  se duplica. Mejor `^7.10.1`.
- `"sideEffects": false` mientras `dist/prisma-generator.js` arranca un proceso al importarse. Es
  inofensivo, porque no lo importa ningún bundler, pero conviene `"sideEffects": ["./dist/prisma-generator.js"]`.
- El provider `fila-prisma-generator` depende de que `node_modules/.bin` esté en el `PATH`: vale con
  `pnpm`/`npx prisma generate` y no con `node node_modules/prisma/…`. Documentarlo en el README.
- `packages/nest` (un paquete) tiene como devDependency `@fila-ts/example-resources` (una app): es una
  inversión de capas solo para tests. Aceptable, pero conviene anotarla.

### N5 · nit — El suite de integración no protege la BD destino

- [global-setup.ts:87](../../packages/nest/src/query/integration/global-setup.ts) hace
  `DROP SCHEMA fila_nest_it CASCADE` en cualquier `TEST_DATABASE_URL`, sin el guard
  `/\/fila_test(_\w+)?(\?|$)/` de `apps/example-api/test`.
- Dos lanes que usen la misma BD se pisan el schema.
- Arreglo: el mismo guard, y aceptar `fila_test_*`, como propone la desviación.

### N6 · nit — `uniqueFields` no comprueba el modelo del constraint

- Un P2002 de otra tabla (un hook que escribe en otro modelo) se informaría con los campos de ese
  modelo bajo el form del resource.
- Además, un `@@unique([tenantId, handle])` expone `tenantId` (un campo que el form no muestra) en
  `_form`.
- Arreglo: `uniqueFields(meta, metadata, model?)`. Si el constraint es de otro modelo, o sus campos no
  son del input, usar `_form` con un mensaje genérico.

### N7 · nit — `compileListQuery` reconstruye el compiler en cada llamada

Es cómodo para tests, pero es una trampa de rendimiento como API pública. Mejor marcarlo
`@internal`/de test o quitarlo del índice.

## 3. Verificado OK

- **Whitelist**:
  - toda búsqueda va por `Map` o `Object.hasOwn`;
  - `__proto__`, `constructor` y `toString` como campo, operador o clave de sort dan 400 en el parser y
    `QueryCompileError` en el compiler;
  - las claves computadas (`{ [attr]: … }`) y `define()` crean propiedades propias: no hay
    contaminación de prototipos.
- **Paths**:
  - un solo salto, solo por `belongsTo` declaradas;
  - el compiler vuelve a comprobar con la metadata que la relación es to-one, que el tipo del destino
    coincide y que el atributo es `scalar`/`enum` sin lista;
  - los paths to-many y los de profundidad 2 se rechazan dos veces.
- **Operadores**:
  - re-chequeados contra `field.operators`;
  - el `switch` tiene `default` que lanza;
  - ningún valor del cliente llega como objeto a Prisma: `checkScalar` solo deja pasar primitivas, así
    que no se pueden inyectar `{ not: … }`, `{ path: … }` ni `{ some: … }`.
- **Scope**:
  - con un scope bien formado se combina con AND en `findMany` y en `count`;
  - un grupo `or`, un `nin: []` (always-true) o un `{}` del cliente nunca lo diluyen, porque `or()`
    solo colapsa dentro del árbol de filtros y `and()` nunca fusiona claves;
  - `getMany` (`id in`) queda dentro del scope.
- **LIKE**:
  - el escape de `%`, `_` y `\` es correcto contra Postgres en `contains`, `startswith`, `endswith`,
    `ncontains`, `eq` y `ne` (el SQL se comprueba en el test);
  - `in`/`nin` se compilan a `LOWER(col) IN (LOWER($n)…)` sin patrón;
  - `eq` e `in` tienen la misma semántica insensible en `en_US.utf8`.
- **NULL**:
  - `ne`, `nin` y `ncontains` incluyen NULL en columnas nullable, en relaciones opcionales (sin
    registro) y en relación requerida con atributo nullable;
  - `null`/`nnull` en los cuatro casos;
  - Prisma rechaza `null` en columnas requeridas, y el compiler no lo emite.
- **Fechas**:
  - el día UTC `[inicio, fin)` en `datetime`, `@db.Date` y `Timestamptz(6)`;
  - `MIN_DATE`/`MAX_DATE`;
  - el fuzz con offsets que cruzan los límites da 400, nunca 500.
- **Decimal**:
  - strings canónicos de extremo a extremo;
  - filtros más anchos que la columna (`99999999999999999999` o 20 decimales sobre `Decimal(10,2)`)
    devuelven `[]` sin error;
  - `Decimal(30,10)` se serializa sin perder dígitos.
- **BigInt**: el filtro admite enteros seguros y la salida es string.
- **Orden**:
  - `defaultSort` cuando no hay `sort` (B1 de WP1.0);
  - un campo que solo está en `defaultSort` es ordenable;
  - desempate `id asc`;
  - NULL al final en asc y al principio en desc, también a través de una relación opcional;
  - paginación estable y `total` real más allá del final.
- **DoS**:
  - el parser acota todo (`MAX_*`);
  - el compiler limita la profundidad (8) y la paginación por su cuenta;
  - el coste máximo es 8 términos × campos buscables, conocido al arrancar.
- **Serializer**:
  - solo claves de `select`;
  - relaciones como `null` o `{ select }`;
  - escritura con `defineProperty`.
- **Errores**:
  - P2002 simple y compuesto, P2003 y P2025 reales;
  - nunca se reenvía el mensaje de Prisma (el test lo comprueba con un `PrismaClientValidationError`
    real que contiene `secret`).
- **Generador**:
  - en el schema de prueba, los nombres de constraint coinciden con `migrate diff`:
    - `accounts_pkey` (`@@map` + `@map` en la PK);
    - `acct_email_uq` (`@unique(map:)`);
    - `accounts_tenant_id_handle_key` (compuesto, con columnas `@map`);
    - `memberships_pkey` (`@@id` compuesto);
    - `custom_pair` (`@@unique(map:)`);
    - el truncado a 63 bytes (`…AndEver__key`);
  - los enums con `@map` exportan los nombres de Prisma (`b`, no `B`), que es lo que acepta el cliente;
  - la única discrepancia es la documentada: `@relation(map: "membership_account_fk")` se lista como
    `memberships_accountId_fkey`, y solo afecta a P2003, que es genérico;
  - salida determinista (orden del schema, `JSON.stringify`);
  - `exportName`/`fileName` validados;
  - `*/` neutralizado en el comentario.
- **Turbo**: `example-api#generate` → `@fila-ts/nest#build` encadena bien la caché. El hash del build
  entra en el de `generate`, así que un cambio en el generador regenera.
- **Revisión de WP1.0**: B1 (default sort), I4 (decimales como string) e I6 (scope de relación
  documentado en §11.2) se respetan en el compiler.

## 4. Decisiones sobre los cambios de contrato propuestos

| Propuesta | Decisión | Motivo |
|---|---|---|
| El compiler necesita la `metadata` (`createListQueryCompiler(whitelist, metadata)`, `compileListQuery(…, { metadata, scope? })`) | **Aceptada** | Imprescindible: `nullable` de la whitelist mezcla "relación opcional" y "atributo nullable", y Prisma rechaza `null`/`is: null` donde no pueden existir (verificado). Además permite el cross-check al arrancar. Usarla también para `select` (I4) y `nativeType` (I3). |
| `optional` en `WhitelistRelation` | **Rechazada por ahora** | La rama no la añade y no hace falta: el servidor siempre tiene la metadata, y `optional` no basta para separar los dos tipos de NULL (con relación opcional, `nullable` es `true` en ambos casos). Sería una segunda fuente de verdad. Reabrir si la UI (WP1.5) necesita una opción "sin relación" en el filtro select. |
| `@db.Date` → `YYYY-MM-DD` en el record | **Aceptada** | Es lo que valida un `z.iso.date()` del schema, y evita un desfase de zona en el cliente. Precisar protocol.md §2: "`DateTime` → ISO 8601 UTC; `DateTime @db.Date` → `YYYY-MM-DD`". |
| Mantener el lector de `schema.prisma` de test | **Aceptada temporalmente** | El test de igualdad con la salida del generador impide que diverjan. Como `example-resources#test` ya depende de `generate`, en WP1.2 o WP1.7 `resources.test.ts` debería usar la salida generada y el lector debería borrarse: dos fuentes de verdad para lo mismo. |
| Guards de e2e `fila_test_*` (desviación) | **Aceptada** | Necesario para las lanes. Aplicar el mismo guard al suite de `packages/nest` (N5). |
| `MAX_DATE` como `≤ …23:59:59.999Z` | **Aceptada** | Correcto para `timestamp(3)` y `date`. N3 cubre el caso de µs. |

## 5. Qué debe saber WP1.2

- `scope` → `compiler.list(q, { scope })` para list y getMany; `uniqueWhere` (I1) para
  get/update/delete. Tras B1, ambos fallan cerrado ante `undefined`/Promise.
- `compiler.select` y `createRecordSerializer` en **todas** las respuestas, incluidas create/update/delete.
- Un `QueryCompileError` en runtime → 500 genérico y mensaje al log. Al arrancar, falla el módulo (I7).
- `prismaErrorToFilaError` antes del filtro genérico. Ampliarlo con I5.
- P2003 en create/update solo debería verse en una carrera: las FK se validan antes contra el scope del
  destino (§11.2) y dan 422.
