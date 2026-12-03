# Spike S3 — Next 16 + Refine 5 + paquete UI (`@fila-ts/react`)

> Fecha: 2026-12-03. Estado: **verificado ejecutando** (mini monorepo pnpm desechable, no mergeado).
> Resultado: **el stack funciona sin bloqueos**. 29/29 comprobaciones e2e (Playwright + Chrome headless) en verde en
> `next dev` (Turbopack, consumiendo el paquete desde fuente) y en `next build && next start` (consumiendo el
> **tarball de `pnpm pack`**, o sea, exactamente lo que se publicaría en npm).

## 0. Versiones verificadas

| Paquete | Versión | Notas |
|---|---|---|
| Node / pnpm | 26.14.0 / 12.25.1 | |
| `next` | 16.5.0 | Turbopack por defecto; `create-next-app` activa `cacheComponents` + `partialPrefetching` (ver §6) |
| `react` / `react-dom` | 19.3.1 | `@types/react` 19.3.3 |
| `typescript` | 6.0.3 | |
| `tailwindcss` / `@tailwindcss/turbopack` | 4.3.5 | create-next-app 16.5 ya **no usa PostCSS**: usa el loader `@tailwindcss/turbopack` |
| `shadcn` CLI | 4.24.0 | `init -d` → estilo `base-nova` (**Base UI**), paquete `cn` en vez de clsx + tailwind-merge |
| `@refinedev/core` | 5.0.12 | |
| `@refinedev/nextjs-router` | 7.0.5 | import `@refinedev/nextjs-router/app` |
| `@refinedev/react-hook-form` | 5.0.4 | |
| `@refinedev/react-table` | 6.0.1 | + `@tanstack/react-table` **8.21.3** (npm `latest` es 9.3.1: fijar `8.21.x`) |
| `@tanstack/react-query` | 5.108.4 | |
| `react-hook-form` | 7.92.0 | |
| `zod` / `@hookform/resolvers` | 4.6.7 / 7.0.10 | `zodResolver` funciona con zod 4 |
| `tsdown` | 0.23.8 | rolldown 1.3.4 |
| `next-themes` / `sonner` | 0.4.6 / 2.0.8 | |
| `radix-ui` / `@base-ui/react` | 1.8.1 / 1.9.0 | |
| `cn` | 0.5.2 | de shadcn; sustituto directo de clsx + tailwind-merge |

`pnpm peers check` → **"No peer dependency issues found"**. Hay una sola copia de `react`, `@refinedev/core`,
`@tanstack/react-query`, `@tanstack/react-table`, `react-hook-form`, `next-themes` y `sonner`. Las dos últimas
dependencias de la lista vienen como `dependencies` (no peers) de `@refinedev/react-hook-form` y `@refinedev/react-table`,
así que conviene fijarlas en el host en el mismo rango para que pnpm las deduplique. Verificado: los peers que resuelve
el paquete instalado desde el tarball son las mismas rutas del store que las del host.

## 1. Refine 5 en Next 16.5 + React 19.3, con un catch-all

**Funciona.** `<Refine>` vive en un client component montado desde `app/admin/layout.tsx`, y un único
`app/admin/[[...slug]]/page.tsx` sirve list, create, edit y show de todos los resources.

### Cómo resuelve Refine la ruta
`routerProvider.parse()` (`@refinedev/nextjs-router/app`) hace `matchResourceFromRoute(usePathname(), resources)`:
compara el **pathname completo** con las rutas declaradas en `resources`. **No usa los params de Next**, así que la
estructura de archivos da igual y el catch-all no necesita parsear `slug`. Cuando dos rutas coinciden, `pickMatchedRoute`
prefiere el segmento no parametrizado, de modo que `/admin/products/create` gana a `/admin/products/:id`
(verificado: `create` → `action=create` y `/admin/products/7` → `action=show, id="7"`).

### Declaración de resources (verificada)
```ts
// packages/react/src/panel/fila-panel.tsx
export function toRefineResources(basePath: string, resources: FilaResource[]): ResourceProps[] {
  return resources.map((r) => ({
    name: r.name,
    list:   `${basePath}/${r.name}`,
    create: `${basePath}/${r.name}/create`,
    edit:   `${basePath}/${r.name}/:id/edit`,
    show:   `${basePath}/${r.name}/:id`,
    meta: { label: r.label },
  }));
}
```
Con esto funcionan, sin nada más:
- `useResourceParams()` → `{ resource, action, id }`, que es lo que usa la página para elegir la vista.
- `useNavigation()` (`create`, `edit`, `listUrl`) y `useLink()`; la navegación es client-side, sin recarga completa.
- `useBreadcrumb()` → `Products`, `Products / Create`, `Products / Edit`.
- Deep links y recargas: `/admin/products/3/edit` carga el registro y rellena el form.

### Estructura (verificada)
```
app/
  layout.tsx                 # <Providers> del host: ThemeProvider (next-themes) + <FilaToaster/>
  admin/
    layout.tsx               # Server Component → <AdminPanel>{children}</AdminPanel>
    admin-panel.tsx          # "use client": importa el registry de resources y renderiza <FilaPanel>
    [[...slug]]/page.tsx     # export default () => <FilaPage />
```
```tsx
// app/admin/admin-panel.tsx
"use client";
// Los resources llevan schemas zod (y luego closures): NO son serializables y no pueden pasar como
// props desde un Server Component. Se importan desde un módulo cliente.
import { FilaPanel } from "@fila-ts/react";
import { resources } from "@/resources";

export function AdminPanel({ children }: { children: React.ReactNode }) {
  return <FilaPanel basePath="/admin" apiUrl="/api/mock" resources={resources}>{children}</FilaPanel>;
}
```
```tsx
// packages/react/src/panel/fila-panel.tsx (extracto)
export function FilaPanel({ basePath = "/admin", apiUrl, resources, children, fallback = null }: Props) {
  const dataProvider = React.useMemo(() => filaDataProvider(apiUrl), [apiUrl]);
  const refineResources = React.useMemo(() => toRefineResources(basePath, resources), [basePath, resources]);
  return (
    <PanelContext.Provider value={{ basePath, resources }}>
      {/* Obligatorio con cacheComponents: parse() llama a usePathname()/useSearchParams() */}
      <React.Suspense fallback={fallback}>
        <Refine dataProvider={dataProvider} routerProvider={routerProvider}
          notificationProvider={sonnerNotificationProvider} resources={refineResources}
          options={{ syncWithLocation: true, warnWhenUnsavedChanges: true, disableTelemetry: true }}>
          {children}
        </Refine>
      </React.Suspense>
    </PanelContext.Provider>
  );
}
```
Sin ese `<Suspense>`, `next build` falla con `Route "/admin/[[...slug]]": Next.js encountered URL data usePathname() in a Client
Component outside of <Suspense>` (digest `CLIENT_HOOK_DYNAMIC`). **Lo pone el paquete**, así que el host no tiene que
acordarse. La ruta queda como `◐ Partial Prerender`: shell estático + contenido en streaming.

## 2. Data provider, `useTable` y `useForm`

### Data provider mínimo (verificado)
```ts
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // contrato del servidor { statusCode, message, errors: { campo: string[] } } = HttpError de Refine
    throw { statusCode: res.status, message: body?.message ?? res.statusText, errors: body?.errors } satisfies HttpError;
  }
  return body as T;
}
// getList: ?page=&perPage=&sort=-a,b&filters=<CrudFilters JSON>   (pagination.currentPage / pageSize en Refine 5)
```
El mock fue un route handler de Next (`app/api/mock/[resource]/route.ts`), que no requiere CORS ni el puerto 3102.

### `useTable` (`@refinedev/react-table` 6 + TanStack v8) — verificado
```ts
const { reactTable, refineCore } = useTable<Row>({
  columns, // ColumnDef con meta: { filterOperator: "eq" | "contains" }
  refineCoreProps: { resource, syncWithLocation: true, pagination: { pageSize: 5 },
                     sorters: { mode: "server" }, filters: { mode: "server" } },
});
```
- Paginación, orden y filtros (`eq` y `contains`) llegan al servidor y se reflejan en la URL con formato `qs`:
  `?pageSize=5&currentPage=1&sorters[0][field]=name&sorters[0][order]=desc&filters[0][field]=status&filters[0][operator]=eq&filters[0][value]=archived&filters[1][field]=name&filters[1][operator]=contains&filters[1][value]=2`
- Al cambiar un filtro, la página vuelve a 1. **Recargar restaura el estado completo** desde la URL (filtros, orden, página e inputs).
- `useDelete` invalida la lista tras borrar.
- Nota: el formato de la URL del **navegador** es el de Refine (qs), independiente del protocolo HTTP hacia Nest, que lo define nuestro data provider.

### `useForm` (`@refinedev/react-hook-form` 5) + `zodResolver` — verificado
```tsx
const { refineCore: { onFinish, formLoading }, register, handleSubmit, formState: { errors } } =
  useForm<Values, HttpError, Values>({
    resolver: zodResolver(resource.schema),
    refineCoreProps: { resource: resource.name, action, id, redirect: "list" },
  });
const uid = React.useId(); // ids únicos: ver §6 (Activity)
<form onSubmit={handleSubmit((v) => onFinish(v).catch(() => {}))}>
```
- Errores de cliente (zod 4): "At least 2 characters" y "Price is required".
- **Errores del servidor**: un 422 con `errors: { name: ["Name already exists (server)"] }` aparece bajo el campo `name`.
  Refine solo mapea claves que estén **en las variables enviadas**; en campos anidados, la clave debe ser el path
  plano (`customer.id`).
- La notificación de error y la de éxito salen por nuestro `notificationProvider` basado en sonner. El create correcto redirige a la lista.
- `onFinish` **rechaza** la promesa con el `HttpError`. Sin el `.catch`, aparece un `[pageerror] Object` (unhandled rejection).
- Tipado: `zodResolver(schema)` contra `useForm<Record<string, unknown>>` genérico necesitó un cast. En el paquete real
  conviene tipar `useForm<z.input<S>, HttpError, z.output<S>>` a partir del schema del resource.

### Warnings y compatibilidad
Ningún warning de React 19, Next 16, StrictMode (activo por defecto en App Router dev) ni Turbopack en todo el flujo. En
consola solo aparece el `422` de red, que es esperado.

## 3. Paquete UI: precompilado (tsdown) vs. fuente (`transpilePackages`)

**Recomendación: los dos, cada uno donde toca, mediante export conditions.**
- **En el monorepo, en dev**: condición `development` → `src/*.tsx`. Turbopack transpila **automáticamente** los
  paquetes del workspace, así que **no hace falta `transpilePackages`** (lo dice la doc de Next 16.5 y está verificado).
  Hay HMR y Fast Refresh, y no hay que correr `tsdown --watch`.
- **`next build` y npm**: `default` → `dist/*.js`, precompilado con tsdown. Verificado: si se borra `dist`, `next build`
  falla con `Can't resolve '@fila-ts/react'`, lo que prueba que el build usa `dist`. Turbo necesita `dependsOn: ["^build"]`.
- **Al publicar**, `publishConfig.exports` quita la condición `development` y los `types` a `src`. `pnpm pack` lo aplica,
  y lo verifiqué inspeccionando el `package.json` del tarball. Los consumidores npm **no necesitan `transpilePackages`**.
- Se descarta (b) «solo fuente» para npm: obligaría a cada host a poner `transpilePackages`, y no da d.ts estables.

### `packages/react/package.json` (verificado)
```jsonc
{
  "name": "@fila-ts/react",
  "type": "module",
  "sideEffects": ["*.css"],
  "files": ["dist", "styles.css"],          // + "src" si queremos que los sourcemaps resuelvan (ver riesgos)
  "exports": {
    ".": { "types": "./src/index.ts", "development": "./src/index.ts", "default": "./dist/index.js" },
    "./styles.css": "./styles.css",
    "./package.json": "./package.json"
  },
  "publishConfig": {
    "exports": {
      ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
      "./styles.css": "./styles.css",
      "./package.json": "./package.json"
    }
  },
  "scripts": { "build": "tsdown", "typecheck": "tsc --noEmit" },
  "peerDependencies": {
    "@refinedev/core": "^5.0.12", "@refinedev/nextjs-router": "^7.0.5", "@refinedev/react-hook-form": "^5.0.4",
    "@refinedev/react-table": "^6.0.1", "@tanstack/react-query": "^5.81.5", "@tanstack/react-table": "^8.21.0",
    "next": ">=16.0.0", "next-themes": "^0.4.6", "react": "^19.0.0", "react-dom": "^19.0.0",
    "react-hook-form": "^7.60.0", "sonner": "^2.0.0", "zod": "^4.0.0"
  },
  "dependencies": { "@base-ui/react": "1.9.0", "@hookform/resolvers": "7.0.10", "class-variance-authority": "0.7.1", "cn": "0.5.2" }
}
```
Regla: todo lo que tenga **contexto o estado global** (react, next, refine, react-query, react-table, rhf, next-themes,
sonner, zod) va como **peer**. Si se duplicara, se romperían los providers, `useTheme()` y `toast()`. tsdown
externaliza automáticamente `dependencies` y `peerDependencies`.

### `tsdown.config.ts` (verificado)
```ts
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "neutral",
  dts: true,
  sourcemap: true,
  clean: true,
  // OBLIGATORIO: un archivo de salida por módulo. En modo bundle rolldown ELIMINA "use client"
  // (verificado: 0 directivas en el index.js bundleado). Con unbundle, cada archivo conserva la suya.
  unbundle: true,
  inputOptions: {
    onLog(level, log, handler) {
      if (log.code === "MODULE_LEVEL_DIRECTIVE") return; // falso aviso: en unbundle sí se preservan
      handler(level, log);
    },
  },
});
```
La salida (`.js` + `.d.ts` porque el paquete es `"type": "module"`) queda con `"use client"` como primera línea en cada
módulo interactivo. Los que no lo llevan (`input.js`, `data-provider.js`, `index.js`) son importables desde Server
Components. Verificado: la home es un Server Component que renderiza `Button`, `ModeToggle` y un diálogo del paquete.

### Tailwind v4: `@source`
Sin `@source`, Tailwind **no** detecta las clases del paquete. Verificado: `.bg-sidebar`, `hover:bg-primary/90` y
`-translate-1/2` faltan en el CSS final. Ni siquiera las detecta en el workspace, porque `node_modules` está ignorado.

**Patrón recomendado**: el paquete publica su propio `styles.css` con rutas **relativas a sí mismo**, y el host solo
lo importa. Así no hay que adivinar rutas de `node_modules`, y funciona igual con symlink de workspace que con una
instalación real desde tarball (ambos casos verificados):
```css
/* packages/react/styles.css */
@source "./src";   /* dev desde fuente (en npm no existe: Tailwind lo ignora sin error, verificado) */
@source "./dist";
```
```css
/* apps/web/src/app/globals.css (lo que genera shadcn init + 1 línea) */
@import "tailwindcss";
@import "tw-animate-css";
@import "shadcn/tailwind.css";
@import "@fila-ts/react/styles.css";   /* ← única línea que añade el host */

@custom-variant dark (&:is(.dark *));
@theme inline { --color-primary: var(--primary); --radius-md: calc(var(--radius) * 0.8); /* … (shadcn) */ }
:root { --primary: oklch(0.205 0 0); --radius: 0.625rem; /* … */ }
.dark { --primary: oklch(0.922 0 0); /* … */ }
```
La alternativa `@source "../../node_modules/@fila-ts/react/dist";` en el `globals.css` del host también funciona,
pero depende de la profundidad de carpetas.

**Tokens del host → componentes del paquete (verificado)**: el botón del paquete y el del host (`bg-primary`)
tienen el mismo color computado. Al inyectar `:root { --primary: oklch(0.6 0.25 25); --radius: 0 }`, el botón del paquete
pasa a `oklch(0.6 0.25 25)` y a `border-radius: 0px`. Funciona porque shadcn usa `@theme inline`
(`.bg-primary { background-color: var(--primary) }`), así que **el paquete no debe definir tokens propios**: solo usa
las utilidades semánticas (`bg-primary`, `text-muted-foreground`, `rounded-md`, `bg-sidebar`…).
⚠️ En los tests hay que esperar ~300 ms tras cambiar tokens, porque los botones llevan `transition-all`. Sin esa espera,
el primer intento dio un falso negativo.

### HMR (dev desde fuente)
- Editar `src/theme/mode-toggle.tsx`, que solo exporta componentes → **Fast Refresh sin recarga**, con el estado conservado.
- Editar `src/ui/button.tsx`, que exporta `Button` **y** `buttonVariants` → el cambio se aplica, pero con **recarga completa**.
  Una clase nueva (`bg-emerald-600`) se generó al vuelo gracias a `@source "./src"`.
- **Regla para WP1.4**: cada módulo del paquete exporta solo componentes. `cva` y los helpers van en archivos
  aparte (`button-variants.ts`).

## 4. Primitivos: **Base UI** (recomendado) vs. Radix

| | Base UI (`@base-ui/react` 1.9) | Radix (`radix-ui` 1.8) |
|---|---|---|
| shadcn 4.24 | **default**: `init -d` → `base-nova`; el prompt marca «Base UI (Recommended)» | opción `--base radix` |
| Combobox (belongsTo buscable) | nativo | **no existe**: el `combobox.tsx` de shadcn para la base *radix* importa `@base-ui/react` |
| refine-ui | — | new-york (`@radix-ui/react-*` sueltos), 15 usos de `asChild` |
| tablecn / shadcn-admin | tablecn trae las dos bases | shadcn-admin usa radix |
| Tamaño (AlertDialog aislado, min+gz, react externo) | 21.1 kB | 13.4 kB |
| Composición | prop `render` (`useRender` 1.7 kB gz) | `asChild` / `Slot` (1.5 kB gz) |

**Recomiendo Base UI** para los primitivos internos de `@fila-ts/react`:
1. Es la dirección de shadcn: un host nuevo creado con `shadcn init` ya tiene Base UI instalado, así que no
   añadimos otra librería de primitivos a su bundle.
2. Necesitamos Combobox y Autocomplete (belongsTo, filtros, global search). Con Radix acabaríamos cargando Base UI de
   todos modos, o `cmdk`.
3. Base UI 1.x es estable y está activamente mantenido; Radix publica a un ritmo menor.
4. Coexistencia verificada: en la misma página conviven el botón Base UI del host, el botón y el AlertDialog Radix del
   paquete y el AlertDialog Base UI del paquete, sin conflictos de foco, portal ni estilos. La compatibilidad con el host
   depende solo de los **tokens**, no de qué librería de primitivos use el host.

Coste: hay que portar los compuestos de refine-ui (`asChild` → `render`, y `data-[state=open]` → `data-open` /
`data-starting-style` en las animaciones). Una AlertDialog suelta pesa más en Base UI, pero sus internals se comparten
entre componentes, así que la diferencia se amortiza en un panel completo.
**Tip**: los fuentes de `shadcn-ui/apps/v4/registry/bases/*` usan clases placeholder (`cn-button-variant-default`) que el
CLI resuelve según el estilo. Para copiar primitivos al paquete, conviene generarlos con `shadcn add` en una app scratch
con `base-nova` y copiar el resultado ya resuelto (como el `button.tsx` que generó `init`).

## 5. Dark mode y toasts sin duplicar providers

**Funciona.** Regla: **el host monta los providers y el paquete solo los consume** (peers).
- `next-themes`: el host monta `<ThemeProvider attribute="class">` en su layout raíz, y el `ModeToggle` del paquete
  (`useTheme()`) lo controla. Verificado: `html.dark` se activa y los tokens cambian.
  Para no romper la hidratación, el valor del tema se pinta solo tras hidratar, con `useSyncExternalStore(() => () => {}, () => true, () => false)`.
  Sin eso, apareció `Hydration failed because the server rendered text didn't match`.
- `sonner`: hay **un solo** `<Toaster>`, el `<FilaToaster>` del paquete (wrapper estilo shadcn con tokens y `useTheme`),
  montado **una vez** en el layout del host. Tanto el `toast()` que importa el host como el `notificationProvider`
  del paquete pintan en ese Toaster, porque comparten la instancia de `sonner`. `FilaPanel` **no** debe montar otro Toaster.
  Si el host ya tiene el `<Toaster>` de shadcn, basta con no montar `FilaToaster`.

## 6. Sorpresas y limitaciones

1. **`create-next-app` 16.5 activa `cacheComponents: true` y `partialPrefetching: true`**, con dos consecuencias:
   - Los hooks de URL deben estar bajo `<Suspense>` (resuelto dentro de `FilaPanel`, §1). La alternativa es `export const instant = false`.
   - **Activity**: al navegar, Next **no desmonta** la ruta anterior, sino que la deja montada y oculta
     (`display: none !important`). Con el catch-all, cada URL (`/admin/products`, `/admin/products/create`…) es una instancia
     distinta de la página, así que en el DOM conviven varias tablas o forms ocultos. Consecuencias:
     **no usar `id` estáticos** (aparecieron `#name` duplicados; se resolvió con `useId`), y en Playwright hay que usar
     selectores `:visible`. Los efectos se limpian al ocultarse, así que las queries no siguen activas. Volver a abrir
     create tras guardar mostró el form vacío. Ojo con «atrás» hacia un edit oculto: puede mostrar estado de form anterior.
     `<Refine>` está en el layout, así que es una sola instancia y no se ve afectado.
2. **Las definiciones de resources no cruzan la frontera RSC** (llevan zod y closures). El registry se importa en un
   módulo `"use client"` (§1). Esto encaja con el plan («admin client-rendered»).
3. **tsdown en modo bundle borra `"use client"`**: `unbundle: true` es obligatorio (§3).
4. **shadcn 4.24 cambió de base**: Base UI por defecto, el paquete `cn` (`import { cn } from "cn"`) y `@import "shadcn/tailwind.css"`.
   El paquete debería usar también `cn` (0.5.2, cero deps).
5. **Tailwind ya no va por PostCSS** en create-next-app 16.5: `turbopack.rules["*.css"].loaders = ["@tailwindcss/turbopack"]`.
   No afecta a `@source`.
6. `LayoutProps` y `RouteContext` son tipos globales generados: hay que ejecutar `next typegen` (o `next dev` / `next build`) antes de `tsc --noEmit` en CI.
7. `onFinish` de `useForm` rechaza en error: hay que añadir `.catch` (§2).
8. TanStack Table: npm `latest` es la v9, así que hay que **fijar `8.21.x`**, o `@refinedev/react-table` no casa.
9. `next.config` final: el de `create-next-app` tal cual. **No hace falta `transpilePackages`** ni para el workspace ni para npm.

## 7. Riesgos

| Riesgo | Mitigación |
|---|---|
| Activity (cacheComponents) deja instancias ocultas de páginas de Refine: estado viejo al volver atrás, ids duplicados | `useId` siempre; `key` del form por `action+id`; si molesta, `refetchOnMount` en edit o `instant = false`. Revisar en WP1.6. |
| El build del paquete solo se ejercita en `next build`; en dev se usa la fuente | `turbo build` con `dependsOn: ["^build"]` + un smoke e2e en CI contra `next start` (lo hicimos aquí contra el tarball). |
| Sourcemaps de `dist` apuntan a `../../src`, que no se publica | Publicar `src` en `files` (recomendado: es barato y da mejor debugging), o `sourcemap: false`. |
| Refine sin releases desde 2026-04 | Sigue aislado en `src/{data,panel}`; en este spike no apareció ninguna incompatibilidad con Next 16.5 ni React 19.3. |
| `react-hook-form` y `@tanstack/react-table` son `dependencies` (no peers) de los adapters de Refine | Fijar el mismo rango en host y paquete; `pnpm peers check` y `pnpm why` en CI. |
| Portar refine-ui (Radix) a Base UI cuesta tiempo en WP1.4/1.5 | Partir de los primitivos `base-nova` de shadcn y portar solo los compuestos (`asChild` → `render`). |

## 8. Reproducción

El spike vivió en `spike/` (excluido de git, no se mergea):
- `apps/web`: `create-next-app@16.5.0 --ts --tailwind --app --src-dir` + `shadcn@4.24.0 init -d`.
- `packages/react`: el paquete descrito arriba.
- `e2e.mjs`: script de `playwright-core` 1.65.2 con `channel: "chrome"`.

Comandos: `pnpm --filter @fila-ts/react build && pnpm --filter web dev` (puerto 3101) y `node e2e.mjs`. Para el modo
npm: `pnpm pack` + `"@fila-ts/react": "file:../../fila-react.tgz"` + `next build && next start -p 3101`.
