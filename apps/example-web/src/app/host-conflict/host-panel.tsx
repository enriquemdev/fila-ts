'use client';

import { exampleResources } from '@fila-ts/example-resources';
import { FilaPanel } from '@fila-ts/react';
import Link from 'next/link';
import type { ReactNode } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/admin';
const dataProviderOptions = { credentials: 'include' } as const;

export function HostConflictPanel({ children }: { children: ReactNode }) {
  return (
    <FilaPanel
      basePath="/host-conflict"
      apiUrl={API_URL}
      dataProviderOptions={dataProviderOptions}
      resources={exampleResources}
      brand="Host panel"
      linkComponent={Link}
      defaultSidebarOpen
    >
      {children}
    </FilaPanel>
  );
}
