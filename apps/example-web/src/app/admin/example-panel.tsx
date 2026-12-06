'use client';

// Resources hold zod schemas and functions: they cannot be passed from a Server Component, so the
// panel is configured in a client module.
import { exampleResources } from '@fila-ts/example-resources';
import { FilaPanel } from '@fila-ts/react';
import { FlaskConicalIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/admin';

// Stable objects (module scope): inline objects would re-render the shell on every panel render.
const brand = { name: 'fila-ts', description: 'Example panel', logo: <FlaskConicalIcon /> };
const shell = { themeToggle: { mode: 'menu' } } as const;

/**
 * The generic panel: the shell (sidebar, header, breadcrumbs) is `FilaPanel`'s default layout, its
 * navigation comes from the resources' `navigation` metadata (groups "Shop" and "Settings", sort, icon keys), and
 * the sidebar state comes from the cookie read in `layout.tsx`. No `authProvider` yet: no user
 * menu.
 */
export function ExamplePanel({ children }: { children: ReactNode }) {
  return (
    <FilaPanel
      basePath="/admin"
      apiUrl={API_URL}
      resources={exampleResources}
      brand={brand}
      linkComponent={Link}
      shell={shell}
    >
      {children}
    </FilaPanel>
  );
}
