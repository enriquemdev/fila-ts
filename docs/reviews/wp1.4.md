# Revisión WP1.4 · Primitivos UI + admin shell

- **Alcance**: `main..wp/1.4-ui-shell` (`7e2c082..776af98`): `packages/react/src/{ui,layout,theme}/**`,
  `packages/react/{package.json,styles.css,vitest.config.ts,test/setup.ts,README.md}`, `/ui-kit` en
  `apps/example-web` y la desviación WP1.4 de `docs/WORKPLAN.md`.
- **Revisor**: subtarea Opus nueva, que no implementó WP1.4. Fecha: 2026-12-04.
- **Veredicto**: **merge después de corregir B1**. Los I se resuelven en este WP o en el que se indica.

## 1. Qué verifiqué (además de build/typecheck/lint/test/e2e, que corre el orquestador)

Usé probes temporales, que **no** están en el commit:
- **Build del paquete** (`tsdown`): ¿se conserva `"use client"` módulo a módulo en `dist/`?
- **Tailwind sobre `dist/` frente a `src/`**: compilé el `globals.css` del host con `@tailwindcss/node`, escaneando por separado `packages/react/src` y `packages/react/dist`, y comparé las reglas generadas.
- **Test vitest temporal** (jsdom) con tres casos:
  - el shell no controlado con `onSidebarOpenChange`;
  - `Ctrl+B` dentro de un `<textarea>`;
  - hidratación del shell completo (`themeToggle={{ mode: 'menu' }}`) + `FilaToaster`, con `theme=dark` en `localStorage`.
- **`next dev` en :3540 + Playwright (Chrome headless)** sobre `/ui-kit`:
  - colapsar el sidebar y recargar;
  - skip link;
  - navegar a `/admin` y volver (instancia oculta por Activity);
  - sheet móvil a 390 px.

  El servidor se paró al terminar.
- **Comparación con la rama WP1.3** (`wp/1.3-data-provider-panel`): `index.ts`, `package.json`, `FilaPanel`, `MinimalLayout` y `PanelLink`.
- **Comparación con el registry de shadcn** (`source-projects/shadcn-ui`, `bases/base/ui` y `packages/shadcn/src/styles/transform-style-map.ts`) y con los componentes que generó el CLI en `apps/example-web/src/components/ui`.

## 2. Hallazgos

### B — bloqueantes

**B1. `onSidebarOpenChange` sin `sidebarOpen` congela el sidebar, y el test lo oculta.**
`packages/react/src/ui/sidebar.tsx:52` (lo expone `AdminShell`, `layout/admin-shell.tsx:42-44`)
- **Qué pasa**: `setOpen` llama a `setOpenProp` **o** a `_setOpen`, nunca a los dos. Si el host pasa solo `onSidebarOpenChange`, la cookie se escribe pero el estado interno no cambia. Casos típicos: un host que quiere observar el estado o persistirlo, como hará `FilaPanel`.
- **Escenario** (probe): `<AdminShell onSidebarOpenChange={fn}>` → clic en "Toggle sidebar":
  - `fn(false)` se llama;
  - `data-state` sigue en `expanded`, así que el sidebar no se pliega;
  - la cookie queda en `fila_sidebar_state=false`, desincronizada del estado real.
- **Por qué el test no lo detecta**: `layout/admin-shell.test.tsx:81-89` ("toggles the desktop sidebar…") usa exactamente esa combinación y solo comprueba que se llamó al callback. Pasa aunque el sidebar no se mueva.
- **Fix**:
  - en `SidebarProvider`, controlado = `openProp !== undefined`;
  - si no está controlado, actualizar `_setOpen` **y** llamar a `onOpenChange`;
  - el test debe comprobar `data-state === 'collapsed'` en modo no controlado, y que en modo controlado no cambia sin el prop.

  Es una desviación del upstream: márquese con `// fila-ts:`.

### I — importantes

**I1. El estado del sidebar no persiste entre recargas.**
`ui/sidebar.tsx:59`, `README.md:167`
- **Qué pasa**: la cookie se escribe, pero nadie la lee:
  - el shell no la lee en cliente;
  - `/ui-kit` no la lee;
  - el README solo dice que "a server layout can read it".

  Con `cacheComponents`, leer `cookies()` en el layout lo vuelve dinámico y exige un `<Suspense>`, y el panel es un client component bajo el `<Suspense>` de `FilaPanel`.
- **Escenario** (Playwright): plegar el sidebar → recargar → aparece `expanded`, con la cookie en `false`.
- **Fix**, uno de los dos:
  - documentar y probar el patrón compatible con `cacheComponents`: un server component bajo `<Suspense>` que hace `await cookies()` y pasa `defaultSidebarOpen` al client layout del panel. WP1.3 lo necesitará;
  - o, si `defaultSidebarOpen` es `undefined`, leer la cookie en cliente tras hidratar (`useHydrated`), aceptando un frame de transición.

  Si se elige el segundo, decidirlo con WP1.3.

**I2. `cn-font-heading` es un marcador sin efecto: el `--font-heading` del host no llega a los títulos.**
`ui/dialog.tsx:108`, `ui/sheet.tsx:100`, `ui/card.tsx:40`, `ui/alert-dialog.tsx:104`, `ui/empty.tsx:47`
- **Qué pasa**:
  - `cn-font-heading` es un marcador del registry que el CLI de shadcn sustituye por `font-heading` (`transform-style-map.ts`, `ALLOWLIST`);
  - el `card.tsx:40` que generó el CLI en `apps/example-web` ya lo trae como `font-heading`;
  - el paquete lo dejó tal cual y el host no define `.cn-font-heading`.
- **Escenario**: el host define `--font-heading: var(--font-serif)`:
  - `PageHeader` cambia de fuente, porque usa `font-heading`;
  - los títulos de Dialog, Sheet, Card, AlertDialog y Empty siguen en sans.

  Contradice la decisión S3 ("los tokens del host aplican") y la tabla de tokens del README (`README.md:69`).
- **Fix**:
  - sustituir `cn-font-heading` por `font-heading`;
  - `cn-rtl-flip`, que el CLI convierte en `rtl:rotate-180` cuando hay RTL: o se sustituye, o se documenta que no hay RTL.

  `cn-menu-target`, `cn-menu-translucent` y `cn-calendar-*` son inocuos, pero conviene listarlos (ver I7).

**I3. Falta `resources → NavGroup[]` y el registry de iconos, y no tiene dueño.**
`layout/types.ts:14-30`; core `packages/core/src/resource/types.ts:312-318`
- **Qué falta**:
  - la fila de WP1.4 en WORKPLAN §6 pide un "sidebar generado desde resources";
  - core define `navigation.icon` como "Icon key, resolved by the UI's icon registry";
  - el shell solo acepta `icon: ReactNode` y no hay un helper que traduzca `navigation.{group, sort, icon, hidden}` + `urls.list()` a `NavGroup[]`.

  WP1.3 solo tiene `MinimalLayout`, que no agrupa ni pone iconos.
- **Escenario**: WP1.3 o WP1.7 tendrán que inventarlo dentro del panel, sin contrato y fuera de la lane de `layout/`.
- **Fix**: añadir en `layout/` un helper puro y testeable `navigationFromResources(resources, { href, icons, groups })`, con `icons: Record<string, ReactNode>`, que:
  - ordene por `sort` y por label;
  - agrupe por `group` (orden de grupos configurable);
  - omita `hidden`;
  - avise en dev si un icono no existe.

  Que `FilaPanel` lo use por defecto.

**I4. El shell no tiene canal página → header (breadcrumbs, título, acciones).**
`layout/admin-shell.tsx:28-31`
- **Qué pasa**:
  - `breadcrumbs` y `headerActions` son props del shell, que vive en el layout de `FilaPanel`;
  - en WP1.3, `useFilaRoute()` lanza fuera de `<FilaPage>`, así que el layout no conoce la ruta resuelta ni el registro.

  Filament define los breadcrumbs en cada página.
- **Escenario**: en `/admin/orders/42/edit` el layout solo puede montar "Orders / 42 / Edit" desde el pathname; nunca "Orders / #A-1093 / Edit" con el `titleAttribute`. WP1.5 y WP1.6 tampoco pueden añadir acciones globales al header.
- **Fix**: un contexto del shell con setter que la página publica en un effect (`useShellBreadcrumbs(entries)`). El cleanup del effect lo limpia cuando Activity oculta la página, así que la página oculta no pisa a la visible. No usar `useResourceParams()` (lección WP0.2).

  Alternativa: que `FilaPanel` calcule los breadcrumbs por defecto desde `resolveFilaRoute(pathname)` y la página solo sobrescriba el último.

**I5. El merge con WP1.3 puede deshacer I9 y choca en tres archivos.**
- **Qué choca**:
  - `packages/react/package.json`: WP1.3 mantiene `"@base-ui/react": "1.9.0"` en `dependencies` y WP1.4 lo mueve a `peerDependencies`;
  - `packages/react/README.md`: las dos ramas **crean** el archivo (conflicto add/add);
  - `packages/react/src/index.ts`: las dos exportan `Button`, `ButtonProps`, `buttonVariants` y `ButtonVariantProps`.

  No hay colisiones de nombres entre ellas: `PanelLink` frente a `ShellLinkComponent`, `FilaLayoutProps`, `Fila*` frente a `Admin*` y `Nav*`.
- **Escenario**: un merge que resuelva `package.json` con "ours" de WP1.3 vuelve a meter `@base-ui/react` como dependencia normal, con riesgo de contexto duplicado si el host tiene otra copia.
- **Fix**:
  - mergear WP1.4 primero;
  - en WP1.3, resolver dejando `@base-ui/react` **solo** como peer + dev, un único bloque de exports `ui/button` y el README con una sección por WP;
  - después, `pnpm peers check` y `pnpm ls @base-ui/react -r`.

  Además, `PanelLink` debe cumplir `ShellLinkProps`, ref incluido:
  - Refine `Link` acepta `ref`, y `PanelLink` lo reenvía al hacer spread de props;
  - Base UI necesita el ref para el tooltip del modo icono y para el foco de los items de menú;
  - hay que añadir un test con `linkComponent={PanelLink}`.

**I6. DatePicker y DateRangePicker no tienen semántica de fecha sin hora (afecta a WP1.5 y WP1.6).**
`ui/date-picker.tsx:75-78`, `ui/date-picker.tsx:142`, `ui/date-picker.tsx:185`
- **Qué pasa**:
  - react-day-picker devuelve la **medianoche local**;
  - el contrato de core para `date` es "whole UTC days" (`types.ts:179`);
  - el formateador por defecto usa la TZ del runtime.
- **Escenarios**:
  - *Envío*: un usuario en UTC+1 elige 4-dic, y `toISOString()` da `2026-12-03T23:00:00Z`. Un filtro `between` o un campo `date` guardan el **día anterior**.
  - *Lectura*: el valor `2026-12-04` del servidor, convertido con `new Date('2026-12-04')`, en UTC−5 se muestra como "Dec 3".
  - *SSR*: con `syncWithLocation`, un `DateRangePicker` cuyo valor sale de la URL se formatea en el servidor (UTC) y en el cliente (TZ local). La etiqueta difiere y hay error de hidratación.
- **Fix**, en este WP o como primera tarea de WP1.5:
  - un modo o par de helpers de fecha sin hora: `value: 'YYYY-MM-DD'`, `toDateOnly(date)` con componentes locales y `fromDateOnly(s)` → `new Date(y, m-1, d)`;
  - formatear con `timeZone: 'UTC'` cuando el valor sea date-only;
  - memoizar el `Intl.DateTimeFormat`, que hoy se crea en cada render (`:75`);
  - tests en dos TZ (`process.env.TZ`).

**I7. Actualizar los primitivos desde shadcn será un diff manual sin baseline.**
`packages/react/src/ui/*`
- **Qué pasa**: no se guardaron ni el JSON del registry ni la versión exacta por componente. Las ediciones son de tres tipos:
  - **las documentadas**: variantes `cva` en `*-variants.ts`, contexto del sidebar aparte, `<aside>`, `SidebarInset` con `render`, cookie, slots del calendar elevados, combobox;
  - **las correcciones de Biome**, que no están marcadas;
  - **los `biome-ignore`**.

  Solo dos ediciones llevan `// fila-ts:` (`sidebar.tsx:179`, `:273`).
- **Por qué importa**:
  - el sidebar y el calendar son lo que más cambia upstream, y aquí son lo más editado;
  - cualquier `cn-*` nuevo del registry (I2) se colará igual.
- **Escenario**: al subir a shadcn 4.3x, `shadcn diff` no sirve y cada archivo es una comparación a ojo. Las correcciones de Biome, como optional chains o non-null, se confunden con cambios funcionales.
- **Fix**:
  - guardar el JSON resuelto del registry en `packages/react/registry/base-nova@4.24/*.json`, o la versión y el commit;
  - un script que compare `src/ui/*.tsx` con ese baseline;
  - marcar **toda** edición funcional con `// fila-ts:`;
  - valorar excluir `src/ui/**` del lint de Biome, como en WP0.2 (`components/ui`), para no introducir cambios que no son funcionales;
  - un test que falle si queda algún `cn-` sin resolver fuera de una allowlist.

**I8. Los tests no prueban lo que dicen en las zonas de riesgo.**

| Zona | Qué falta probar |
|---|---|
| Plegar el sidebar | B1: `admin-shell.test.tsx:81-89` solo comprueba el callback |
| Rama móvil (`isMobile`) | Nada la prueba: Sheet, cierre al navegar, foco |
| Atajo `Ctrl/⌘+B` | Sin test (ver N1) |
| Cookie | Ni su escritura ni el patrón de lectura (I1) |
| Modo icono con hijos | Sin test del dropdown de los items con hijos |
| `dist/` | Todos los tests importan `src/`. Nada comprueba `"use client"` en `dist/` ni la cobertura del `@source` sobre `dist/` |
| Hidratación | Solo se prueba la de `ThemeToggle`. El shell completo, con `useId` del skip link, toaster y modo `menu`, no tiene test (mi probe pasa: 0 errores) |

**Fix**:
- añadir esos casos;
- un test de "build smoke" en turbo `test` que, tras `build`:
  - haga `grep` de `"use client"` en los módulos cliente de `dist/`;
  - compile Tailwind sobre `dist/` y compare las reglas con `src/`, como mi probe (717/718 iguales).

### N — nits

**N1. El atajo del sidebar se dispara dentro de campos de texto.**
`ui/sidebar.tsx:72-77`
- **Escenario** (probe): `Ctrl+B` en un `<textarea>` pliega el sidebar y hace `preventDefault`.
  - en macOS, `Ctrl+B` es "cursor atrás" en campos de texto;
  - cuando llegue el RichEditor (Fase 2), `⌘B` será la negrita.
- **Fix**: ignorar el atajo si `event.target` es `input`, `textarea`, `select` o `[contenteditable]`, o si `event.defaultPrevented`.

**N2. Quedan textos en inglés fuera de `labels`.**
- **Dónde**:
  - `ui/sidebar.tsx:170-171`: Sheet móvil "Sidebar" / "Displays the mobile sidebar.". Es el nombre accesible del diálogo;
  - `ui/sidebar.tsx:258`: `title="Toggle Sidebar"` del rail;
  - `ui/combobox.tsx:34,63`: "Clear" / "Show options".
- **Fix**: sacarlos a `AdminShellLabels` o a props del primitivo.

**N3. Un breadcrumb intermedio sin `href` también se marca como página actual.**
`layout/admin-breadcrumbs.tsx:43`
- **Qué pasa**: se pinta con `BreadcrumbPage`, que lleva `aria-current="page"`.
- **Escenario**: `[{label:'Settings'}, {label:'Users', href}, {label:'Edit'}]` → hay dos "current page".
- **Fix**: usar un `<span>` sin `aria-current` para los intermedios sin enlace.

**N4. `labels` inline recrea el contexto del shell en cada render.**
`layout/admin-shell.tsx:81`
- **Escenario**: `labels={{ … }}` inline re-renderiza todos los consumidores del contexto (nav, breadcrumbs, menús) en cada render del layout.
- **Fix**: memoizar por valores, o documentar que `labels` debe ser estable.

**N5. El `href` de un item con hijos nunca se puede visitar, y el tipo admite niveles que no se pintan.**
`layout/types.ts:18,29`, `layout/admin-nav.tsx:186-190`
- **Qué pasa**:
  - un item con `items` se pinta como `CollapsibleTrigger` en modo expandido y como dropdown en modo icono, así que su `href` (obligatorio) no lleva a ninguna parte;
  - `items?: NavItem[]` es recursivo, pero solo se pinta un nivel. `resolveActiveHref` sí recorre los nietos, y si el activo es un nieto, no se resalta nada.
- **Fix**:
  - `href` opcional en los padres, o pintar el padre como enlace + `SidebarMenuAction` para plegar;
  - tipar los hijos como `NavLeafItem` sin `items`.

  Mejor antes de que WP1.3 o WP1.7 dependan del tipo.

**N6. Un sub-menú cerrado no se abre al navegar a uno de sus hijos.**
`layout/admin-nav.tsx:186`
- **Qué pasa**: `defaultOpen={childActive || active}` no es controlado. Si se navega en cliente a un hijo de un padre cerrado, el sub-menú no se abre.
- **Fix**: abrirlo en un effect cuando `childActive` pase a `true`.

**N7. En modo icono, los triggers de grupo siguen en el árbol de accesibilidad.**
`layout/admin-nav.tsx:85-96`
- **Qué pasa**: los triggers de grupo (opacity 0, `tabIndex=-1`) siguen ahí: un lector de pantalla anuncia "Shop, button, expanded" y el botón no hace nada.
- **Fix**: añadir `aria-hidden` o `inert` en modo icono.

**N8. `<Button render={<Link/>} nativeButton={false}>` convierte el enlace en botón para el lector de pantalla.**
`apps/example-web/src/app/ui-kit/_components/ui-kit.tsx:132`
- **Qué pasa**: el patrón pone `role="button"` en un `<a>` (verificado en el navegador).
- **Por qué importa**: WP1.5 copiará el patrón para "Edit" en las acciones de fila.
- **Fix**: documentar en el README que la navegación usa `<Link className={buttonVariants(...)}>`, y `Button` solo para acciones.

**N9. El barrel único hace que un RSC arrastre todos los módulos cliente.**
`packages/react/src/index.ts`
- **Qué pasa**: un Server Component que importa solo `PageHeader` desde `@fila-ts/react` arrastra las client references de los ~35 módulos `"use client"`: calendar con react-day-picker, combobox, sidebar…
- **Fix**: medirlo en WP1.7 (tamaño del chunk de una página no-admin) y:
  - añadir `experimental.optimizePackageImports: ['@fila-ts/react']` en la doc del host;
  - o añadir subpaths (`@fila-ts/react/ui`, `/layout`).

**N10. `SidebarMenuSkeleton` rompe la hidratación.**
`ui/sidebar.tsx:552`
- **Qué pasa**: `Math.random()` en `useState` da un ancho distinto en SSR y en cliente. Es un bug upstream, pero la función está exportada.
- **Fix**: ancho determinista a partir de `useId`, o un prop.

**N11. Los pins exactos de `cn` y `class-variance-authority` contradicen la propia desviación.**
`packages/react/package.json:42-45`
- **Qué pasa**: WORKPLAN dice "rangos `^` para que el host deduplique", pero `cn` y `class-variance-authority` siguen con versión exacta. Ya hay `cn@0.2.6` y `cn@0.5.2` en el store.
- **Fix**: usar `^0.5.2` y `^0.7.1`.

**N12. DatePicker no se integra con react-hook-form.**
`ui/date-picker.tsx:13-27`
- **Qué pasa**: no acepta `ref`, `onBlur` ni `name`.
- **Escenario**: en WP1.6, `setFocus()` tras un 422 no llega al trigger, y el modo `onTouched` nunca marca el campo como tocado.
- **Fix**: aceptar `ref` (React 19, prop) y `onBlur`, y reenviarlos al trigger.

## 3. Verified OK

- **`"use client"`**: se conserva por módulo en `dist/` (35 módulos cliente). Los que no lo llevan son server-safe: `index`, `page-header`, `states`, `button`, `badge`, `breadcrumb`, `card`, `empty`, variantes y tipos.
  - `badge`, `breadcrumb` y `button-group` usan `useRender` sin la directiva, pero Base UI no ejecuta hooks en el servidor (`useRenderElement`: `typeof document` guard), y el export `react-server` no se usa. Así que funcionan en RSC.
- **Tailwind sobre `dist/`**: genera las mismas reglas que sobre `src/` (717 frente a 718; la única diferencia es `.container`, que solo aparece en la fuente).
  - `styles.css` con rutas relativas sirve tanto en el workspace como desde `node_modules`, y `files` publica las dos carpetas sin tests;
  - el host añade **una** línea (`@import "@fila-ts/react/styles.css"`), como decidió S3.
- **Tokens del host**: el paquete no define colores ni radios. Usa solo utilidades semánticas de shadcn, salvo I2.
- **Peers**:
  - `@base-ui/react` (`^1.9.0`), `next-themes` y `sonner` son peers, con una sola copia de cada uno en el lockfile, y `pnpm peers check` está limpio;
  - `lucide-react` y `react-day-picker` como dependencias normales es razonable, porque no comparten contexto con el host.
- **Export conditions** (`@fila-ts/source`, `development`, `publishConfig`): sin cambios y coherentes con WORKPLAN §5. `sideEffects: ["*.css"]` es correcto.
- **Hidratación**:
  - el shell completo + `FilaToaster` + `ThemeToggle` en modo `menu`, con `dark` guardado, hidrata con 0 errores recuperables y 0 `console.error` (probe);
  - `useHydrated` con `useSyncExternalStore` es el patrón correcto.
- **Activity / `cacheComponents`**: tras navegar de `/ui-kit` a `/admin`, el shell oculto queda con `display:none`, sin `main` visible duplicado. Su listener de `Ctrl+B` se desmonta: no plegó el sidebar oculto.
- **Accesibilidad en el navegador**:
  - el skip link es el primer Tab y lleva el foco a `<main>`;
  - el header queda fuera de `<main>`, y hay landmarks `aside`, `nav` y `main`;
  - el sheet móvil es un diálogo con nombre, el foco entra en él y se cierra al navegar;
  - `aria-current="page"` en el item activo;
  - el badge se anuncia mediante texto sr-only.
- **Ítem activo**: gana el prefijo más largo; `/admin` no queda activo en `/admin/orders`, y la query y el hash se ignoran.
- **Nombre "Filament"**: no aparece en ningún identificador, paquete ni API. Solo en comentarios y en la demo como referencia, y en el README como crédito.

## 4. Para las lanes siguientes

- **WP1.3**:
  - mergear después de WP1.4 resolviendo I5;
  - pasar `PanelLink` como `linkComponent` y `usePathname()` como `currentPath`;
  - leer la cookie del sidebar según I1;
  - breadcrumbs según I4;
  - navegación desde los resources con el helper de I3.
- **WP1.5**: I6 para el filtro `dateRange`, y N8 para las acciones de fila.
- **WP1.6**: I6 y N12 para el campo `date`.
