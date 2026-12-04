import * as React from 'react';

/** Ref for `<ComboboxContent anchor={…}>` when the popup should align to a wrapper (e.g. chips). */
export function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}
