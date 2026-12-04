import type { Metadata } from 'next';
import { UiKit } from './_components/ui-kit';

export const metadata: Metadata = {
  title: 'UI kit · fila-ts',
  description: 'Kitchen sink of the @fila-ts/react primitives, admin shell and theme.',
};

/** Kitchen sink for `@fila-ts/react` (WP1.4): every primitive inside the AdminShell. */
export default function UiKitPage() {
  return <UiKit />;
}
