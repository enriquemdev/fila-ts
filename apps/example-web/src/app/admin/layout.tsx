import { FilaSidebarState } from '@fila-ts/react';
import { cookies } from 'next/headers';
import { ExamplePanel } from './example-panel';

/**
 * The admin panel: `FilaPanel` + the shared example resources. `FilaSidebarState` reads the sidebar
 * cookie on the server (inside its own `<Suspense>`, as `cacheComponents` requires), so a collapsed
 * sidebar is collapsed in the server HTML.
 */
export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return (
    <FilaSidebarState cookies={cookies}>
      <ExamplePanel>{children}</ExamplePanel>
    </FilaSidebarState>
  );
}
