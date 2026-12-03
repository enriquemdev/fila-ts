# Spike S2 — Toolchain de Nest 12 en el monorepo

> Fecha: 2026-12-03. Verificado construyendo un mini monorepo pnpm desechable (`spike/`, no commiteado) con
> `packages/core`, `packages/nest` y `apps/example-api`. Todo lo marcado ✅ se ejecutó; lo marcado 📄 sale de la
> documentación o del código publicado de los paquetes, sin probarlo en el spike.

## 0. Resumen (TL;DR)

| Pregunta | Decisión |
|---|---|
| Sistema de módulos | **ESM en todo** (`"type": "module"`, `module`/`moduleResolution: nodenext`, imports relativos con `.js`). Los paquetes de Nest 12 son ESM-only y `nest new` genera ESM por defecto. |
| Paquetes del workspace | **Compilados con tsdown** (`dist/` + `.d.ts`) para el runtime. Además, una condición de export **`@fila-ts/source`** apunta a `src/index.ts` para que `tsc` y vitest lean la fuente sin compilar antes. |
| Decoradores | `experimentalDecorators` + `emitDecoratorMetadata` funcionan con SWC (app), con tsdown/oxc (paquete) y con vite/oxc (vitest). ✅ La DI implícita por `design:paramtypes` funciona también entre paquetes. |
| Rutas por resource | **(b) Un controlador por resource generado en `FilaModule.forRoot/forRootAsync`**, con `ConfigurableModuleBuilder` + `setExtras`. ✅ Prototipo funcionando (guards por resource, Swagger, 404 nativo). |
| Testing | **vitest 5.1 sin `unplugin-swc`**: Vite 8 (oxc) ya emite la metadata de decoradores. e2e con supertest 7.3. ✅ |
| Lint/format | Biome 2.6 sirve si activas `unsafeParameterDecoratorsEnabled` y **desactivas `useImportType`** en el código Nest, porque su fix "seguro" rompe la DI. |
| Dev con watch | App: `nest build --watch` + `node --watch dist/main.js`, porque `nest start --watch` no reinicia la app cuando cambian los paquetes. Paquetes: `tsdown --watch --no-clean`. ✅ |

## 1. Versiones verificadas

Las versiones son las de npm `latest` el 2026-12-03, salvo TypeScript.

| Paquete | Versión | Nota |
|---|---|---|
| `@nestjs/core`, `common`, `platform-express`, `testing` | 12.6.3 | `"type": "module"`, exports solo ESM. `engines.node >= 20`. |
| `@nestjs/cli` | 12.0.15 | Depende de `typescript ~6.0.2`. |
| `@nestjs/schematics` | 12.0.17 | Plantillas `ts` (CJS) y `ts-esm`. El valor por defecto de `type` es **`esm`**. |
| `@nestjs/swagger` | 12.1.3 | Peer `typescript ^5.5 \|\| ^6`. |
| `typescript` | 6.0.3 | **No 7.x**: npm `latest` ya es 7.0.2. Fijar `~6.0.3`. |
| `@swc/core` / `@swc/cli` | 1.16.22 / 0.8.2 | `@swc/core` tiene postinstall: requiere `allowBuilds` en pnpm 12. |
| `tsdown` | 0.23.8 | Usa rolldown 1.3.4 y oxc. **No hace type-check.** |
| `vitest` / `vite` | 5.1.2 / 8.4.1 | `vite` como devDependency explícita si importas `defaultServerConditions`. |
| `supertest` / `@types/supertest` | 7.3.2 / 7.2.1 | |
| `@biomejs/biome` | 2.6.10 | Publicada el mismo día. pnpm 12 la bloquea por `minimumReleaseAge` y añade la excepción a `pnpm-workspace.yaml` (ver §8). |
| `zod` | 4.6.7 | |
| `concurrently` | 10.1.0 | Solo para el script `dev` de la app. |
| `unplugin-swc` | 2.0.0 | **No hace falta** (ver §5). |
| Node / pnpm | 26.14.0 / 12.25.1 | |

## 2. ESM vs CJS → **ESM**

Hechos:
- Todos los paquetes core de Nest 12 son **ESM-only**: `"type": "module"` y `exports` sin condición `require`. ✅ (`npm view`)
- 📄 Guía de migración 11→12: "CommonJS apps keep working because the ESM packages load through `require(esm)`". Pasar la app a ESM es opcional.
- `nest new` (schematics 12) genera **ESM por defecto**: `"type": "module"`, `nodenext`, imports `.js` y Vitest. La plantilla CJS sigue usando Jest. ✅ (código de `@nestjs/schematics@12.0.17`)
- El builder SWC de la CLI decide el formato según el `package.json`: con `"type": "module"` emite `es6` + `resolveFully` y mantiene los import attributes. Sin ese campo emite CommonJS. ✅ (`swc-defaults.js`)
- ✅ En Node 26 una app CJS puede hacer `require('@nestjs/core')` y `require('@fila-ts/nest')` (paquete ESM) sin avisos. Aun así no tiene sentido elegir CJS.

Por qué ESM:
1. Es el camino oficial de Nest 12: plantilla por defecto, Vitest y sin pasar por `require(esm)`. Jest con CJS solo carga Nest 12 en Node ≥ 24.9 (📄 guía de migración).
2. `@fila-ts/core` lo consume Next, que es ESM-native, así que un solo formato sirve para todo y no hay dual package hazard.
3. El generador `prisma-client` de Prisma 7 emite TS/ESM (S1 lo confirma). En ESM se importa directamente.
4. Permite top-level `await` en `main.ts` (✅ se usa en el spike).

Coste: los imports relativos llevan `.js`, no existe `__dirname` (se usa `import.meta.dirname`) y `reflect-metadata` no hace falta importarlo a mano, porque `@nestjs/common` y `@nestjs/core` ya lo importan. Es inofensivo dejarlo en `main.ts`.

## 3. Consumir paquetes del workspace

### Qué se probó

| Variante | Resultado |
|---|---|
| **A. Fuente TS en runtime** (`exports` → `src/index.ts`, sin build) | ❌ Node 26 hace type stripping, pero **no soporta decoradores**: `SyntaxError: Invalid or unexpected token` en `@D class`. Además exige imports `.ts`. El builder SWC de `nest build` solo compila `sourceRoot` (`src/` de la app), así que tampoco transpila `packages/*`. Quedaría un bundler (`builder: rspack`) o un loader (`@swc-node/register`), y en ambos casos dev y prod divergen. Se descartó. |
| **B. Paquetes compilados con tsdown** (`dist/*.js` + `.d.ts`) | ✅ `nest build` (SWC + typeCheck) y `node dist/main.js` funcionan. DI, controladores dinámicos y validación 422 verificados con curl en el puerto 3201. |
| **B + condición `@fila-ts/source`** | ✅ `tsc` (vía `customConditions`) y vitest (vía `ssr.resolve.conditions`) resuelven `src/index.ts`. **Con `dist/` borrado** pasan typecheck, unit y e2e. El runtime de Node no conoce la condición y usa `dist/`. |

**Recomendación: B + condición de fuente.** El runtime siempre usa JS compilado, igual en dev que en prod. El typecheck y
los tests no dependen de compilar antes ni se rompen por un `dist/` obsoleto. En el spike, un e2e falló por eso mismo
contra `dist/` hasta reconstruir `core`; la variante con la condición de fuente no tiene ese problema.

### `package.json` de los paquetes

```jsonc
// packages/core/package.json  (packages/nest es igual, cambiando deps/peers)
{
  "name": "@fila-ts/core",
  "version": "0.0.0",
  "type": "module",
  "sideEffects": false,
  "exports": {
    ".": {
      "@fila-ts/source": "./src/index.ts",   // solo tsc / vitest / (Next, ver nota)
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    },
    "./package.json": "./package.json"
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsdown",
    "dev": "tsdown --watch --no-clean",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": { "zod": "4.6.7" }
}
```

```jsonc
// packages/nest/package.json (extracto)
{
  "name": "@fila-ts/nest",
  "type": "module",
  "exports": { ".": { "@fila-ts/source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "dependencies": { "@fila-ts/core": "workspace:*" },
  "peerDependencies": {
    "@nestjs/common": "^12.0.0", "@nestjs/core": "^12.0.0",
    "reflect-metadata": "^0.2.0", "rxjs": "^7.8.0", "zod": "^4.6.0"
  },
  "devDependencies": { "@nestjs/common": "12.6.3", "@nestjs/core": "12.6.3", "reflect-metadata": "0.2.2",
                       "rxjs": "7.8.2", "zod": "4.6.7", "tsdown": "0.23.8", "typescript": "~6.0.3" }
}
```

> Antes de publicar en npm hay que quitar la condición `@fila-ts/source` del `exports` publicado (con un script
> `prepack` o `publishConfig.exports`), o incluir `src/` en `files`. Si no, un consumidor que active esa condición
> resolvería a un archivo que no existe. Para Next (S3), la condición también permite usar la fuente con
> `transpilePackages` si se añade a `resolve.conditionNames`. Lo decide S3.

### tsdown

```ts
// packages/core/tsdown.config.ts
import { defineConfig } from 'tsdown';
export default defineConfig({ entry: ['src/index.ts'], format: 'esm', platform: 'neutral', dts: true, sourcemap: true });

// packages/nest/tsdown.config.ts
export default defineConfig({
  entry: ['src/index.ts'], format: 'esm', platform: 'node', dts: true, sourcemap: true,
  fixedExtension: false,   // con platform:'node' tsdown 0.23 emite .mjs/.d.mts por defecto
});
```

- ✅ tsdown/oxc **lee `experimentalDecorators`/`emitDecoratorMetadata` del tsconfig del paquete** y emite `__decorateMetadata("design:paramtypes", [...])`.
- ✅ dependencies y peerDependencies quedan externas. El `.d.ts` de `nest` mantiene `import … from "@fila-ts/core"` y no inlinea tipos.
- ⚠️ **tsdown no hace type-check**: un error de tipos real en `packages/nest` pasó el build. Cada paquete necesita `typecheck: tsc --noEmit` en Turbo.
- ⚠️ En watch usa **`--no-clean`**. Con clean, tsdown borra `dist/` al arrancar, `node --watch` reinicia en ese momento, falla con `ERR_MODULE_NOT_FOUND` y deja de vigilar el archivo recreado. ✅ Con `--no-clean` todos los reinicios funcionaron.

## 4. tsconfig y nest-cli

```jsonc
// tsconfig.base.json (raíz)
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "isolatedModules": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "types": ["node"],
    "customConditions": ["@fila-ts/source"]   // tsc lee src/ de los paquetes del workspace
  }
}
```

```jsonc
// packages/core/tsconfig.json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "rootDir": "src", "outDir": "dist" }, "include": ["src"] }

// packages/nest/tsconfig.json   (los flags de decoradores van AQUÍ: tsdown y vitest leen el tsconfig más cercano)
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src", "outDir": "dist",
    "experimentalDecorators": true, "emitDecoratorMetadata": true, "useDefineForClassFields": false
  },
  "include": ["src"]
}
```

```jsonc
// apps/example-api/tsconfig.json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist", "rootDir": ".",
    "experimentalDecorators": true, "emitDecoratorMetadata": true, "useDefineForClassFields": false,
    "strictPropertyInitialization": false,
    "types": ["node", "vitest/globals"]
  },
  "include": ["src", "test", "vitest.config*.ts"]
}
// apps/example-api/tsconfig.build.json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "rootDir": "src", "types": ["node"] },
  "include": ["src"],
  "exclude": ["node_modules", "dist", "test", "**/*.spec.ts"]
}
```

```jsonc
// apps/example-api/nest-cli.json
{
  "$schema": "https://json.schemastore.org/nest-cli",
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": { "builder": "swc", "typeCheck": true, "deleteOutDir": true }
}
```

- ✅ `nest build` → `TSC Found 0 issues` + `SWC Successfully compiled`, con salida plana en `dist/main.js` porque `rootDir: src` en el build.
- No hace falta `.swcrc`. Los defaults de la CLI ya ponen `legacyDecorator`, `decoratorMetadata`, `keepClassNames`, `useDefineForClassFields:false` y `es6` + `resolveFully` en ESM.
- `typeCheck: true` usa `tsconfig.build.json`, que hereda `customConditions` y por tanto typechequea contra la fuente de los paquetes.
- Las apps no compilan `packages/*`. Turbo debe ejecutar `build` con `dependsOn: ["^build"]`.

## 5. Scripts y testing

```jsonc
// apps/example-api/package.json (scripts)
{
  "build": "nest build",
  "start": "node --enable-source-maps dist/main.js",
  "dev": "nest build && concurrently -k -n swc,api \"nest build --watch\" \"node --watch --enable-source-maps dist/main.js\"",
  "typecheck": "tsc --noEmit",
  "test": "vitest run",
  "test:e2e": "vitest run --config vitest.config.e2e.ts"
}
```

**Dev/watch** ✅ (`turbo dev` = `tsdown --watch --no-clean` en cada paquete + `dev` de la app):
- ❌ `nest start --watch` solo vigila `src/` y el `outDir` de la app, así que **no reinicia al cambiar `packages/*/dist`**.
- ⚠️ `nest start --watch --exec "node --watch"` reinicia en ambos casos, pero si cambia la app reinician los dos y hay carreras con `EADDRINUSE`.
- ✅ Con `nest build --watch` + `node --watch dist/main.js`, `node --watch` sigue todo el grafo de módulos, incluido `packages/*/dist` por su realpath del symlink de pnpm. Cada cambio en `core`, `nest` o la app produjo **un** reinicio limpio.

**vitest** ✅ **sin `unplugin-swc`**. Vite 8 transforma con oxc y respeta `emitDecoratorMetadata` del tsconfig más cercano.
Lo comprueban dos casos de DI implícita: `HelloService(registry: ResourceRegistry)` en la app y `ResourceService(registry)` dentro de `packages/nest`.

```ts
// apps/example-api/vitest.config.ts  (unit; e2e igual con include: ['test/**/*.e2e-spec.ts'])
import { defaultServerConditions } from 'vite';   // requiere "vite" como devDependency (pnpm estricto)
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // ¡ssr.resolve, no resolve! Los tests de Node corren en el entorno SSR de Vite.
  // `resolve.conditions` falla con "Failed to resolve entry for package".
  ssr: { resolve: { conditions: ['@fila-ts/source', ...defaultServerConditions] } },
  test: { globals: true, include: ['src/**/*.spec.ts'] },
});
```

```ts
// test/app.e2e-spec.ts (patrón verificado)
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

let app: INestApplication<App>;
beforeAll(async () => {
  const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = ref.createNestApplication();
  await app.init();
});
afterAll(() => app.close());
it('422', () => request(app.getHttpServer()).post('/admin/customers').send({ name: '' }).expect(422));
```

Resultado: 1 test unitario y 7 e2e en verde, tanto contra `dist/` como contra la fuente con `dist/` borrado.

> Fuera de los tests, si un servicio del paquete no puede depender de la metadata, por ejemplo una clase creada sin
> sintaxis de decorador, hay que usar `@Inject(Token)` explícito. Con la configuración anterior, la DI implícita
> funciona en todos los transformadores probados.

## 6. Rutas dinámicas por resource → **(b) un controlador por resource**

| Criterio | (a) un controlador `:resource` | (b) controladores generados en `forRoot` |
|---|---|---|
| Simplicidad | Más simple: una clase y un `registry.get(name)` por handler. | Una factory de unas 60 líneas que aplica los decoradores a mano. |
| 404 de resource desconocido | Hay que lanzarlo a mano (`NotFoundException`). | Lo da el router (`Cannot GET /admin/nope`). |
| Guards/interceptors por resource | Un guard global debe leer `req.params.resource` y despachar por su cuenta. | `UseGuards(...)(Ctrl)` nativo por clase. ✅ `products` devuelve 403 en POST y `customers` no. `SetMetadata('fila:resource')` permite que `Reflector` lea el resource en cualquier guard/interceptor. |
| Swagger | Una sola ruta genérica `/{resource}`. Habría que reescribir el documento. | ✅ Paths por resource (`/admin/customers`, `/admin/customers/{id}`, …). Se podrán añadir `ApiTags`/`ApiBody({ schema: z.toJSONSchema(...) })` por clase. |
| Prefijo configurable | `@Controller()` es estático, así que hace falta `RouterModule.register`. ✅ Funciona. | El path se compone en la factory (`${path}/${resource}`). |
| Conflictos de rutas (`_me`, `_search`) | Dependen del orden de declaración en Express. 📄 Nest 12 añade `routeConflictPolicy`/`routeResolutionStrategy` por este motivo. | No existen: cada resource tiene su prefijo y `_me` va en su propio controlador. |
| Logs de Nest | Un solo `GenericResourceController`. | `CustomersResourceController {/admin/customers}` … (nombre fijado con `Object.defineProperty`). |
| Limitación | Ninguna. | Los resources tienen que conocerse **al definir el módulo**, no de forma async. Se resuelve con `setExtras`: `resources` es un *extra* estático, incluso en `forRootAsync`. |

Se recomienda (b) porque convierte cada resource en rutas reales de Nest: guards, interceptors, throttling, versioning
y Swagger funcionan como en cualquier controlador escrito a mano. Eso encaja con `defineResourceServer(resource, { guards, … })`.
Los handlers siguen siendo genéricos: la factory solo enlaza rutas con un `ResourceService` compartido.

### Prototipo verificado ✅

```ts
// packages/nest/src/fila.module-definition.ts
import { type CanActivate, ConfigurableModuleBuilder, type Type } from '@nestjs/common';
import type { ResourceDefinition } from '@fila-ts/core';

export interface FilaModuleOptions { db: DbClient; getUser?: (req: unknown) => unknown }   // puede ser async
export interface FilaModuleExtras {                                                    // siempre estático
  resources: ResourceDefinition[];
  path?: string;
  isGlobal?: boolean;
  guards?: Record<string, Type<CanActivate>[]>;   // en la API real: defineResourceServer(...)
}
export const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN: FILA_OPTIONS, OPTIONS_TYPE, ASYNC_OPTIONS_TYPE } =
  new ConfigurableModuleBuilder<FilaModuleOptions>()
    .setClassMethodName('forRoot')
    .setExtras<FilaModuleExtras>({ resources: [], path: 'admin', isGlobal: false }, (def) => def)
    .build();
```

```ts
// packages/nest/src/fila.module.ts
@Module({ providers: [ResourceRegistry, ResourceService], exports: [ResourceService, ResourceRegistry] })
export class FilaModule extends ConfigurableModuleClass {
  static override forRoot(options: typeof OPTIONS_TYPE): DynamicModule {
    return FilaModule.withResources(super.forRoot(options), options);
  }
  static override forRootAsync(options: typeof ASYNC_OPTIONS_TYPE): DynamicModule {
    return FilaModule.withResources(super.forRootAsync(options), options);
  }
  private static withResources(
    mod: DynamicModule,
    { resources = [], path = 'admin', isGlobal = false, guards = {} }: Partial<FilaModuleExtras>,
  ): DynamicModule {
    return {
      ...mod,
      global: isGlobal,
      controllers: resources.map((r) => createResourceController(r, path, { guards: guards[r.name] ?? [] })),
      providers: [...(mod.providers ?? []), { provide: FILA_RESOURCES, useValue: resources }],
    };
  }
}
```

```ts
// packages/nest/src/controller.factory.ts
export const FILA_RESOURCE_META = 'fila:resource';

export function createResourceController(
  resource: ResourceDefinition, basePath: string, opts: { guards?: Type<CanActivate>[] } = {},
): Type<unknown> {
  class ResourceController {
    constructor(readonly service: ResourceService) {}
    list(page?: string) { return this.service.list(resource, Number(page ?? 1)); }
    findOne(id: string) { return this.service.findOne(resource, id); }
    create(body: unknown) { return this.service.create(resource, body); }
  }
  Object.defineProperty(ResourceController, 'name', { value: `${pascal(resource.name)}ResourceController` });

  // Sin sintaxis de decorador no hay design:paramtypes, así que la inyección se declara explícita:
  Inject(ResourceService)(ResourceController, undefined, 0);

  const proto = ResourceController.prototype;
  const m = (k: keyof ResourceController) => Object.getOwnPropertyDescriptor(proto, k)!;
  Query('page')(proto, 'list', 0);  Get()(proto, 'list', m('list'));
  Param('id')(proto, 'findOne', 0); Get(':id')(proto, 'findOne', m('findOne'));
  Body()(proto, 'create', 0);       Post()(proto, 'create', m('create'));

  SetMetadata(FILA_RESOURCE_META, resource.name)(ResourceController);
  if (opts.guards?.length) UseGuards(...opts.guards)(ResourceController);
  Controller(`${basePath}/${resource.name}`)(ResourceController);
  return ResourceController;
}
```

```ts
// apps/example-api/src/app.module.ts: provider inyectado (simula PrismaService) vía forRootAsync
FilaModule.forRootAsync({
  resources,                               // extra estático → un controlador por resource
  path: 'admin',
  isGlobal: true,
  guards: { products: [ReadOnlyGuard] },
  imports: [DbModule],
  inject: [DbService],
  useFactory: (db: DbService) => ({ db: db.client }),
}),
```

Verificado con curl y e2e: `GET /admin/customers` → `{data,total}`; `GET /admin/customers/1`; `POST` inválido →
`422 {statusCode, message, errors: {name: [...], email: [...]}}`; `POST` válido → 201; `/admin/nope` → 404;
`POST /admin/products` → 403 por el guard del resource; Swagger lista los paths de los dos resources.
La variante (a) también se probó (`GenericResourceController` + `RouterModule` bajo `/generic`: 200/422/404).

### Validación: `StandardSchemaValidationPipe` de Nest 12

Nest 12 trae `StandardSchemaValidationPipe` y la opción `@Body({ schema })` / `@Query({ schema })` / `@Param('id', { schema })`,
que aceptan zod 4 directamente. 📄 Esto confirma la decisión de no usar `nestjs-zod`. Para nuestro protocolo:
- Por defecto el pipe lanza **400 con `message: string[]`**. Para obtener `422 { statusCode, message, errors: { campo: [...] } }`
  (formato Refine) hay que pasar `exceptionFactory(issues)`, o validar en el servicio con `schema.safeParse` como hace el spike.
- Con (b) se puede aplicar `Body({ schema: resource.schema })(proto, 'create', 0)` por resource y usar el pipe nativo.
  Con (a) no se puede, porque el schema se fija al decorar. Es otra razón a favor de (b).

## 7. Biome 2.6 con decoradores

```jsonc
// biome.json (extracto verificado)
{
  "javascript": {
    "parser": { "unsafeParameterDecoratorsEnabled": true },   // si no: parse error "Decorators are not valid here"
    "formatter": { "quoteStyle": "single" }
  },
  "overrides": [
    {
      "includes": ["apps/example-api/**", "packages/nest/**"],
      "linter": { "rules": { "style": { "useImportType": "off" } } }
    }
  ]
}
```

- ⚠️ **`useImportType` es peligrosa en Nest.** Marca `import { ResourceRegistry }` como "only used as types" cuando solo
  aparece como tipo de un parámetro del constructor, y ofrece un *safe fix* a `import type`. Ese fix elimina la referencia en
  `design:paramtypes` (queda `Object`) y **rompe la DI en runtime**. La regla no tiene ninguna opción que reconozca decoradores, así que
  hay que desactivarla en todo el código Nest (apps y `packages/nest`) o en cualquier carpeta con decoradores.
- ✅ `biome check --write` (formato y organizeImports) no rompió nada: build y tests siguieron en verde.
- Ruido menor: `complexity/noThisInStatic` marca `super.forRoot()` en el override del módulo. Su fix cambia `super` por el nombre de la clase base, así que es inocuo o se puede desactivar en ese archivo.
- Biome necesita un `.gitignore` en la raíz si `vcs.useIgnoreFile` está activo. El repo ya lo tiene.

## 8. Sorpresas y limitaciones (Nest 12 vs 11, y del toolchain)

1. **ESM-only.** CJS sigue funcionando vía `require(esm)` (Node ≥ 20.19 / 22.12). Jest con CJS necesita Node ≥ 24.9 (`ERR_REQUIRE_ASYNC_MODULE`). 📄
2. **TypeScript 6 obligatorio** para `@nestjs/cli`/`schematics` 12. TS 7 es `latest` en npm, así que un `pnpm add -D typescript` sin versión instala el que no toca.
3. **`nest build` con SWC solo compila `sourceRoot`.** Los paquetes del workspace no se transpilan, así que deben estar compilados (o usar `builder: rspack`, que es el default de los monorepos *de Nest*; aquí no aplica porque usamos un workspace pnpm con una sola app Nest).
4. **`nest start --watch` no ve cambios en `node_modules`/workspace** → `node --watch` (§5).
5. **Validación nativa con Standard Schema** (`StandardSchemaValidationPipe`, `@Body({ schema })`). Por defecto devuelve 400 y una lista de strings; necesitamos `exceptionFactory` para 422 y el formato Refine. 📄✅
6. **Orden de lifecycle hooks por nivel de jerarquía** (`onModuleInit`, …). Afecta si `FilaModule` depende de que Prisma conecte antes. 📄
7. `@Optional()` ya no se hereda en subclases con constructor propio. 📄
8. `ConsoleLogger` trata los objetos finales como params estructurados (`structuredParams`). 📄
9. Express 5.3 (`platform-express` 12.6.3) usa la sintaxis de `path-to-regexp` 8: los comodines llevan nombre (`*splat`). No nos afecta con rutas `:resource/:id`.
10. **pnpm 12**:
    - `@swc/core` necesita `allowBuilds: { "@swc/core": true }`; sin él, `ERR_PNPM_IGNORED_BUILDS`.
    - `tsdown` pide el permiso `skills`. Se denegó con `pnpm approve '!tsdown'`, que deja `permissions.tsdown.skills: false`.
    - Las versiones publicadas hace menos de un día (Biome 2.6.10) quedan bloqueadas por *minimum release age*, y pnpm añade `minimumReleaseAgeExclude`. En WP0.1 conviene fijar Biome 2.6.9 o aceptar la excepción.
11. `@nestjs/swagger` 12.1.3 funcionó sin `class-validator` ni `class-transformer` instalados.
12. El tipo inferido de `ConfigurableModuleBuilder` con `setExtras` es `Options & Partial<Extras>`, así que los extras llegan como opcionales a `forRoot`. Si `resources` debe ser obligatorio, hay que validarlo en runtime o declarar una firma propia de `forRoot`.

## 9. Riesgos

| Riesgo | Mitigación |
|---|---|
| Error de tipos en un paquete que tsdown no detecta | `typecheck` (`tsc --noEmit`) por paquete en `turbo typecheck`, y que el gate lo exija. |
| Fuente y `dist/` desincronizados (tests en verde que en runtime fallan, o al revés) | Tests y typecheck usan la fuente (`@fila-ts/source`). Turbo `build` con `^build`. En dev, `tsdown --watch` siempre activo. |
| La condición `@fila-ts/source` se filtra al paquete publicado | Quitarla en `prepack`/`publishConfig` (tarea de 3.7 Release). |
| Alguien aplica el fix de `useImportType` y rompe la DI | Override de Biome (§7) y un test e2e que arranque `AppModule` (detecta cualquier fallo de DI). |
| Cambios de oxc o SWC en la emisión de metadata | Los tests de DI implícita del spike pasan a WP0.1 como smoke test. En el código de librería, preferir `@Inject(Token)` explícito cuando no haya un motivo para no hacerlo. |
| Prisma 7 ESM + SWC: el cliente generado en `src/generated` lo compila SWC como parte de la app | Lo confirma S1. Si se genera fuera de `src/`, debe ser un paquete compilado o vivir dentro de `src/`. |
| Resources dinámicos de verdad (cargados en runtime) | Con (b) no se puede. Ningún caso de uso previsto lo necesita: los resources son código. |

## 10. Checklist para WP0.1

- [ ] `tsconfig.base.json` de §4. `packages/nest` y las apps Nest con flags de decoradores.
- [ ] Exports con `@fila-ts/source`, `tsdown` (`platform: neutral` en core, `node` + `fixedExtension: false` en nest), `dev: tsdown --watch --no-clean`.
- [ ] `nest-cli.json` con `builder: swc`, `typeCheck: true`. `dev` con `nest build --watch` + `node --watch`.
- [ ] vitest con `ssr.resolve.conditions` y `vite` como devDependency. Sin `unplugin-swc`.
- [ ] Biome con `unsafeParameterDecoratorsEnabled` y el override de `useImportType`.
- [ ] `pnpm-workspace.yaml` con `allowBuilds: { "@swc/core": true }` y `permissions.tsdown.skills: false`.
- [ ] Turbo: `build` con `dependsOn: ["^build"]`; `typecheck` y `test` sin dependencia de build (leen la fuente); `dev` persistente.
