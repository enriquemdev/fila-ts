import { ExamplePanel } from './example-panel';

/**
 * The generic panel (WP1.3): `FilaPanel` + the shared example resources, next to the hand-made
 * WP0.2 admin at /admin (which WP1.7 removes).
 */
export default function PanelLayout({ children }: LayoutProps<'/panel'>) {
  return <ExamplePanel>{children}</ExamplePanel>;
}
