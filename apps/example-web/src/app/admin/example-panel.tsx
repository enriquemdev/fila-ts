'use client';

// Resources hold zod schemas and functions: they cannot be passed from a Server Component, so the
// panel is configured in a client module.
import { exampleResources } from '@fila-ts/example-resources';
import { type FilaDensity, FilaPanel } from '@fila-ts/react';
import { FlaskConicalIcon } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useSyncExternalStore } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/admin';

// Stable objects (module scope): inline objects would re-render the shell on every panel render.
const brand = { name: 'fila-ts', description: 'Example panel', logo: <FlaskConicalIcon /> };
const shell = { themeToggle: { mode: 'menu' } } as const;
// The demo API reads its synthetic role (admin | viewer) from the `fila_demo_role` cookie, which a
// browser only sends to another origin (port) with credentials. A real app sends its session.
const dataProviderOptions = { credentials: 'include' } as const;

/**
 * Density from the `fila_density` cookie (`touch` | `comfortable`), so one build serves the desktop
 * and the touch e2e projects. A real host usually picks one (`density="touch"` for a tablet app).
 * The server snapshot is the default: hydration never mismatches, a touch cookie applies right after.
 */
function useDemoDensity(): FilaDensity {
  return useSyncExternalStore(
    () => () => {},
    () => (/(?:^|;\s*)fila_density=touch(?:;|$)/.test(document.cookie) ? 'touch' : 'comfortable'),
    () => 'comfortable',
  );
}

/**
 * The generic panel: the shell (sidebar, header, breadcrumbs) is `FilaPanel`'s default layout, its
 * navigation comes from the resources' `navigation` metadata (groups "Shop" and "Settings", sort, icon keys), and
 * the sidebar state comes from the cookie read in `layout.tsx`. No `authProvider` yet: no user
 * menu. The user's abilities come from `GET /_me` (WP2.1): set the cookie `fila_demo_role=viewer`
 * to browse as the read-only viewer.
 */
export function ExamplePanel({ children }: { children: ReactNode }) {
  const density = useDemoDensity();
  return (
    <FilaPanel
      density={density}
      basePath="/admin"
      apiUrl={API_URL}
      dataProviderOptions={dataProviderOptions}
      resources={exampleResources}
      brand={brand}
      linkComponent={Link}
      shell={shell}
    >
      {children}
    </FilaPanel>
  );
}
