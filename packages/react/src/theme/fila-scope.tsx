'use client';

import { type ComponentProps, useRef } from 'react';
import { FilaPortalContainerContext } from '../ui/portal-container.ts';

/**
 * How large the panel's interactive targets are. `comfortable` (default) is the desktop shadcn
 * look; `touch` makes every target at least 44×44 px, form controls 16 px (no iOS zoom on focus)
 * and widens the icon rail (styles.css, `[data-fila-density="touch"]`).
 */
export type FilaDensity = 'comfortable' | 'touch';

export interface FilaScopeProps extends ComponentProps<'div'> {
  /** Default `comfortable`. */
  density?: FilaDensity;
}

/**
 * The root of fila's styles (`data-fila-scope`): its rules, density and host-CSS guard apply inside
 * it, and the primitives portal into a container inside it, so dialogs, menus and popovers are
 * themed like the panel even when the host sets `--fila-*` tokens on a wrapper. `FilaPanel`
 * renders one; use it directly around fila components outside a panel. Extra props (e.g.
 * `className`, `style` with `--fila-*` tokens) go to the root `<div>`.
 */
export function FilaScope({ density = 'comfortable', children, ...props }: FilaScopeProps) {
  const portalContainer = useRef<HTMLDivElement>(null);
  return (
    <div data-fila-scope="" data-fila-density={density} {...props}>
      {/* First child: its ref is attached before the children's layout effects run, so a popup that
          is open on mount already finds it. Popups are fixed/absolute and stack with z-index. */}
      <div data-fila-portal="" ref={portalContainer} />
      <FilaPortalContainerContext.Provider value={portalContainer}>
        {children}
      </FilaPortalContainerContext.Provider>
    </div>
  );
}
