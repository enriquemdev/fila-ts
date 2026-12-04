# Revisión WP1.0 · Contratos de `@fila-ts/core`

- **Alcance**: `fae3b34..c79a415` (rama `t3/a5dbc3ca`) sin `pnpm-lock.yaml`. Incluye `packages/core/**`,
  `packages/nest/src/contracts.ts`, `apps/example-resources/**`, los tests nuevos de las apps,
  `docs/protocol.md`, `packages/core/README.md` y los cambios de PLAN/WORKPLAN.
- **Revisor**: subtarea Opus nueva, que no implementó WP1.0. Fecha: 2026-12-04.
- **Veredicto**: **listo con condiciones** (§8).

## 1. Verificación ejecutada

| Comando | Resultado |
|---|---|
| `pnpm turbo build typecheck lint test --force` | ✅ 25/25 tareas. Tests: core 424, example-api 73, example-resources 21, example-web 11, nest 2, react 2 |
| `pnpm e2e` | ✅ API 32 tests (`fila_test`) + Playwright 11 |
| `tsc --noEmit` de `packages/core` | ~0,8 s (tiempo razonable con 3 resources de ejemplo + fixtures) |

Para confirmar los hallazgos usé tests y scripts temporales, que **no** están en el commit:
- un fuzz de 30 000 queries hostiles contra `parseListQuery`: claves de prototipo, `$search`, operadores
  desconocidos, NUL, surrogates sueltos, profundidad, límites, `page`/`sort` mal formados y repetidos.
  **Nunca lanzó**, y todo query aceptado hace round-trip estable (`serialize` → `parse` da el mismo
  valor);
- probes de valores (fechas, date-times, números, ids);
- `deriveUpdateSchema` con wrappers anidados;
- whitelist con `defaultSort`;
- PK natural;
- inferencia de tipos con relaciones cíclicas;
- asignabilidad de `contracts.ts` con el `PrismaClient` 7.10 real, plano y con `$extends`, y de los
  hooks con tipos incorrectos.

## 2. Cumplimiento de requisitos

### F0-gate §5

| # | Requisito | Estado |
|---|---|---|
| 1 | Semántica por operador escrita y con tests de tabla | ✅ protocol.md §5.4–5.6 y tests en core. La verificación contra Postgres queda para WP1.1 (U1) |
| 2 | `protocolString`/`protocolDate`, sin NUL, fechas seguras, números finitos/seguros | ✅. Decimales: pérdida de precisión silenciosa (I4) |
| 3 | Límites exportados | ✅ `limits.ts`. Incoherencia `MAX_OPTIONS` < `MAX_IN_VALUES` (I5) |
| 4 | Error `{ statusCode, message, errors?, code? }`, `_form` reservado | ✅ `errors.ts`, `splitFormErrors` |
| 5 | `idSchema` por resource, parser canónico de ruta y estricto de body, sin `z.coerce` | ✅ codecs. ⚠️ No se exige que la FK del `input` use `target.id.schema` (N4) |
| 6 | Whitelist derivada con `type`/`nullable`/`filterable`/`sortable`/`searchable` | ✅. ❌ `defaultSort` no hace el campo ordenable, al contrario de lo que dice el doc (B1) |
| 7 | Pseudo-campo de búsqueda reservado; OR sobre `searchable` con semántica literal | ✅ `$search`, AND de ORs por término |
| 8 | `ids.max === MAX_BULK_IDS === MAX_PER_PAGE`, selección por página, `{ count }` | ✅ |
| 9 | `getUser` obligatorio, que falla cerrado; `scope` en todas las operaciones | ✅ en tipos y doc (§11). ⚠️ Scope del destino en relaciones embebidas sin decidir (I6) |
| 10 | `zod` peer en core; revisar peers de `@fila-ts/react` (I9) | ✅ en core. ⏸ `@base-ui/react` sigue en `dependencies` de react; WORKPLAN lo pasa a WP1.4 explícitamente |

### WP1.0 (WORKPLAN §6)

| Condición | Estado |
|---|---|
| `Filter` (subset de `CrudFilters`), `Sort`, `Pagination`, `ListQuery` | ✅ misma forma JSON que Refine |
| `serializeListQuery`/`parseListQuery` con round-trip testeado | ✅. Fuzz OK. Divergencias menores de `normalizeFilters` (N1) |
| Formato de error | ✅ |
| Resource v0: columnas `text badge boolean date relation`, filtros `select ternary dateRange`, fields `text textarea number select toggle date belongsTo` | ✅ y más (`datetime number money`, filtro `text`, fields `email datetime`). "relation" = cualquier columna `rel.campo` |
| Derivación de la whitelist | ✅ (con B1) |
| `defineResourceServer(resource, { model, scope?, hooks? })` | ✅ como tipo (`DefineResourceServer`). `model` está en `defineResource`. Falta el cliente de transacción en los hooks (I3) |
| Tests de tipos (`expectTypeOf`) y de runtime; inferencia del record | ✅ 12 `expectTypeOf`. ❌ La inferencia se rompe con relaciones cíclicas (I1) |
| Cero dependencias salvo zod | ✅ (`dist/index.js` solo importa `zod`) |

## 3. Hallazgos (verificados, por gravedad)

Resumen: **2 blocker, 6 important, 9 nit**.

### B1 · blocker — `defaultSort` no hace el campo ordenable, al contrario de lo que dice el protocolo
- **Dónde**:
  - [whitelist.ts:191-192](../../packages/core/src/resource/whitelist.ts) llama a `entry()`, pero nunca pone
    `sortable = true`;
  - [protocol.md:67](../protocol.md) dice: "Un campo es ordenable si una columna lo marca `sortable` **o
    aparece en `table.defaultSort`**".
- **Escenario**: resource con `columns: [{ field: 'name' }]` y `defaultSort: [{ field: 'createdAt',
  order: 'desc' }]`.
  - `parseListQuery({ sort: '-createdAt' })` → 400 `Sorting by "createdAt" is not allowed. Sortable
    fields: (none)`.
  - La tabla de Refine (WP1.5) inicializa `sorters.initial` con el `defaultSort` y lo envía en la
    primera petición, así que **la primera carga de la tabla da 400**.
  - Los ejemplos no lo detectan porque todos sus `defaultSort` también son columnas ordenables. Ningún
    test lo cubre.
- **Arreglo**: en el bucle de `defaultSort`, `const f = entry(…); if (f) f.sortable = true;`. Añadir un
  test con un `defaultSort` que no sea columna (y con `id`).

### B2 · blocker — `deriveUpdateSchema` solo quita los defaults de primer nivel: un PATCH `{}` sigue reseteando campos
- **Dónde**: `stripDefault` en
  [define-resource.ts:52-63](../../packages/core/src/resource/define-resource.ts) se usa en la línea 79.
  Solo desenvuelve `default`/`prefault` en la raíz de cada clave.
- **Escenario**: `input = z.object({ a: z.enum(['x','y']).default('x').transform(v => v), b:
  z.enum(['x','y']).default('x').nullable(), d: z.string().default('dflt').pipe(z.string().min(1)), h:
  z.boolean().default(true).readonly() })`.
  - `deriveUpdateSchema(input).parse({})` → `{ a: 'x', b: 'x', d: 'dflt', h: true }`. Es exactamente lo
    que el contrato promete que no pasa (protocol.md §2: "una clave ausente significa 'sin cambios',
    nunca 'volver al default'").
  - En zod 4, `ZodOptional` ejecuta el tipo interno cuando su `optin` es `"optional"`, y
    `nullable`/`pipe`/`readonly` lo heredan del `default` que envuelven.
  - `.catch()` y `.describe()` no fallan.
- **Arreglo**: dos cosas, la segunda también para `update` explícitos:
  1. desenvolver recursivamente (`nullable`, `readonly`, `pipe.in`, …) o, más simple y robusto,
     rechazar el input;
  2. añadir en `defineResource` un invariante barato: `update.safeParse({})` debe dar `{}` (o fallar);
     si da claves, `ResourceDefinitionError` con la lista ("define `update` explícitamente").

### I1 · important — Las relaciones cíclicas (self o A↔B) rompen la inferencia de tipos
- **Dónde**:
  - [define-resource.ts:93-110](../../packages/core/src/resource/define-resource.ts) (`belongsTo` infiere el
    tipo del resource destino desde el thunk);
  - el docstring de `BelongsToRelation` ([types.ts:38-42](../../packages/core/src/resource/types.ts)) y el
    de `belongsTo` dicen que el thunk sirve para que "two resource modules may import each other".
- **Escenario**:
  - `categories` con `parent: belongsTo(() => categories, …)` → `TS7022 'categories' implicitly has type
    'any'…`;
  - `users.team → teams` y `teams.owner → users` en dos archivos → TS7022 en los dos;
  - anotar `: AnyResource` compila, pero pierde toda la inferencia (paths, `InferRecord`).
  
  Category.parent, Employee.manager o User↔Team son habituales, y WP1.7 añade `users`.
- **Arreglo** (verificado con un prototipo): que el tipo de la relación dependa del **schema** del
  destino y no del resource entero, y que el thunk tenga un tipo de retorno declarado:
  ```ts
  belongsTo<typeof categorySchema>((): AnyResource => categories, { foreignKey: 'parentId', titleAttribute: 'name' })
  ```
  Con eso los paths `parent.name` se comprueban (`parent.nope` → error) e `InferRecord` sale correcto.
  Para el caso no cíclico se mantiene la sobrecarga actual. Documentarlo en el README.

### I2 · important — La clave primaria se puede escribir por el body (PATCH cambia el id), contra protocol.md §2
- **Dónde**:
  - [whitelist.ts:568](../../packages/core/src/resource/whitelist.ts) solo rechaza `isId && hasDefaultValue`;
  - `deriveUpdateSchema` copia todas las claves del input;
  - [protocol.md:50](../protocol.md): "El `id` no se escribe nunca por el cuerpo".
- **Escenario**: resource `countries` con `stringId()` y `input: { id: codec.schema, name }` (clave
  natural, sin default en la BD). `deriveWhitelist` lo acepta y `update.safeParse({ id: 'XX' })` →
  `{ id: 'XX' }`. Un PATCH renombra la PK, y con ella la ruta, las FKs y la caché de Refine.
- **Arreglo**: decidirlo y escribirlo. Propuesta:
  - `id` permitido en `input` solo si la PK no tiene default (claves naturales);
  - **prohibido siempre en `update`**: `deriveUpdateSchema` omite `id`, y `checkDefinition` rechaza `id`
    en un `update` explícito;
  - corregir §2 del protocolo en ese sentido.

### I3 · important — Los hooks no reciben el cliente de la transacción
- **Dónde**: `ResourceContext` en [contracts.ts:66-72](../../packages/nest/src/contracts.ts). protocol.md
  §11.3 dice que los hooks "se ejecutan dentro de la transacción".
- **Escenario**: un `afterSave` que inserta un `AuditLog` o un `beforeDelete` que comprueba stock.
  - Sin `tx`, el host usa el `prisma` global: la escritura queda **fuera** de la transacción (no hay
    rollback si la operación falla después).
  - Una lectura que espera filas bloqueadas por la transacción en curso puede quedarse esperando hasta
    el timeout de la transacción interactiva.
  
  Es un cambio de contrato que WP1.2 necesita.
- **Arreglo**: añadir `readonly tx: TTx` a los contextos de hooks (no al de `scope`), tipado con el
  registro de I7/§7.3 (`FilaRegister['prisma']` → su `TransactionClient`) o `unknown` por defecto.
  Documentar que `afterSave`/`afterDelete` van dentro de la transacción y que los efectos externos
  (emails, colas) deben diferirse.

### I4 · important — Los filtros sobre `Decimal` pierden precisión en silencio
- **Dónde**:
  - `protocolNumber('decimal')` en [values.ts:58, 96-110](../../packages/core/src/protocol/values.ts): la
    regex admite 20+20 dígitos y lo convierte a `number`;
  - [query-string.ts:493](../../packages/core/src/protocol/query-string.ts).
- **Escenario**: `filters=[{"field":"balance","operator":"eq","value":"12345678901234567890.12"}]` → se
  acepta como `12345678901234567000`. Compara contra otro valor sin error. Con `Decimal(10,2)` no se
  nota (≤ 10 dígitos significativos), pero el tipo `decimal` es genérico.
- **Arreglo** (es la pregunta abierta 1): para `numberKind: 'decimal'`, normalizar a **string canónico**
  (`ScalarValue` ya admite `string`), que el compiler pasa tal cual a Prisma (`Decimal` acepta
  strings). Es exacto y no cambia nada en el cliente. Hay que decidirlo **antes de que arranque WP1.1**,
  porque cambia la forma de `ParsedCondition` que consume el compiler. Si se mantiene `number`, limitar
  a 15 dígitos significativos y rechazar el resto (400), nunca redondear.

### I5 · important — `options/:relation` no tiene parser/serializador en core, y `ids=` choca con algunos ids y con los límites
- **Dónde**:
  - [protocol.md:357-361](../protocol.md);
  - [limits.ts:32](../../packages/core/src/protocol/limits.ts) (`MAX_OPTIONS = 50`);
  - `stringId` en [ids.ts:111-121](../../packages/core/src/protocol/ids.ts) (admite `,`).
- **Escenarios**:
  1. Lo validan WP1.2 (servidor) y WP1.6/1.5 (cliente) por separado, contra la regla de "las mismas
     funciones en los dos extremos" (§1). Cada lane escribiría su propio parseo de
     `search`/`ids`/parámetros repetidos.
  2. Un `stringId()` puede contener `,`: con `?ids=a,b` el id `"a,b"` no se puede pedir.
  3. Un filtro select multiple de relación admite hasta `MAX_IN_VALUES = 100` ids, pero sus etiquetas
     solo se pueden resolver de 50 en 50.
- **Arreglo**:
  - `parseOptionsQuery(params, relation)` y `serializeOptionsQuery()` en core, con la misma disciplina
    que `parseListQuery`;
  - `ids` como JSON array o como parámetro repetido, o prohibir `,` en `stringId`;
  - el límite de `ids` igual a `MAX_IN_VALUES` (o documentar que el cliente trocea).

### I6 · important — Sin decidir si el `scope` del destino se aplica a la relación embebida y a los paths `rel.campo`
- **Dónde**: [protocol.md:37-41](../protocol.md) (record con `customer: {…}`) y §11.2, que solo menciona
  `options` y las FKs escritas.
- **Escenario**: `customers` tiene un `scope` por propietario y `orders` no (o tiene otro). Queda
  ambiguo:
  - si `GET /orders` devuelve `customer: { name }` de clientes fuera del scope de `customers`;
  - si `filters=[{field:'customer.email',operator:'startswith',value:'a'}]` o `search` sobre
    `customer.email` funcionan como oráculo sobre ellos.
  
  WP1.1 (compiler) y WP1.2 (select) lo resolverían cada uno a su manera.
- **Arreglo**: decidirlo en §11.2. Recomendación v0: **las lecturas a través de una relación solo
  aplican el scope del padre** (la consistencia la garantiza la validación de FKs en las escrituras).
  Avisar en el doc de que un host con scopes de destino más estrictos no debe exponer esos atributos en
  columnas, filtros ni búsqueda. Si se prefiere lo contrario, el compiler debe meter `scope(destino)` en
  `is: {…}` y el select debe devolver `null`.

### N1 · nit — `normalizeFilters` y `parseListQuery` no dan "el mismo resultado" con entradas mal formadas
- **Dónde**: [filters.ts:32-46](../../packages/core/src/protocol/filters.ts) frente a
  [query-string.ts:345-355, 427-432](../../packages/core/src/protocol/query-string.ts); la afirmación está en
  [protocol.md:150-151](../protocol.md).
- **Escenario**: `between: []` y `between: [null]`, un grupo con `key: 3` o un grupo con `value` que no
  es array. El cliente los descarta en silencio; el servidor responde 400.
- **Arreglo**: que el cliente valide con `parseListQuery` y la whitelist antes de enviar (está
  disponible), o rebajar la frase del doc a "para entradas bien formadas".

### N2 · nit — `stringId({ pattern })` con flag `g`/`y` valida de forma alterna
- **Dónde**: [ids.ts:115-121](../../packages/core/src/protocol/ids.ts).
- **Escenario**: `stringId({ pattern: /^[a-z]+$/g }).parse('abc')` tres veces → `ok: true, false, true`
  (`lastIndex`), es decir, 404 intermitentes. Además, `maxLength` no se valida: con `0` se rechaza todo y
  con `> MAX_ID_LENGTH` se supera el límite documentado.
- **Arreglo**: rechazar `pattern.global || pattern.sticky` (o clonar sin flags) y acotar `maxLength` a
  `1…MAX_ID_LENGTH`.

### N3 · nit — Con params ya parseados, un array de un elemento cuenta como valor único
- **Dónde**: [query-string.ts:171-174](../../packages/core/src/protocol/query-string.ts).
- **Escenario**: con `qs`, `?sort[]=name` llega como `{ sort: ['name'] }` y se acepta, mientras que con
  `URLSearchParams` la clave `sort[]` es desconocida (400). Además, las claves desconocidas se devuelven
  en `errors` sin truncar (solo se truncan los mensajes).
- **Arreglo**: solo aceptar `string` (un array → "Must be a single string value") y truncar la clave
  con `quote()`.

### N4 · nit — La FK de `belongsTo` no se comprueba en tipos, y el input no está obligado a usar el codec del destino
- **Dónde**: [define-resource.ts:93-99](../../packages/core/src/resource/define-resource.ts) (`FK extends
  string` libre) y `checkInput`.
- **Escenario**:
  - `belongsTo(() => authors, { foreignKey: 'authorIdd' })` compila (solo falla en runtime);
  - `input.customerId: z.coerce.number()` pasa la derivación, contra la recomendación 5 ("lo usan…
    `belongsTo`").
- **Arreglo**: restringir `FK` a `KeysOf<z.output<S>>` desde `ResourceDefinition`. En `deriveWhitelist`,
  exigir que `input.shape[fk]` (sin envolver `optional`/`nullable`) sea `target.id.schema`, o avisar.

### N5 · nit — Packaging
- `packages/core` hereda `types: ["node"]` de
  [tsconfig.base.json:24](../../tsconfig.base.json), así que un `Buffer` o un `process` en core
  compilaría. Poner `"types": []` en `packages/core/tsconfig.json`; ya no hay ningún uso.
- `@fila-ts/react` declara `zod` como peer `^4.0.0` y core `^4.6.0`: alinear a `^4.6.0`.

### N6 · nit — `findNulPath` informa de la profundidad excesiva como si fuera un NUL
- **Dónde**: [values.ts:211](../../packages/core/src/protocol/values.ts).
- **Escenario**: un body anidado más de 32 niveles → 422 con el mensaje de NUL en ese path, que es
  engañoso.
- **Arreglo**: devolver `{ path, reason: 'nul' | 'depth' }`.

### N7 · nit — `MAX_FILTERS_PARAM_LENGTH` no tiene en cuenta el encoding de la URL
- **Dónde**: [limits.ts:30](../../packages/core/src/protocol/limits.ts).
- **Escenario**:
  - 10 000 caracteres de JSON pueden ocupar unos 30 KB codificados, más que el límite de cabeceras de
    Node (16 KB), así que Node responde 431 **sin** `FilaErrorBody`;
  - un `getMany` de 100 `stringId` de 255 caracteres supera los 10 000 caracteres → 400.
- **Arreglo**: el provider trocea `getMany` también por longitud (~4 KB codificados). Documentar el
  límite efectivo.

### N8 · nit — `recordTitle`/`titleAttribute` pueden ser strings nullable
- **Dónde**: `StringKeysOf` ([types.ts:20-29](../../packages/core/src/resource/types.ts)) acepta
  `string | null`.
- **Escenario**: con un título `null`, la opción se etiqueta con `String(null)` → `"null"`
  ([protocol.md:360](../protocol.md)).
- **Arreglo**: decidir un fallback (`#id`) en el protocolo, o exigir que el campo no sea nullable.

### N9 · nit — `afterSave` dentro de la transacción sin advertencia
Ver I3. Documentar que lanzar en `afterSave` hace rollback y que no se deben hacer efectos externos.

## 4. Sin verificar

- **U1**: que Prisma 7.10 compile `equals` + `mode: 'insensitive'` como `ILIKE` (lo que justifica escapar
  `eq`/`ne`), `in` como `LOWER(col) IN (LOWER($n))`, y que **no** escape por su cuenta `%`, `_` y `\`
  en `contains`/`startsWith`/`endsWith`. Si escapara, `escapeLike` escaparía dos veces y la búsqueda de
  `\` dejaría de ser literal. Lo debe comprobar la tabla de ataques de WP1.1 contra Postgres **antes**
  de dar por buena §5.6.
- **U2**: el tipo del cliente de transacción frente a `PrismaClientLike`. Comprobé que el cliente plano,
  el de `$extends` y `prisma.order` son asignables a `PrismaClientLike`/`PrismaDelegateLike`, y que un
  `beforeCreate` que devuelve `total: number` da error de tipos. No comprobé qué tipo exponer para `tx`
  (I3).
- **U3**: el round-trip por la URL de Refine (`syncWithLocation`, `qs`): un `in: []` probablemente se
  pierde (`qs` omite los arrays vacíos) y vuelve como "sin filtro" ("todo" en vez de "nada"). No lo
  probé en el navegador. WP1.5 no debe generar `in: []` desde la UI.
- **U4**: el coste de typecheck con 20+ resources con relaciones (solo medí 3–4).

## 5. Diseño de la API para las lanes

**Lo que está bien:**
- El reparto `Resource` (isomórfico) / `ResourceWhitelist` (derivada) / `ParsedListQuery` (validada) da
  a cada lane una entrada clara:
  - 1.1 consume `ParsedListQuery` + `ResourceWhitelist` (con `nullable`, `numberKind`, `idCodec`,
    `relation`), y no necesita nada más;
  - 1.2 tiene `select`, `relations.get(n).select`, codecs, `bulkRequestSchema`, `findNulPath` y los
    helpers de error;
  - 1.3 tiene `serializeListQuery`, `extractSearchFilter`, `isFilaErrorBody` y los límites;
  - 1.5 tiene columnas, filtros, `perPage.options` y `fieldLabel`;
  - 1.6 tiene `form.fields`, `input`/`update` y `splitFormErrors`.
- El parser es robusto: nunca lanza, las búsquedas van por `Map`, hay límites antes de parsear y
  errores por path.
- Los mensajes de tipos son buenos. Las referencias inválidas dan `TS2820 … Did you mean "name"?` en
  columnas, `recordTitle`, `titleAttribute`, paths `rel.campo`, búsquedas no-string, relaciones de
  filtros y nombres de fields. Las inferencias `InferRecord`/`InferId`/`InferInput` son correctas. La
  API pública no tiene `any`.

**Huecos que obligarían a cambiar el contrato durante las lanes**: B1, I3, I4, I5 e I6 (más I1 para
WP1.7). Ninguno es grande.

**Ergonomía**:
- Un resource cuesta 67 líneas (`customers`), 73 (`products`) y 98 (`orders`). Un `users` de 4–5
  campos sin relaciones sale por unas 45–55, así que el objetivo de WP1.7 (≤ 60) es alcanzable.
- La duplicación inevitable en v0 es `schema` (record) + `input` + `columns` + `form.fields`.
- Se nota la ausencia de defaults (p. ej. un form sin `fields` que derive los campos del `input`), pero
  eso es Fase 3 (DSL).

**Comparación con Filament**:
- Se corresponden bien:
  - `recordTitleAttribute` → `recordTitle`;
  - `TextColumn::badge()->color()` → columna `badge` con `colors`;
  - `SelectFilter::relationship()` → `select` con `relation`;
  - `TernaryFilter::nullable()` → `ternary` con `nullable`;
  - `Select::relationship()->searchable()` → field `belongsTo`;
  - `mutateFormDataBefore*`/`after*` → hooks;
  - los global scopes de Eloquent → `scope`.
- Dos diferencias deliberadas y razonables:
  - la búsqueda se declara a nivel de tabla (`search`) y no por columna, lo que permite buscar por
    paths de relación sin mostrarlos;
  - un filtro habilita todos los operadores de su tipo (en Filament el filtro *es* la query). Está
    escrito y es coherente con el query builder de Refine.
- Lo que difiere de Filament sin decidir es I6: en Laravel, los global scopes sí se aplican a las
  relaciones cargadas.

## 6. Tipos

- La inferencia del record desde zod es correcta. El `const` en `Name`/`Rel`/`FK` y `NoInfer` en las
  referencias producen errores útiles.
- Hay `any` implícito solo con relaciones cíclicas (I1).
- Los casts `as unknown as` están confinados a la lectura de `_zod.def` (internos de zod 4) y no salen
  a la API pública. Es un riesgo de acoplamiento a la versión de zod, mitigado por el peer `^4.6`.
  Conviene un test que fije `describeZodField` para cada wrapper soportado; ya existe
  `introspect.test.ts`, que se puede ampliar con `prefault`, `catch` y `pipe`.
- El typecheck de core tarda ~0,8 s y el de example-api ~1 s.

## 7. Preguntas abiertas: recomendaciones

1. **Decimal en filtros: ¿`number` o `string`?** → **string canónico** (I4). Exacto, sin coste, y
   `ScalarValue` ya lo admite. Hay que decidirlo antes de WP1.1.
2. **`FilaModuleOptions` duplicado** (placeholder en `fila.module-definition.ts` y el de
   `contracts.ts`) → que WP1.2 borre el placeholder en su primer commit y re-exporte `contracts.ts`
   desde `index.ts`. Hasta entonces, nadie fuera de 1.2 debe importar ninguno de los dos. Que el brief
   de 1.1 diga explícitamente que no toque `fila.module-definition.ts`.
3. **Tipar el usuario con `ConfigurableModuleBuilder`** (no admite genéricos):
   - Ahora mismo cualquier `ResourceServer<R, X>` es asignable a `AnyResourceServer` (por la varianza de
     `TUser = never`), así que nada comprueba que el `user` de `getUser` y el de los `scope`/hooks
     coincidan.
   - Propuesta: un **registro por augmentation**, como el `Register` de TanStack Router:
     `declare module '@fila-ts/nest' { interface FilaRegister { user: AppUser; prisma: PrismaClient } }`,
     con `type FilaUser = FilaRegister extends { user: infer U } ? U : unknown`.
   - `GetUser`, `ResourceContext` y `defineResourceServer` usan `FilaUser` por defecto; el builder sigue
     sin genéricos y el host lo declara una sola vez.
4. **Acceso de los hooks al cliente de transacción** → sí, `ctx.tx` (I3), tipado con
   `FilaRegister['prisma']` (su `TransactionClient`). `scope` no lo recibe: es una función pura que
   devuelve un `where`.
5. **Bulk delete con hooks por registro**:
   1. en una sola transacción: `findMany({ where: { AND: [scope, { id: { in } }] } })`, con `select` de
      `whitelist.select`, y solo si hay hooks de delete;
   2. `beforeDelete` secuencial por registro;
   3. `deleteMany({ where: { id: { in: idsCargados } } })` (sin hooks: `deleteMany` directo con el
      scope);
   4. `afterDelete` por registro;
   5. `count` = resultado de `deleteMany`.
   
   Es todo o nada: un P2003 o el veto de un hook → 409 para el lote entero, y hay que documentarlo.
   Fijar un `timeout` de la transacción y no hacer N `delete` individuales.
6. **`getMany` troceado**:
   - trozos de `MAX_IN_VALUES` y de unos 4 KB codificados (N7), en paralelo con `Promise.all`;
   - unir, reordenar según los ids pedidos y omitir los que no existen (Refine lo tolera);
   - `perPage = MAX_PER_PAGE` en cada trozo.
7. **Etiquetas de los filtros de relación vía `options?ids=`** → sí: es la única forma de pintar las
   etiquetas de un filtro que viene de la URL. Con I5 resuelto (parser común, `ids` ≤ `MAX_IN_VALUES` o
   troceo), y con la key de react-query por resource + relación + ids ordenados, para no repetir la
   petición.
8. **Decimal y datetime en el form**:
   - **decimal** (`decimalString()` con field `number`): `<input inputMode="decimal">` de texto que
     conserva el string; nunca `valueAsNumber` ni `Number()`. El valor inicial es el string del record.
   - **int/float** (`z.number()`): `valueAsNumber`, con vacío → `undefined` (o `null` si es nullable).
   - **date** (`@db.Date`): string `YYYY-MM-DD` sin convertir, nunca `Date` en el estado del form; input
     `protocolDate()`.
   - **datetime**: `datetime-local` en la zona del usuario, convertido con `new Date(v).toISOString()` al
     enviar; el valor del record se muestra en local. El input DEBE ser `protocolDateTime()` (offset
     obligatorio), no `z.iso.datetime()` a secas, que solo acepta `Z`.
   - El README debería tener una tabla "tipo de input → field → conversión".

## 8. Veredicto y condiciones

**Listo con condiciones.** El contrato es sólido y no hay fallos de seguridad en el parser (fuzz limpio,
whitelist por `Map`, límites antes de parsear), pero hay que cerrar lo siguiente **antes de abrir las
lanes**, en un commit de seguimiento de WP1.0, que es poco trabajo:

1. **B1**: `defaultSort` ⇒ `sortable`, con test.
2. **B2**: `deriveUpdateSchema` sin defaults anidados, más el invariante `update.parse({})` → `{}` en
   `defineResource`.
3. **Decidir y escribir en protocol.md** (no hace falta implementarlo todo):
   - I4: decimal como string canónico; implementarlo, porque cambia `ParsedCondition`;
   - I6: scope del padre en las lecturas por relación;
   - I2: `id` nunca en `update`.

Pueden ir **en la lane correspondiente**, siempre que su brief lo diga:
- I3 (`ctx.tx`) y la pregunta 3 (`FilaRegister`) → WP1.2;
- I5 (`parseOptionsQuery` en core) → WP1.2, con un commit en core antes de que lo use WP1.6;
- I1 (`belongsTo` con relaciones cíclicas) → antes de WP1.7, preferiblemente ya;
- nits → cuando se toque el archivo.

## 9. Qué deben saber las lanes de este contrato

**WP1.1 · Query compiler**
- Entrada: `ParsedListQuery` + `ResourceWhitelist`. Nunca re-parsear ni leer `whitelist.fields` con
  `obj[k]`.
- Un `sort` vacío → `whitelist.defaultSort`. Añadir siempre `id asc` si no está.
- Semántica (§5.4):
  - `ne`/`nin`/`ncontains` → `OR [cond, { field: null }]` solo si `nullable`;
  - en paths de relación opcional, `{ rel: { is: null } }`;
  - `in: []` → nada (`{ id: { in: [] } }`) y `nin: []` → todo;
  - `between` con un lado `null` es abierto.
- `mode: 'insensitive'` **solo** en `type: 'string'`, nunca en `enum`/`id`.
- `escapeLike` en `contains`/`ncontains`/`startswith`/`endswith`/`eq`/`ne` de string y en cada término
  de búsqueda, pero **no** en `in`/`nin`. Verificarlo contra Postgres (U1) antes de dar §5.6 por buena.
- Fechas con `parseTemporal`: un día es `[start, end)` (tabla §5.3), con `date` frente a `datetime`.
- `decimal` según I4 (string). `bigint` como `number` seguro.
- Búsqueda: AND por término, OR por campo en `searchTerms`. Los paths de relación con `is`.
- Tabla de ataques de F0 rec. 6 + I1–I4 + N2 de F0, y además:
  - `defaultSort` no ordenable (B1);
  - `\` literal;
  - un operador negativo sobre una relación opcional.
- No tocar `fila.module-definition.ts` (WP1.2).

**WP1.2 · FilaModule**
- Primer commit: sustituir el `FilaModuleOptions` placeholder por `contracts.ts` y exportarlo.
- Añadir `ctx.tx` (I3) y `FilaRegister` (pregunta 3).
- `getUser` antes de todo (401).
- Ids de ruta con `codec.parse`; si falla → 404.
- Body:
  - `findNulPath` → 422;
  - `resource.input`/`resource.update`;
  - las FKs se validan contra el scope del destino → 422 en el campo;
  - el registro escrito debe seguir cumpliendo el scope → 403 y rollback.
- `select` exacto (`whitelist.select` + `relations.get(n).select`).
- Serialización: Decimal y BigInt a string, DateTime con `toISOString()`.
- `options/:relation` con el parser común de I5 y el scope del destino.
- Bulk según la pregunta 5.
- Todas las excepciones bajo el prefijo → `FilaErrorBody` (N3 de F0).
- `deriveWhitelist(resource, metadata)` al definir el módulo: los errores impiden arrancar.

**WP1.3 · Data provider + Panel**
- `serializeListQuery` después de `extractSearchFilter`: un `$search` en `filters` es un 400.
- Acotar `pageSize` a `MAX_PER_PAGE` y `search` a `MAX_STRING_LENGTH`/`MAX_SEARCH_TERMS` antes de
  enviar. Opcionalmente, validar con `parseListQuery(params, deriveWhitelist(resource))` en desarrollo.
- Paginación `off`/`client` → `perPage=MAX_PER_PAGE`, y si `total > data.length`, error visible.
- `getMany` según la pregunta 6.
- Errores: reenviar `FilaErrorBody` y no reintentar 4xx.
- `credentials`/cabeceras configurables.
- `FilaPage` elige la vista con sus propios `params` (WP0.2), no con `useResourceParams()`.

**WP1.5 · ResourceTable**
- `sorters.initial` desde `defaultSort` (requiere B1).
- `pageSizeOptions` desde `whitelist.perPage.options`.
- Búsqueda en `$search` con `maxLength = MAX_STRING_LENGTH`.
- Filtros:
  - `select` simple → `eq`, multiple → `in` (un multi-select vacío = quitar el filtro, nunca `in: []`,
    U3);
  - `ternary` → `eq` boolean, o `null`/`nnull` si `nullable`;
  - `dateRange` → `between [día, día]` con `null` en el lado abierto;
  - `text` → su `operator`.
- Las etiquetas de un `select` con `relation` salen de `options?ids=` (pregunta 7).
- Las columnas `rel.campo` leen `record.rel?.campo`; `placeholder` para null o `''`.
- `money` con `Intl.NumberFormat` sobre el string decimal, sin pasar por float si se puede.
- Estado de error distinto de vacío (I6 de F0). La selección se resetea al cambiar la query y tiene
  como máximo `MAX_BULK_IDS`.

**WP1.6 · ResourceForm**
- Create valida con `resource.input`. Edit valida con `resource.input` (el form tiene todos los campos)
  y envía PATCH: o todos los campos del form, o solo los *dirty*. Nunca claves que no estén en
  `form.fields`.
- Conversiones según la pregunta 8 (decimal string, date sin TZ, datetime ISO con offset).
- `belongsTo`: combobox contra `options/:relation?search=`; la etiqueta inicial con `?ids=`; el valor
  validado con `target.id.schema`.
- Errores del servidor con `splitFormErrors(body.errors, nombresDeFields)`: los de campo con
  `setError`, y los de form (incluido `_form`) visibles siempre (I7 de F0).
- Estado "no encontrado" en edit (404, también para un id mal formado).
