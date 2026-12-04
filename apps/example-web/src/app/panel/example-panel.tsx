'use client';

// Resources hold zod schemas and functions: they cannot be passed from a Server Component, so the
// panel is configured in a client module.
import { exampleResources } from '@fila-ts/example-resources';
import { FilaPanel } from '@fila-ts/react';
import type { ReactNode } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/admin';

export function ExamplePanel({ children }: { children: ReactNode }) {
  return (
    <FilaPanel basePath="/panel" apiUrl={API_URL} resources={exampleResources}>
      {children}
    </FilaPanel>
  );
}
