import { FilaSidebarState } from '@fila-ts/react';
import { cookies } from 'next/headers';
import { ExamplePanel } from './example-panel';

/**
 * The generic panel (WP1.3/WP1.3b): `FilaPanel` + the shared example resources, next to the
 * hand-made WP0.2 admin at /admin (which WP1.7 removes). `FilaSidebarState` reads the sidebar
 * cookie on the server (inside its own `<Suspense>`, as `cacheComponents` requires), so a collapsed
 * sidebar is collapsed in the server HTML.
 */
export default function PanelLayout({ children }: LayoutProps<'/panel'>) {
  return (
    <FilaSidebarState cookies={cookies}>
      <ExamplePanel>{children}</ExamplePanel>
    </FilaSidebarState>
  );
}
