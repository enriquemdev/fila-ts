import { FilaScope } from '@fila-ts/react';
import type { Metadata } from 'next';
import { UiKit } from './_components/ui-kit';

export const metadata: Metadata = {
  title: 'UI kit · fila-ts',
  description: 'Kitchen sink of the @fila-ts/react primitives, admin shell and theme.',
};

/**
 * Kitchen sink for `@fila-ts/react` (WP1.4): every primitive inside the AdminShell. `FilaScope` is
 * what `FilaPanel` renders around a panel: fila's scope and the portal container (WP2.11).
 */
export default function UiKitPage() {
  return (
    <FilaScope>
      <UiKit />
    </FilaScope>
  );
}
