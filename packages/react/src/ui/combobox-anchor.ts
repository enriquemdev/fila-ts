'use client';

// fila-ts: moved out of combobox.tsx so that module only exports components (Fast Refresh).
import * as React from 'react';

/** Ref for `<ComboboxContent anchor={…}>` when the popup should align to a wrapper (e.g. chips). */
export function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}
