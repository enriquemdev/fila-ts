import { HostConflictPanel } from './host-panel';
import './hostile.css';

/**
 * Host-conflict fixture (WP2.11): a second panel at /host-conflict inside a "host app" with hostile
 * unlayered CSS (`hostile.css`) and its own design tokens mapped to fila's on a wrapper
 * (`--fila-primary: var(--brand)`), the way a host embeds the panel. `e2e/host-conflict.spec.ts`
 * checks computed styles on both sides.
 */
export default function HostConflictLayout({ children }: LayoutProps<'/host-conflict'>) {
  return (
    <div className="host-app">
      <header data-testid="host-header">
        <a href="#host">Host link</a>
        <button type="button">Host button</button>
      </header>
      <div
        data-testid="host-wrapper"
        style={{ '--fila-primary': 'var(--brand)' } as React.CSSProperties}
      >
        <HostConflictPanel>{children}</HostConflictPanel>
      </div>
    </div>
  );
}
