# Revisión WP2.3 · Infolist + View + layouts (`@fila-ts/react` + ejemplo `orders`)

- **Alcance**: `5586674` ... `origin/wp/2.3-infolist-layouts` (`f3ac254`), 24 archivos (+3 766 / -137).
- **Revisor**: revisión cruzada independiente (otra cuenta). Fecha: 2026-12-06.
- **Veredicto**: **MERGE tras I1** (en el commit de integración con `main`: una condición en `ResourceView` y dos conflictos triviales). I2 e I3 pueden pasar a WP2.4, que se queda con `form/**` en la Ola B, siempre que se anoten como arrastres. Ningún bloqueante.

---

## 1. Verificación

| Comprobación | Resultado |
|---|---|
| `pnpm i` | ✅ Sin cambios de lockfile. |
| `pnpm turbo build typecheck lint test --force` (rama) | ✅ **27/27**. Unit: core **562**, nest **315**, react **399**, example-resources **29**, contract-tests **3**, example-api **1**. |
| `pnpm e2e` (rama; DBngin :5432, BD `fila_test_wp23rv`, 4733/3733, `.next-e2e-wp23rv`) | ✅ nest **68/68**, API **161/161**, Playwright **39/39** a la primera (incluye los 3 de `infolist-layouts.spec.ts`). |
| Merge local con `origin/main` (`abcd47e`: WP2.1 + WP2.8), sin commitear ni pushear | ⚠️ Dos conflictos triviales (ver §4). Resueltos en local: `turbo build typecheck lint test --force` **27/27** (react **514**, nest **322**, contract **4**) y `pnpm e2e` nest **68**, API **195/195**, Playwright **45/45** (incluidos `policies.spec.ts` y el `admin-smoke` resuelto). Después, `git merge --abort`. |
| Mutaciones en cliente (revertidas) | `formNodeVisibility` → siempre `true`: **2 fallos**. Sin reveal en tabs: **2**. Sin `skippable` en edit: **1**. `link` desactivado: **1**. **No los detecta ningún test unitario**: `keepMounted={false}` en `ResourceForm`, quitar la comprobación del `submitter` (Next envía el form entero) y quitar el `required` dinámico de `validateWizardStep` (ver N4). La segunda la detecta el Playwright del wizard. |
| Sonda (test temporal, borrado) | Confirma **I3**: con un valor inválido en un campo que después se oculta, Create no envía nada y no se ve ningún error. El control (valor válido y luego oculto) sí hace el POST. |

Limpieza: BD `fila_test_wp23rv` borrada, `.env` temporal, `.next-e2e-wp23rv`, `test-results` y `playwright-report` borrados, `apps/example-web/tsconfig.json` revertido.

---

## 2. Lo revisado y correcto

- **`SchemaRenderer` único** (`schema/schema-renderer.tsx`): es genérico en hoja (`L`) y contexto (`C`) y recibe `isNodeVisible`, `renderLeaf` y `getLeafId`, así que form e infolist lo comparten sin ramas y el modal de actions de 2.2 solo tiene que dar su `renderLeaf` y un `validateStep`. Section (titulada, sin título, `aside`, `collapsible`/`collapsed` con reveal), grid, fieldset con `<legend>`, tabs (Base UI) y wizard como único nodo raíz cumplen §14.1. Los `key` son estables: `node.key` o la posición.
- **Grid responsive** (`schema/grid.ts`): clases literales para el escáner de Tailwind, clamp 1…12, `grid-cols-1` si un mapa por breakpoint no trae `default`, y `columnSpan` en número, `'full'` o por breakpoint, tanto en hojas como en nodos.
- **Visibilidad en forms**: se calcula solo con `resolveFormState` (`resolveClientFormState`), con `schema: resource.input` en create y `record` en edit. `formNodeVisibility` muestra un contenedor si alguna hoja es visible, y esa visibilidad ya incluye la de todos sus contenedores en el punto fijo (`form-rules.ts:166-170`). Un contenedor con `visible: false` y hojas "visibles" se oculta bien, y un valor falsificado en un campo no escribible no desbloquea secciones (cubierto con un test que la mutación detecta). El cliente no reimplementa reglas.
- **Tabs y pasos montados** (`keepMounted`), contadores de errores, reveal de tab, sección o paso desde un error de cliente o un 422 (cubierto en unit y en el Playwright de `resource-form`, el 422 de `reference` vuelve al paso 1).
- **Wizard en create**: "Next" valida el paso (`trigger` de zod sobre las hojas visibles y no deshabilitadas, más el `required` resuelto). No se puede saltar a pasos posteriores desde la lista de pasos (`isFutureBlocked` + validación encadenada). Enter: el botón por defecto en un paso intermedio es "Next" (`type="submit"`, `data-wizard-next`), porque los `Tabs.Tab` de Base UI, los triggers de `Collapsible` y los botones de paso son `type="button"` (comprobado en `useButton` de Base UI 1.9). En el último paso Enter envía, que es lo esperado, y si un paso anterior quedó inválido el reveal lleva a él. No hay doble envío al pasar de "Next" a "Create": son elementos distintos y el evento ya se consumió.
- **Wizard en edit**: `skippable` + Save en todos los pasos; el PATCH lleva solo los campos sucios (Playwright: guarda `notes` de una tab no activa).
- **View/infolist**: `ResourceView` como vista `show` por defecto, con estados de carga, error y 404 sin reintentos. Usa los renderers de `ColumnCell`, `formatState` que falla cerrado y `hiddenLabel` como `sr-only`. `copyable` copia el valor sin truncar y anuncia "Copied" en un `role=status`. `link` solo enlaza paths de relación cuyo destino está en el panel, con `Object.hasOwn` (sin prototipo). Los headings son `h2` bajo el `h1` de la página y axe pasa en light y dark (view y paso 2 del wizard). El contraste de las tabs inactivas y de las descripciones de paso está corregido (`f3ac254`).
- **Quitar `customer.email` del infolist**: justificado. §15 añade los paths de relación del infolist al `select`, que también sale en las listas, y eso cambiaría respuestas y tests de `nest`. La aceptación solo pide `copyable` y `link` al customer.
- **Desviaciones**: `orders` como wizard (era el único resource de la lane y la aceptación pide un wizard). Los cambios en `admin-smoke` y `resource-form` son mínimos y no pierden cobertura: los pasos de wizard se añaden sin quitar asserts. Que la tabla no pinte "View" está bien acotado, porque `table/**` no era de 2.3; la columna título ya enlaza a la view y 2.2 migra a `resolveActions`.
- **Propiedad de archivos**: solo `react/src/{schema,infolist,form}/**`, `panel/default-views.ts`, `index.ts`, `orders.ts`, specs de Playwright y docs. Nada en `routing/**`.

---

## 3. Hallazgos

### Bloqueantes
Ninguno.

### Importantes

**I1. Integración con WP2.1: `ResourceView` enseña "Edit" a quien no puede editar.**
`packages/react/src/infolist/resource-view.tsx:71-77` pinta el enlace Edit siempre que hay registro. En `main`, `GET /:resource/:id` ya trae `$abilities` y la guarda de edit de 2.1 (`routing/route-access.tsx`) bloquea la página.
- *Escenario*: el `viewer` del ejemplo (`view: anyone`, `update: isAdmin`) abre `/admin/orders/:id`, ve "Edit", lo pulsa y acaba en "You do not have permission to edit this order." Contradice "ocultar y deshabilitar en la UI" (2.1) y lo que 2.2 tendrá que asegurar ("viewer no ve botones de escritura").
- *Arreglo (en el merge)*: `const canEdit = getRecordAbilities(result)?.update !== false;` (de `@fila-ts/core`, optimista sin `$abilities`, igual que 2.1) y pintar `defaultActions` solo con `canEdit`. Test unitario: un registro con `$abilities: { update: false }` no muestra Edit. Opcional: un paso en `policies.spec.ts` que abra la view de un order como viewer y compruebe que no hay link Edit.

**I2. `can()` es `false` por defecto en `ResourceForm`/`ResourceInfolist` aunque `main` ya tiene abilities.**
`packages/react/src/form/resource-form.tsx:101-104,244-255` y `infolist/resource-infolist.tsx:48-61`: sin la prop, `resolveFormState` recibe `can: undefined` (`form-rules.ts:140-142` → `false`) y el infolist hace lo mismo. Las vistas por defecto (`ResourceCreateView`, `ResourceEditView`, `ResourceView`) nunca pasan `can`.
- *Escenario*: un campo `visible: ({ can }) => can('update')` o una entrada `visible: ({ can }) => can('delete')` quedan siempre ocultos en el panel, incluso para un admin. Al falsear `visible`, también se ocultan sus contenedores y se salta su `required`. Cuando WP2.4 imponga las reglas en el servidor con la policy real, cliente y servidor dejarán de coincidir. Hoy no lo usa ningún resource del ejemplo y no es un problema de seguridad (falla cerrado y el valor oculto se sigue enviando).
- *Arreglo*: el `can` por defecto debe salir de 2.1 en las vistas por defecto: `abilityChecker(useAbilities().forResource(resource.name), getRecordAbilities(record))` (core `policy/abilities.ts:463`). Se puede hacer en el commit de integración (2.3 es dueña de `form/**` e `infolist/**` hasta que cierre la Ola A) o anotarlo como arrastre de **2.4** (`can` + `canWriteField` desde `$abilities.fields`/`_me.fields`, que ya está en su contenido). La desviación WP2.3 dice "queda para 2.2/2.4": conviene fijar una sola lane, 2.4.

**I3. Un valor inválido en un campo que se oculta bloquea el envío sin mostrar ningún error.**
`resource-form.tsx:148-155` valida todo `input` con zod, y `:651-672` y `form-field-renderer.tsx` desmontan el campo oculto. `onInvalid` (`:414-423`) hace reveal y focus sobre un campo que no está en pantalla. Antes de 2.3 los campos ocultos se pintaban siempre, así que este estado es nuevo.
- *Escenario (sonda)*: `reason: z.string().min(5).nullish()` en una sección `visible: get('escalated')`. Se activa "Escalated", se escribe "ab" en Reason, se desactiva y se pulsa Create: no hay POST, no hay texto de error ni banner y el contador de la tab (si lo hay) cuenta un error invisible.
- *Arreglo (arrastre de 2.4, que hace el "aparece/desaparece")*: envolver el resolver para descartar los errores de campos con `visible === false` en `clientFormStateRef` (o validar `pick` de los escribibles) y alinear el payload con lo que el servidor descartará. Si no, mostrar los errores de campos no visibles en el banner `_form`. Test: la sonda de arriba.

### Nits

**N1. `closureNodeVisibility` no tiene en cuenta los contenedores anidados.** `schema/form-state.ts:55-62`: `leaves.some(isLeafVisible)` mira solo el `visible` de cada entrada. Con `section > grid(visible: false) > entry` la sección se pinta como una tarjeta vacía con su heading. *Arreglo*: calcular la visibilidad de cada hoja con `walkSchema` (sus `containers`), como hace `applyFormRules`, o recursivamente.

**N2. `copyable` dice "Copied" sin portapapeles.** `infolist/infolist-entry.tsx:142`: `await navigator.clipboard?.writeText(...)` no lanza si `navigator.clipboard` es `undefined` (HTTP fuera de `localhost`, contexto no seguro). Pasa a `copied` y anuncia "Copied" sin haber copiado nada. *Arreglo*: `if (!navigator.clipboard) return;` antes del `try` (u ocultar el botón).

**N3. Enter en un paso intermedio de un wizard en edit avanza de paso en vez de guardar.** `schema-wizard.tsx:319-331`: con `submitOnEveryStep`, "Next" (`type="submit"`) va antes que Save en el DOM y es el botón por defecto. Es inocuo (no valida ni envía), pero en edit lo esperable es guardar. *Arreglo*: en edit, `nextSubmits: false` (Next como `type="button"`), o poner Save antes en el DOM y ordenarlo con CSS.

**N4. Huecos de test.**
`resource-form.layouts.test.tsx:262-273`: el "Enter avanza" pasa aunque Enter envíe el form entero, porque el email vacío del paso 2 falla y el reveal salta al paso 2. *Arreglo*: hacer opcional algún campo del paso 2 o comprobar que, tras Enter, Email no tiene `aria-invalid`. Tampoco hay test unitario de `keepMounted` (sin él siguen pasando todos, porque RHF conserva los valores con `shouldUnregister: false`) ni del `required` dinámico dentro de `validateWizardStep` (`resource-form.tsx:481-487`).

**N5. `page-header.test.tsx` "intermitente": es un timeout de import en frío, no una carrera.** `panel/page-header.test.tsx:273-275` hace `await import('../index.ts')` dentro del test. Importa todo el barril de `@fila-ts/react` (Refine, Base UI, TanStack…) con el timeout por defecto de 5 s. Solo tarda ~0,8 s, pero el archivo pasa a ~3,6 s bajo `turbo --force` con 27 tareas, y con varias lanes en paralelo supera los 5 s. WP2.3 lo agrava un poco: añade `schema/*` e `infolist/*` al barril. Es previo (WP1.3b). *Arreglo*: import estático de `../index.ts` al principio (el coste pasa a la recolección, sin timeout por test) o `{ timeout: 20_000 }` en ese `it`.

**N6. `formNodeVisibility(clientFormState)` crea una función nueva en cada render** (`resource-form.tsx:624`), así que los `useMemo` de `SchemaTabs`/`SchemaWizard` se recalculan siempre. Es barato y correcto; un `useMemo` sobre `clientFormState` lo evita.

**N7. Docs.** `docs/usage.md:319` dice "add `'view'` to `table.actions` to declare the row action": conviene añadir que la tabla lo pinta desde 2.2 (hoy solo la columna título enlaza a la view). El `required` dinámico no se ve en el label (`form-field-renderer.tsx` no pinta `aria-required` ni asterisco); queda para 2.4.

---

## 4. Integración con `main` (WP2.1 + WP2.8)

- **Conflictos** (los dos de contenido, resueltos en local):
  - `apps/example-web/e2e/admin-smoke.spec.ts`: en el `edit` de orders, mantener el clic al paso *Details* (2.3) **y** elegir `'Processing'` (2.1: un order `shipped`/`delivered` no se puede borrar y el smoke lo borra después).
  - `docs/usage.md`: las dos lanes añaden secciones en el mismo sitio. Mantener *Form layouts* y *View page and infolist* (2.3) seguidas de *Advanced filters* (2.8).
- **Código**: `index.ts`, `WORKPLAN.md` y el resto se mezclan solos. Con esos dos arreglos, build/typecheck/lint/test y e2e quedan en verde (§1).
- **En el commit de integración**: I1 (Edit según `$abilities.update`) y, si se quiere cerrar ya, I2 (`can` por defecto desde `useAbilities` + `$abilities`). Las vistas por defecto no necesitan nada más de 2.1: la ruta `show` sigue `allowed` en `useRouteAccess` (el servidor responde 403 a `view`) y `FilaForbidden` ya cubre `show`.
- **Para 2.2**: botón View en la tabla con `resolveActions`, cabecera de View con `resolveActions(resource, 'view')` y abilities (sustituye a I1), y que el modal de actions reutilice `SchemaRenderer` + `validateWizardStep`. Opcional: no pintar `link` hacia un destino sin `viewAny` en `_me`.
- **Para 2.4**: I2 (si no se cierra en el merge), I3, N3, el `required` visible y `canWriteField` desde `$abilities.fields`/`_me.fields`.

## Correcciones (orquestador, en el merge con main)

| Hallazgo | Arreglo |
|---|---|
| Integración | Conflictos con WP2.1/2.8 resueltos: `admin-smoke.spec.ts` (paso *Details* + `Processing`, porque un order `shipped` ya no se puede borrar) y `docs/usage.md` (se quedan las dos secciones). |
| **I1** | `ResourceView` solo muestra **Edit** si `$abilities.update !== false`. Test en `resource-view.test.tsx`. |
| **I2** | Nuevo `useSchemaAbilities(resource, record?)` en `panel/abilities.tsx`: `can`/`canWriteField` por defecto de `ResourceForm`, `ResourceInfolist` y `ResourceView` a partir de `_me` y `$abilities` (optimista mientras no se conocen, como `allows()`). Las props `can`/`canWriteField` siguen mandando si se pasan. Test en `schema-abilities.test.tsx`. |
| Timeout `page-header.test.tsx` | Límite de 20 s en el test que importa en frío el barril del paquete. |
| **I3**, nits | Relevo a 2.4 / 2.2 (WORKPLAN §7, Ola B). |

