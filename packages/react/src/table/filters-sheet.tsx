'use client';

import { ListFilterIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '../ui/sheet.tsx';
import { useMediaQuery } from './use-responsive.ts';

/** Below this viewport width (Tailwind's `md`) the table filters open in a bottom sheet. */
export const FILTERS_SHEET_QUERY = '(max-width: 767px)';

/**
 * The table's filter controls (WP2.11): inline (wrapping with the toolbar) on wide screens, behind
 * a "Filters" button that opens a bottom sheet on phones. The controls are the same components in
 * both places; their values live in the table state, so moving them loses nothing.
 */
export function FilterArea({
  label,
  activeCount,
  children,
}: {
  /** The sheet's title, e.g. "Filter customers". */
  readonly label: string;
  /** Active filters, shown on the button. */
  readonly activeCount: number;
  readonly children: ReactNode;
}) {
  const narrow = useMediaQuery(FILTERS_SHEET_QUERY);
  if (!narrow) return children;
  return (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" data-slot="filters-sheet-trigger" />}>
        <ListFilterIcon data-icon="inline-start" aria-hidden />
        Filters
        {activeCount > 0 && (
          <Badge variant="secondary" className="tabular-nums">
            {activeCount}
            <span className="sr-only"> active</span>
          </Badge>
        )}
      </SheetTrigger>
      <SheetContent side="bottom" className="rounded-t-fila-xl">
        <SheetHeader className="pb-0">
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription className="sr-only">
            Changes apply to the table right away.
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4 pb-4 *:w-full *:max-w-none">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
