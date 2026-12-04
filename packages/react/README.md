# @fila-ts/react

React/Next.js admin panel for fila-ts: renders the resources defined with `@fila-ts/core` on top of
[Refine](https://refine.dev) (headless) and shadcn/ui tokens. Inspired by
[Filament](https://filamentphp.com) (MIT); not affiliated with it.

Everything with global React context is a **peer dependency** (`react`, `next`, `@refinedev/*`,
`@tanstack/react-query`, `@tanstack/react-table`, `react-hook-form`, `next-themes`, `sonner`, `zod`,
`@fila-ts/core`): one instance per app.

## UI / Layout / Theme

A live kitchen sink of everything below is at `/ui-kit` in `apps/example-web`.

### Host setup (styles, peers, providers)

```bash
pnpm add @fila-ts/react @base-ui/react next-themes sonner react react-dom
```

`@base-ui/react` (the primitives) is a **peer** too. Plain libraries (`lucide-react`,
`react-day-picker`, `class-variance-authority`, `cn`) are regular dependencies.

In the host's global stylesheet (Tailwind v4, created by `shadcn init`), add one line after the
Tailwind imports so Tailwind scans the package's classes:

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "shadcn/tailwind.css";
@import "@fila-ts/react/styles.css"; /* ← the only line the host adds */
```

Mount the providers **once** in the root layout. The package only consumes them:

```tsx
'use client';
import { FilaToaster } from '@fila-ts/react';
import { ThemeProvider } from 'next-themes';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
      <FilaToaster richColors closeButton />
    </ThemeProvider>
  );
}
```

`<html suppressHydrationWarning>` is required by next-themes. If the host already mounts shadcn's
`<Toaster>`, don't mount `FilaToaster` too: `toast()` from `sonner` renders in whichever one exists.

### Theme tokens (what the host must define)

The package **defines no colors, radii or fonts**. It only uses shadcn's semantic utilities
(`bg-primary`, `text-muted-foreground`, `rounded-lg`, `bg-sidebar`…), which resolve to the host's CSS
variables through shadcn's `@theme inline` block. So the host's theme applies as is, and changing
`--primary` or `--radius` restyles every component. `shadcn init` (any base color) generates all of
these in `:root` and `.dark`:

| Group | Variables |
|---|---|
| Surfaces | `--background` `--foreground` `--card` `--card-foreground` `--popover` `--popover-foreground` |
| Brand / states | `--primary` `--primary-foreground` `--secondary` `--secondary-foreground` `--muted` `--muted-foreground` `--accent` `--accent-foreground` `--destructive` |
| Lines / focus | `--border` `--input` `--ring` |
| Sidebar | `--sidebar` `--sidebar-foreground` `--sidebar-primary` `--sidebar-primary-foreground` `--sidebar-accent` `--sidebar-accent-foreground` `--sidebar-border` `--sidebar-ring` |
| Shape | `--radius` (the `--radius-sm…4xl` scale is derived from it in `@theme inline`) |
| Fonts (optional) | `--font-sans`, `--font-heading` (`@theme inline`) |

Also needed from `shadcn/tailwind.css` (imported by `shadcn init`): the `data-open`, `data-closed`,
`data-checked`… custom variants and `@custom-variant dark (&:is(.dark *))`. Charts tokens are not
used yet.

> **Contrast.** With shadcn's default *neutral* light palette, `--muted-foreground` on `--muted`
> (avatar fallbacks, kbd) measures 4.34:1 and destructive tints (`destructive` badge/button) 4.0:1,
> slightly under WCAG AA for small text; the dark palette passes. Hosts that need strict AA should
> darken `--muted-foreground` / `--destructive` in `:root`.

### Primitives (`ui/`)

shadcn 4.24 `base-nova` components on [Base UI](https://base-ui.com), same API and classes as
`shadcn add` produces (MIT, copied from the shadcn registry). Composition uses Base UI's `render`
prop (not `asChild`): `<DialogTrigger render={<Button variant="outline" />}>Edit</DialogTrigger>`.

| Module | Exports |
|---|---|
| button | `Button`, `buttonVariants`, `ButtonProps`, `ButtonVariantProps` |
| button-group | `ButtonGroup`, `ButtonGroupText`, `ButtonGroupSeparator`, `buttonGroupVariants` |
| input, textarea, label | `Input`, `Textarea`, `Label` |
| field | `Field`, `FieldLabel`, `FieldDescription`, `FieldError` (`errors` prop de-duplicates messages), `FieldGroup`, `FieldSet`, `FieldLegend`, `FieldContent`, `FieldTitle`, `FieldSeparator`, `fieldVariants` |
| input-group | `InputGroup`, `InputGroupAddon`, `InputGroupButton`, `InputGroupInput`, `InputGroupText`, `InputGroupTextarea`, `inputGroupAddonVariants`, `inputGroupButtonVariants` |
| select | `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator`, `SelectScrollUpButton`, `SelectScrollDownButton` |
| combobox | `Combobox`, `ComboboxInput` (`showTrigger`, `showClear`), `ComboboxContent`, `ComboboxList`, `ComboboxItem`, `ComboboxEmpty`, `ComboboxGroup`, `ComboboxLabel`, `ComboboxCollection`, `ComboboxSeparator`, `ComboboxTrigger`, `ComboboxValue`, `ComboboxChips`, `ComboboxChip`, `ComboboxChipsInput`, `useComboboxAnchor` |
| checkbox, switch, radio-group | `Checkbox`, `Switch`, `RadioGroup`, `RadioGroupItem` |
| calendar, date-picker | `Calendar`, `CalendarDayButton`, `DatePicker`, `DateRangePicker` (+ `DatePickerProps`, `DateRangePickerProps`) |
| dialog, alert-dialog, sheet | `Dialog*`, `AlertDialog*` (incl. `AlertDialogAction`/`Cancel`/`Media`), `Sheet*` |
| dropdown-menu, popover, tooltip | `DropdownMenu*` (items, checkbox/radio items, sub-menus, shortcut), `Popover*`, `Tooltip`, `TooltipTrigger`, `TooltipContent`, `TooltipProvider` |
| table, pagination | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`; `Pagination*` |
| display | `Badge`, `badgeVariants`, `Avatar*`, `Breadcrumb*`, `Card*`, `Collapsible*`, `Empty*`, `emptyMediaVariants`, `Kbd`, `KbdGroup`, `ScrollArea`, `ScrollBar`, `Separator`, `Skeleton`, `Spinner` |
| sidebar | `SidebarProvider`, `Sidebar`, `SidebarInset` (takes `render`), `SidebarTrigger`, `SidebarRail`, `SidebarHeader`/`Content`/`Footer`, `SidebarGroup*`, `SidebarMenu*`, `SidebarInput`, `SidebarSeparator`, `sidebarMenuButtonVariants`, `useSidebar`, `SidebarContextProps` |
| toaster | `FilaToaster`, `FilaToasterProps` |

`DatePicker` / `DateRangePicker` are controlled (`value`, `null` = empty) or uncontrolled
(`defaultValue`), report `onValueChange(Date | undefined)` / `onValueChange(DateRange | undefined)`,
and take `id`/`aria-*` for their trigger, `locale` (date-fns), `formatDate` and `calendarProps`.
The default label uses `Intl.DateTimeFormat`, so it formats in the runtime's timezone.

Differences from a plain `shadcn add`: `cva` variants and the sidebar context/hook live in their own
modules (Fast Refresh); calendar slot components are hoisted (no remount per render) and the day
button reads the locale from react-day-picker's context; the desktop `Sidebar` is an `<aside>`;
`SidebarInset` accepts `render`; the sidebar cookie is `fila_sidebar_state`; combobox trigger/clear
buttons have accessible names.

### Layout (`layout/`)

Presentational and **driven by props**: no Refine, no router. The panel (or any host) passes the
navigation, the current path, breadcrumbs, the user and a link component.

```tsx
'use client';
import { AdminShell, PageHeader, Button, type NavGroup } from '@fila-ts/react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const navigation: NavGroup[] = [
  { items: [{ label: 'Dashboard', href: '/admin', icon: <HomeIcon /> }] },
  {
    label: 'Shop', // labeled groups are collapsible (collapsible: false to opt out, defaultOpen)
    items: [
      { label: 'Orders', href: '/admin/orders', icon: <ShoppingCartIcon />,
        badge: { content: 12, variant: 'destructive', label: '12 pending orders' } },
      { label: 'Catalog', href: '/admin/catalog', items: [{ label: 'Products', href: '/admin/products' }] },
    ],
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <AdminShell
      brand={{ name: 'Acme', description: 'Admin', href: '/admin', logo: <AcmeLogo /> }}
      navigation={navigation}
      currentPath={usePathname()}
      linkComponent={Link}
      breadcrumbs={[{ label: 'Orders', href: '/admin/orders' }, { label: 'Edit' }]}
      headerActions={<GlobalSearch />}
      user={{ name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl }}
      userMenuItems={[{ label: 'Profile', href: '/admin/profile', icon: <UserIcon /> }]}
      onSignOut={logout}
    >
      <PageHeader title="Orders" description="…" actions={<Button>New order</Button>} />
      {children}
    </AdminShell>
  );
}
```

| Export | What it is |
|---|---|
| `AdminShell` / `AdminShellProps` | Sidebar (collapsible to icons, a sheet on mobile, `Ctrl/⌘+B`) + sticky header + `<main>`; skip link. Props: `brand`, `navigation`, `currentPath`, `breadcrumbs`, `headerActions`, `user`, `userMenuItems`, `onSignOut`, `themeToggle` (`false` or `ThemeToggleProps`), `sidebarFooter`, `sidebarCollapsible` (`icon`/`offcanvas`), `defaultSidebarOpen` / `sidebarOpen` + `onSidebarOpenChange`, `linkComponent`, `labels` (i18n), `contentClassName` |
| `AdminSidebar`, `AdminNav`, `AdminHeader`, `AdminBreadcrumbs`, `UserMenu` | The pieces, to compose a custom shell (must be inside `SidebarProvider`; they read the link component and labels from `AdminShell`'s context, defaulting to `<a>` and English) |
| `PageHeader` | Title (`h1` by default, `headingLevel`), description, `actions`, `children`. Server-safe |
| `EmptyState`, `ErrorState`, `LoadingState` | Empty (icon, title, description, `action`); error (`role="alert"`, `onRetry`, `retryLabel`, `action`); loading (`role="status"`, `spinner` or `skeleton` rows). Server-safe |
| Types | `NavGroup`, `NavItem`, `NavBadge`, `NavBadgeVariant`, `ShellBrand`, `BreadcrumbEntry`, `ShellUser`, `UserMenuItem`, `ShellLinkComponent`, `ShellLinkProps`, `AdminShellLabels`, `defaultShellLabels` |
| `resolveActiveHref(groups, path)`, `pathMatches(href, path)` | Active-item logic: the longest `href` that is the path or an ancestor wins (`/admin` is not active on `/admin/orders`); query/hash ignored. `NavItem.isActive` overrides it |

The sidebar state is written to the `fila_sidebar_state` cookie; a server layout can read it and pass
`defaultSidebarOpen` to avoid a flash.

### Theme (`theme/`)

| Export | What it is |
|---|---|
| `ThemeToggle` / `ThemeToggleProps` | `mode="toggle"` (light ↔ dark button, default) or `mode="menu"` (Light / Dark / System radio menu); `labels` for i18n. Uses next-themes' `useTheme()` |
| `useHydrated()` | `false` on the server and during hydration, `true` after. The toggle renders the stored theme only after hydration, so there is no hydration mismatch |

### Development (UI)

- `pnpm --filter @fila-ts/react test` — vitest. Node tests run in Vite's SSR environment; DOM tests opt
  in with a `// @vitest-environment jsdom` docblock (Testing Library + user-event + axe-core).
- `pnpm --filter @fila-ts/react build` — tsdown, `unbundle` (keeps `"use client"` per module).
- Each module exports only components; `cva` variants, contexts and hooks go in separate files so
  Fast Refresh keeps working.
