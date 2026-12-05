# Revisión WP1.4c · Endurecimiento UI de `@fila-ts/react`

- **Alcance**: `origin/main..HEAD` (`3ba7021`, `547a6e9`, `7843036`, `78dd90c`, `ad5b518`) en la rama `review/wp1.4c` (desde `origin/wp/1.4c-ui-hardening`): `packages/react/src/ui/**`, `packages/react/registry-baseline/**`, `packages/react/scripts/registry.mjs`, `packages/react/{package.json,README.md,src/index.ts}`, `apps/example-web/src/app/ui-kit/_components/forms-section.tsx`, `docs/WORKPLAN.md` y `pnpm-lock.yaml`.
- **Revisor**: revisión adversarial independiente (sin cambios de código). Fecha: 2026-12-04.
- **Veredicto**: **merge tras arreglar B1** (se recomienda aprovechar el mismo paso para I1–I3 e I6 antes de abrir WP1.5/WP1.6).

---

## 1. Verificación ejecutada

### Comandos del proyecto
- `pnpm turbo build typecheck lint test --force`: **25/25 tareas en verde** (14.9 s; Biome 0 avisos en los 6 paquetes, `tsc --noEmit` limpio, 190 tests en `@fila-ts/react` incluyendo `built-output.test.ts` y `registry-baseline.test.ts`).
- `pnpm e2e` contra BD aislada `fila_test_wp14crev` en Postgres 17 (`:54320`, usando `.env` temporal y eliminado al terminar): **7/7 tareas en verde** (30.9 s):
  - `@fila-ts/nest#test:e2e`: **47/47**
  - `@fila-ts/example-api#test:e2e`: **32/32**
  - `@fila-ts/example-web#test:e2e` (Playwright Chrome): **17/17**
- `pnpm --filter @fila-ts/react registry:diff`: **exit 0** (sin cambios upstream frente al baseline `base-nova`, shadcn 4.24.1).
- `pnpm --filter @fila-ts/react registry:local` (completo, 5.4 s) y `registry:local sidebar` (0.3 s): inspeccionado el diff entero de los 35 items.
- `(cd packages/react && npm pack --dry-run)` tras `build`: **386 archivos** (239 kB empaquetado), sin `*.test.*`, sin `registry-baseline/`, sin `scripts/`.
- `pnpm ls @base-ui/react sonner next-themes cn class-variance-authority tailwindcss -r`: una única versión de cada peer en el workspace.

### Probes adversariales temporales (eliminados antes del commit)
1. **Vitest + jsdom + `axe-core`**:
   - Fechas límite y TZ extremas: `America/Managua`, `Pacific/Kiritimati`, `Pacific/Pago_Pago`, `Pacific/Apia` (`1994-12-31`, `2011-12-30`, fin de mes `2026-12-31`, `MIN_DATE` `0001-01-01`, `MAX_DATE` `9999-12-31`).
   - SSR en `UTC` → hidratación en `Pacific/Kiritimati` para `DateRangePicker`.
   - `minDate=""` / `maxDate="not-a-date"` con `calendarProps={{ captionLayout: 'dropdown' }}`.
   - Rangos invertidos (`from > to`), `to` inválido, `minDate > maxDate`, `value < minDate`, rangos que cruzan días deshabilitados.
   - Navegación por teclado en `Calendar`/`DatePicker` (`ArrowRight` + `Enter`).
   - `toDateOnly(new Date(NaN))` y años negativos.
   - `axe-core` sobre `DatePicker` abierto, `DateRangePicker` abierto, `ComboboxChips`/`ComboboxChip` y `Sidebar` en móvil (`390 px`).
   - `onBlur` de `DatePicker` al abrir el popover e input oculto (`name`) al limpiar.
   - Atajo `Sidebar` con `Ctrl+Alt+B`, CapsLock (`key: 'B'`), y `span` anidado dentro de `contenteditable`.
2. **Playwright Chrome headless sobre `/ui-kit`** en `next dev --port 3560` con servidor en `TZ=Pacific/Kiritimati` y navegador emulando `America/Managua`, `Pacific/Kiritimati` y `Pacific/Pago_Pago`:
   - 0 errores de consola ni hidratación en las 3 TZ; clic en Dec 10 guarda `2026-12-10`, etiqueta `Dec 10, 2026` e input oculto `2026-12-10`.
   - Reproducido en Chrome real el fallo de `ArrowRight` + `Enter` en `CalendarDayButton` (B1).
   - Verificado `Ctrl+B` en escritorio (colapsa y escribe `fila_sidebar_state=false`) y dentro de `<textarea>` (ignorado).
3. **Node `--conditions=react-server`** sobre `packages/react/dist/{ui/date-only,ui/combobox-anchor,theme/use-hydrated}.js`.
4. **Dry-run de merge (`git merge-tree --write-tree`)** contra `origin/wp/1.3b-panel-shell` y `origin/wp/1.3c-data-hardening`.

---

## 2. Hallazgos

### B — bloqueantes

**B1. La navegación por teclado en `Calendar` / `DatePicker` / `DateRangePicker` está rota porque `CalendarDayButton` no pasa `ref={ref}` a `<Button>`.**
`packages/react/src/ui/calendar.tsx:185-210`
- **Qué pasa**: `CalendarDayButton` crea `const ref = React.useRef<HTMLButtonElement>(null)` y ejecuta `useEffect(() => { if (modifiers.focused) ref.current?.focus(); }, [modifiers.focused])`, pero **nunca pasa `ref={ref}` al `<Button>`** (bug arrastrado del JSON upstream `base-nova/calendar.json`). Al moverse con flechas, `react-day-picker` mueve el foco lógico (`data-focused="true"` en la celda siguiente), pero el foco real del DOM se queda pegado en el botón inicial.
- **Escenario** (verificado en jsdom y en Chrome real sobre `/ui-kit` en las 3 TZ):
  - Entrada: abrir `<DatePicker defaultValue="2026-12-10" />`, enfocar el botón `December 10th, 2026`, pulsar `ArrowRight` y luego `Enter`.
  - Resultado incorrecto: `document.activeElement` sigue en `Thursday, December 10th, 2026, selected` (no pasa al día 11), y al pulsar `Enter` se deselecciona el día 10 llamando `onValueChange(null)` en lugar de seleccionar `'2026-12-11'`.
- **Arreglo sugerido**:
  - Pasar `ref={ref}` al `<Button>` en `packages/react/src/ui/calendar.tsx:191`, marcado con `// fila-ts: upstream omits ref={ref}, breaking arrow-key focus in react-day-picker.`.
  - Añadir un test de teclado (`ArrowRight` + `Enter`) en `packages/react/src/ui/date-picker.test.tsx`.

---

### I — importantes

**I1. `DateRangePicker` genera mismatch de hidratación y etiqueta incorrecta en días saltados por cambio de huso horario al pasar el valor por `fromDateOnly` → `toDateOnly`.**
`packages/react/src/ui/date-picker.tsx:260-263`
- **Qué pasa**: A diferencia de `DatePicker` (que valida la cadena con `isDateOnly(raw)` en `:202`), `DateRangePicker` calcula las etiquetas `from`/`to` convirtiendo primero a `Date` local (`toRange` → `fromDateOnly`) y luego de vuelta a string (`toDateOnly`). En zonas horarias que saltaron un día de calendario (p. ej. `Pacific/Kiritimati` el `1994-12-31`, `Pacific/Apia` el `2011-12-30`), `fromDateOnly` desplaza el día al siguiente.
- **Escenario** (probe Vitest):
  - Entrada: `<DateRangePicker value={{ from: '1994-12-31', to: '1995-01-05' }} />`, SSR en `TZ=UTC` e hidratación en `TZ=Pacific/Kiritimati`.
  - Resultado incorrecto: SSR emite `"Dec 31, 1994 – Jan 5, 1995"`, el cliente hidrata como `"Jan 1, 1995 – Jan 5, 1995"` y React reporta **1 error recuperable de hidratación**.
- **Arreglo sugerido**:
  - Calcular `from` y `to` directamente sobre los strings sin ida y vuelta por `Date` local:
    ```ts
    const from = isDateOnly(range?.from) ? range.from : undefined;
    const to = from && isDateOnly(range?.to) ? range.to : undefined;
    ```
  - Añadir un test de SSR/hidratación para un día saltado (`1994-12-31` en `Pacific/Kiritimati`).

**I2. Un `minDate` o `maxDate` inválido dispara el desplegable de 9 999 años que `useBounds` intentaba evitar.**
`packages/react/src/ui/date-picker.tsx:124-136`
- **Qué pasa**: `useBounds` comenta que solo los límites explícitos deben fijar `startMonth`/`endMonth` para evitar listar 10 000 años (`0001`–`9999`), pero decide si son explícitos con `minDate === undefined` / `maxDate === undefined`. Si llega una cadena vacía o inválida (fácil al cablear desde inputs o query params), `clampDateOnly` cae a `MIN_DATE`/`MAX_DATE` y esos extremos pasan a `startMonth`/`endMonth`.
- **Escenario** (probe Vitest):
  - Entrada: `<DatePicker defaultValue="2026-12-04" minDate="" maxDate="not-a-date" calendarProps={{ captionLayout: 'dropdown' }} />` y abrir el popover.
  - Resultado incorrecto: `select.rdp-years_dropdown` renderiza **9 999 elementos `<option>`** (~201 ms solo en jsdom).
- **Arreglo sugerido**:
  - Pasar `startMonth` solo cuando `minDate` sea una fecha válida (es decir, `isDateOnly(minDate)` o parseable por `parts(minDate)`), y lo mismo para `endMonth` con `maxDate`.

**I3. Violaciones `axe-core` en los popovers de `DatePicker`/`DateRangePicker` (`aria-dialog-name`) y en el botón de borrado de `ComboboxChip` (`button-name`).**
`packages/react/src/ui/date-picker.tsx:213,270`; `packages/react/src/ui/combobox.tsx:238-245`
- **Qué pasa**:
  1. `PopoverContent` de Base UI renderiza `role="dialog"`. Ni `DatePicker` ni `DateRangePicker` le asignan nombre accesible.
  2. Al resolver N2 en `combobox.tsx` se nombraron `ComboboxClear` y el trigger de `ComboboxInput`, pero `ComboboxPrimitive.ChipRemove` en `ComboboxChip` sigue siendo un botón solo-icono (`<XIcon />`) sin `aria-label` ni prop de i18n.
- **Escenario** (probe `axe-core`):
  - Entrada A: abrir `<DatePicker id="dp1" />` o `<DateRangePicker id="drp1" />` → `axe.run(document.body)`.
    Resultado A: violación `aria-dialog-name` ("ARIA dialog and alertdialog nodes should have an accessible name").
  - Entrada B: renderizar `<Combobox multiple defaultValue={['Apple']}><ComboboxChips><ComboboxChip>Apple</ComboboxChip></ComboboxChips></Combobox>` → `axe.run(container)`.
    Resultado B: violación crítica `button-name` en `<button data-slot="combobox-chip-remove">` (`aria-label: null`, texto vacío).
- **Arreglo sugerido**:
  - Añadir nombre accesible al `PopoverContent` de `DatePicker`/`DateRangePicker` (p. ej. `aria-label={triggerProps['aria-label'] ?? 'Choose date'}` / `'Choose date range'`, o prop `calendarLabel` para i18n).
  - Añadir prop `removeLabel = 'Remove'` (con `aria-label={removeLabel}`) en `ComboboxChip` sobre `ComboboxPrimitive.ChipRemove`, marcado con `// fila-ts:`, y cubrir ambos con tests de `axe-core`.

**I4. `DatePicker.onBlur` se dispara al abrir el calendario, marcando el campo como tocado antes de elegir fecha.**
`packages/react/src/ui/date-picker.tsx:167,208`
- **Qué pasa**: `onBlur` (añadido por N12 para `react-hook-form`) se pasa directamente al `<Button>` trigger. Al hacer clic en el trigger para abrir el popover, Base UI mueve el foco al contenido del popover, disparando `onBlur` en el trigger de inmediato.
- **Escenario** (probe Vitest):
  - Entrada: `<DatePicker onBlur={field.onBlur} />` enfocado → usuario hace clic para abrir el calendario.
  - Resultado incorrecto: `onBlur` se invoca (`call count: 1`) en el instante de abrir el popover. En un formulario con `mode: 'onTouched'` (WP1.6), un campo `date` requerido mostrará error de validación en cuanto el usuario haga clic para elegir la fecha.
- **Arreglo sugerido**:
  - Suprimir `onBlur` cuando `event.relatedTarget` caiga dentro del `PopoverContent` (vía `ref` en el popup) y notificar `onBlur` cuando el foco abandone el conjunto trigger + popover (o cuando el popover cierre sin devolver foco al trigger).

**I5. `DateRangePicker` no aplica `bounds.inRange` en `onSelect`, acepta rangos invertidos (`from > to`) y descarta `to` inválido en silencio.**
`packages/react/src/ui/date-picker.tsx:235-239,281-289`
- **Qué pasa**:
  1. `DatePicker` (`:225`) comprueba `if (day !== null && !bounds.inRange(day)) return;`, pero `DateRangePicker` (`:281-289`) no valida `bounds.inRange(nextFrom)` ni `bounds.inRange(nextTo)`.
  2. Si recibe `value={{ from: '2026-12-15', to: '2026-12-01' }}` (p. ej. URL manipulada en WP1.5 `syncWithLocation`), renderiza `"Dec 15, 2026 – Dec 1, 2026"` sin rechazarlo ni normalizarlo.
  3. Si recibe `value={{ from: '2026-12-01', to: 'not-a-date' }}`, descarta `to` en silencio y muestra `"Dec 1, 2026"` como si fuera un rango de un solo extremo.
- **Escenario** (probe Vitest):
  - Entrada: `<DateRangePicker value={{ from: '2026-12-15', to: '2026-12-01' }} />` → etiqueta `"Dec 15, 2026 – Dec 1, 2026"`.
  - Entrada: `<DateRangePicker value={{ from: '2026-12-01', to: 'not-a-date' }} />` → etiqueta `"Dec 1, 2026"`.
- **Arreglo sugerido**:
  - Comprobar `bounds.inRange` en `DateRangePicker.onSelect`.
  - Definir y testear el comportamiento de `from > to` y `to` inválido (lo más coherente con `DatePicker` y el protocolo `between`: tratar el rango como vacío si `to` está presente e inválido o si `from > to`).

**I6. `built-output.test.ts` no detecta módulos con hooks de React sin `'use client'` (`combobox-anchor.ts` y `use-hydrated.ts`).**
`packages/react/src/ui/built-output.test.ts:88-109`; `packages/react/src/ui/combobox-anchor.ts:1`; `packages/react/src/theme/use-hydrated.ts:1`
- **Qué pasa**: `built-output.test.ts` comprueba que `dist/` conserva `'use client'` exactamente donde `src/` lo declara, pero no verifica que todos los módulos que usan hooks cliente lo declaren.
- **Escenario** (probe `node --conditions=react-server`):
  - Entrada: `node --conditions=react-server -e 'import("./dist/theme/use-hydrated.js")'` (en `packages/react`).
  - Resultado incorrecto: falla con `SyntaxError: Named export 'useSyncExternalStore' not found` (en `example-web` solo se oculta hoy porque Turbopack hace tree-shaking de re-exports no usados). Asimismo, `ui/combobox-anchor.ts` (modificado en WP1.4c y re-exportado en `index.ts`) llama a `React.useRef` sin `'use client'`, y `ui/use-mobile.ts` llama a `React.useState` sin `'use client'`.
- **Arreglo sugerido**:
  - Añadir `'use client';` a `src/ui/combobox-anchor.ts`, `src/theme/use-hydrated.ts` y `src/ui/use-mobile.ts`.
  - Añadir en `built-output.test.ts` un chequeo de que todo módulo que importe o invoque hooks cliente (`useState`, `useEffect`, `useRef`, `useContext`, `createContext`, `useSyncExternalStore`) declare `'use client'`.

**I7. Conflicto de merge con `origin/wp/1.3b-panel-shell` y sincronización de lockfile con `origin/wp/1.3c-data-hardening`.**
`docs/WORKPLAN.md:209`; `packages/react/package.json:68-98`; `pnpm-lock.yaml`
- **Qué pasa** (verificado con `git merge-tree --write-tree`):
  - Contra `origin/wp/1.3b-panel-shell`: **conflicto real en `docs/WORKPLAN.md`** (ambas ramas añaden su `#### Desviación` tras la línea 207). `packages/react/README.md` y `packages/react/src/index.ts` se fusionan sin conflicto textual. Además, las props de i18n nuevas de `Sidebar` (`mobileTitle`, `mobileDescription`, `label`) aún no pasan desde `AdminShellLabels` (documentado como pendiente para WP1.3b).
  - Contra `origin/wp/1.3c-data-hardening`: `git merge-tree` fusiona sin conflicto textual, pero ambas ramas añaden `devDependencies` distintas en `packages/react/package.json` (`msw` en 1.3c; `tailwindcss`, `@tailwindcss/node`, `@tailwindcss/oxide` en 1.4c) y editan `pnpm-lock.yaml`.
- **Arreglo sugerido**: al integrar las tres ramas en `main`, resolver `docs/WORKPLAN.md` conservando ambas secciones de desviación y regenerar el lockfile con `pnpm install` (regla §2.4 de WORKPLAN) antes de `pnpm turbo build typecheck lint test`.

---

### N — nits

**N1. `toDateOnly` devuelve cadenas inválidas para `Invalid Date` o años negativos.**
`packages/react/src/ui/date-only.ts:67-72`
- **Escenario** (probe): `toDateOnly(new Date(NaN))` → `'0NaN-NaN-NaN'`; `toDateOnly(año -5)` → `'00-5-01-01'`.
- **Arreglo**: lanzar `RangeError` (o validar `Number.isNaN(date.getTime())` / rango `1..9999`) ya que es un helper público exportado con retorno `DateOnly`.

**N2. El atajo `Ctrl/⌘+B` del sidebar se dispara con `Ctrl+Alt+B` y deja de funcionar con CapsLock activo.**
`packages/react/src/ui/sidebar.tsx:88`
- **Escenario** (probe): `Ctrl+Alt+B` pliega el sidebar (`altKey` no se descarta); con CapsLock activo (`key: 'B'`, `shiftKey: false`), `Ctrl+B` no alterna nada porque compara `event.key === 'b'`.
- **Arreglo**: comprobar `event.key.toLowerCase() === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey`.

**N3. `scripts/registry.mjs`: manejo de errores en `gitDiff`/`update` y ruido duplicado de `joinModules`.**
`packages/react/scripts/registry.mjs:63-68,71-86,108-112,165-180`
- **Qué pasa**:
  - `gitDiff` (`:63-68`) interpreta cualquier código de salida distinto de `0` (incluido un error fatal `>1` o `null`) como "Upstream changed".
  - `update` (`:165-180`) escribe los 35 JSON **antes** de consultar `pnpm view shadcn version` (si falla la red, el baseline queda a medias con `manifest.json` viejo) e ignora el código de salida de `biome format`.
  - `joinModules` (`:108-112`) pega `*-variants.ts` y `sidebar-context.ts` al final del archivo con sus propios `import`, por lo que `registry:local` muestra cada bloque movido dos veces (borrado arriba y añadido abajo), contradiciendo el pie del propio script (`"moved code (variants, contexts) shows as removed"`). Y `normalize` (`:85`) oculta errores de Biome devolviendo el código sin formatear.
- **Arreglo**: en `gitDiff`, distinguir `0` (igual), `1` (cambios) y `>=2`/error (lanzar); en `update`, resolver la versión antes de escribir y comprobar el `status` de Biome; en `local`, ajustar el pie o comparar módulos auxiliares por separado.

**N4. Redacción ambigua de "out-of-range" en docs y JSDoc de `DatePicker`.**
`packages/react/src/ui/date-picker.tsx:57`; `packages/react/README.md:262`
- **Escenario** (probe): las docs dicen `"An invalid or out-of-range string shows as empty"`, pero `<DatePicker value="2026-01-01" minDate="2026-12-01" />` muestra `"Jan 1, 2026"` (comportamiento útil al editar registros históricos; solo los valores fuera de `MIN_DATE`–`MAX_DATE` se muestran vacíos).
- **Arreglo**: precisar `"outside MIN_DATE–MAX_DATE"` en el JSDoc y el README.

**N5. `Calendar` usa el locale del runtime en el desplegable de meses y `data-day` cuando `locale` es `undefined`.**
`packages/react/src/ui/calendar.tsx:46,194`
- **Escenario**: si un host renderiza `<Calendar captionLayout="dropdown" />` en SSR sin pasar `locale`, `date.toLocaleString(undefined, { month: 'short' })` y `toLocaleDateString(undefined)` dependen del locale del runtime y pueden discrepar entre servidor y navegador.
- **Arreglo**: usar `locale?.code ?? DEFAULT_DATE_LOCALE`.

**N6. `SidebarProvider` escribe la cookie `fila_sidebar_state` incluso si el modo controlado rechaza el cambio.**
`packages/react/src/ui/sidebar.tsx:66-72`
- **Escenario**: `<SidebarProvider open={true} onOpenChange={() => {}}>` + clic en trigger deja el sidebar abierto pero escribe `fila_sidebar_state=false` en `document.cookie`.
- **Arreglo**: escribir la cookie solo cuando el estado efectivo cambie (o en modo no controlado).

**N7. `cn` y `class-variance-authority` siguen con pin exacto en `dependencies` (arrastre N11 de WP1.4).**
`packages/react/package.json:46-47`
- **Nota**: dejado conscientemente fuera de WP1.4c (WORKPLAN §5) por estar fuera de alcance; conviene actualizar a `^0.5.2` y `^0.7.1` antes de publicar.

---

## 3. Verificado OK

- **Fechas UTC en `DatePicker` y `DateRangePicker` (I6) para fechas ordinarias y extremos**:
  - Probado en `America/Managua` (UTC−6), `Pacific/Kiritimati` (UTC+14) y `Pacific/Pago_Pago` (UTC−11), tanto en Vitest como en Chrome real sobre `/ui-kit` con servidor en `TZ=Pacific/Kiritimati`: clic en fin de mes (`2026-12-31`), apertura en `MIN_DATE` (`0001-01-01`) y `MAX_DATE` (`9999-12-31`), y valor del input oculto `name="orderDate"` coinciden sin desplazamientos ni errores de hidratación.
  - `isDateOnly` coincide con `protocolDate()` de `@fila-ts/core`; `createDateOnlyFormatter` está memoizado y fija `en-US` + `timeZone: 'UTC'`.
- **Registry baseline y guardas (I7)**:
  - `registry-baseline/` contiene los 35 items exactos del registry `base-nova` (shadcn 4.24.1); `registry:diff` da exit 0 sin cambios upstream.
  - `registry:update` solo escribe en `registry-baseline/` y nunca sobrescribe `src/ui/`.
  - `registry-baseline.test.ts` garantiza cobertura de los 35 items y ausencia de marcadores `cn-*` fuera de la allowlist (`cn-rtl-flip` migrado a `rtl:rotate-180`).
  - Todas las ediciones funcionales en `src/ui/` llevan comentario `// fila-ts:`.
- **Packaging y peers**:
  - `npm pack --dry-run` confirma que ni `registry-baseline/`, ni `scripts/`, ni `src/**/*.test.*` entran en el tarball publicado.
  - `dist/` conserva `"use client"` en todos los módulos que lo declaran en `src/` (`built-output.test.ts` en verde) y el escaneo `@source` sobre `dist/` sin `src/` produce las mismas utilidades Tailwind que sobre `src/`.
  - Peers intactos (`@base-ui/react`, `next-themes`, `sonner`, `react`, `react-dom`, `next`, `@refinedev/*`, `@tanstack/*`, `react-hook-form`, `zod`, `@fila-ts/core`); sin `any` explícitos en el código fuente público de `packages/react/src/`.
- **Sidebar y Combobox (I8, N1, N2, N10)**:
  - Sheet móvil de `Sidebar` pasa `axe-core` con 0 violaciones, abre como diálogo nombrado (`mobileTitle`), atrapa foco, cierra con Escape/navegación y devuelve foco al trigger; no escribe cookie.
  - `Ctrl/⌘+B` alterna en escritorio, respeta `textarea`/inputs/`contenteditable` (incluso nodos hijos dentro de `contenteditable`) y `defaultPrevented`, y limpia el listener al desmontar.
  - `SidebarMenuSkeleton` hidrata sin errores usando ancho determinista desde `useId`.
  - `Combobox` (modo input simple) funciona por teclado (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`), filtra al escribir, expone `triggerLabel`/`clearLabel` y limpia correctamente.
  - Tests de comportamiento real (user-event, DOM, cookie real, build real con tsdown + Tailwind v4), no acoplados a detalles internos.

---

## 4. No verificado (`unverified`)

- Ejecución en vivo de `pnpm --filter @fila-ts/react registry:update` (modificaría `registry-baseline/` y consultaría npm; auditado estáticamente en `scripts/registry.mjs`).
- Hidratación del `AdminShell` completo con `AdminNav` en modo iconos conectado a `FilaPanel` (vive en `layout/` y `WP1.3b`, fuera de las rutas de WP1.4c).
- Render visual en dirección RTL (`dir="rtl"`) en navegador real para verificar `rtl:rotate-180` (verificado solo en código fuente y utilidades generadas por Tailwind).

---

## 5. Notas para WP1.5 y WP1.6

- **WP1.5 (`ResourceTable`, filtro `dateRange`)**:
  - Consumir `DateOnlyRange` (`{ from, to? }`) directamente; al leer desde la URL (`syncWithLocation`), validar que `from <= to` (hasta que se resuelva I5) y que ambos pasen `isDateOnly`, descartando valores malformados antes de pasarlos a `DateRangePicker` o al query builder.
  - Al integrar con `AdminShell` tras WP1.3b, asegurar que B1 (`CalendarDayButton` `ref`) y I3 (`aria-dialog-name`) estén resueltos antes de las pruebas e2e de filtros por teclado y axe.
- **WP1.6 (`ResourceForm`, campo `date` y `belongsTo`)**:
  - Con `react-hook-form` en modo `onTouched`, resolver I4 (`DatePicker.onBlur` al abrir el popover) para evitar que un campo `date` requerido muestre error al primer clic antes de elegir fecha.
  - Pasar `isDateOnly(v) ? v : null` al inicializar desde el registro del servidor (nunca `new Date(v)` ni `toISOString()`).
  - Si `belongsTo` multi-selección (Fase 2) o algún campo usa `ComboboxChip`, resolver antes I3 (`button-name` / `removeLabel`).
  - Recordar que `value` fuera de `[minDate, maxDate]` se sigue mostrando en `DatePicker` (N4), lo cual permite editar registros históricos sin borrar su fecha silenciosamente; la validación de límites en envío debe vivir también en el schema zod del formulario.

---

## 6. Correcciones

Rama `wp/1.4c-review-fixes` (sobre `review/wp1.4c`), un commit por tema; cada arreglo lleva un test que falla sin él (comprobado).

| Hallazgo | Estado | Commit | Qué se hizo |
|---|---|---|---|
| B1 | arreglado | `32dd15c` | `CalendarDayButton` pasa `ref={ref}` al `<Button>` (marcado `// fila-ts:`); test `ArrowRight` + `Enter` → `'2026-12-11'` en ambas TZ. `registry:diff` sigue sin cambios upstream y `registry:local` muestra el marcador como edición nuestra. |
| I3 (chip) | arreglado | `fcab716` | `ComboboxChip` con `removeLabel = 'Remove'` → `aria-label`; test con `axe-core`. |
| I6 | arreglado | `481dfc1` | `'use client'` en `combobox-anchor.ts`, `theme/use-hydrated.ts`, `ui/use-mobile.ts`; `built-output.test.ts` falla si un módulo llama a una API React solo-cliente sin la directiva. |
| I1, I2, I3 (popups), I4, I5 | arreglado | `add5b82` | `DateRangePicker` calcula etiquetas desde los strings (sin `Date` intermedio; test SSR UTC → hidratación en `Pacific/Kiritimati` con `1994-12-31`); `useBounds` solo fija `startMonth`/`endMonth` con límites válidos; popups con `aria-label` (`calendarLabel`, por defecto `Choose date` / `Choose date range`) y test axe; `onBlur` solo cuando el foco sale de trigger + popup (el tipo pasa a `FocusEventHandler<HTMLElement>`); rango con `to` inválido o `to < from` se muestra vacío y `onSelect` rechaza días fuera de `minDate`/`maxDate`. |
| N2, N4, N5 | arreglado | `d5c1774` | `Ctrl/⌘+B` insensible a CapsLock e ignora Alt/Shift; JSDoc/README precisan "fuera de `MIN_DATE`–`MAX_DATE`"; `Calendar` usa `DEFAULT_DATE_LOCALE` sin `locale`. |

**Verificación**: `pnpm turbo build typecheck lint test --force` 25/25 en verde (206 tests en `@fila-ts/react`); e2e en BD `fila_test_wp14cfix` (puertos 4590/3590): nest 47/47, example-api 32/32, Playwright 17/17.

**Queda pendiente**: I7 (conflicto de `docs/WORKPLAN.md` con `wp/1.3b-panel-shell` y lockfile con `wp/1.3c-data-hardening`: se resuelve al integrar), N1 (`toDateOnly` con `Invalid Date`), N3 (`scripts/registry.mjs`), N6 (cookie del sidebar controlado), N7 (pins `cn`/`cva`). Sin verificar: `registry:update` en vivo, RTL en navegador real.
