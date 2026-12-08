import { cn } from 'cn';
import type * as React from 'react';

export interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Header actions (Filament's `getHeaderActions()`): buttons, menus… Wrap on small screens. */
  actions?: React.ReactNode;
  /** Optional content under the title row (tabs, stats…). */
  children?: React.ReactNode;
  /** Heading level of the title. Default `1` (one per page). */
  headingLevel?: 1 | 2 | 3;
  className?: string;
}

/** Page title row: heading + description on the left, actions on the right. Server-safe. */
export function PageHeader({
  title,
  description,
  actions,
  children,
  headingLevel = 1,
  className,
}: PageHeaderProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div data-slot="page-header" className={cn('flex flex-col gap-4', className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <Heading
            data-slot="page-title"
            className="truncate font-fila-heading font-semibold text-2xl tracking-tight"
          >
            {title}
          </Heading>
          {description && <p className="text-fila-muted-foreground text-sm">{description}</p>}
        </div>
        {actions && (
          <div
            data-slot="page-header-actions"
            className="flex shrink-0 flex-wrap items-center gap-2"
          >
            {actions}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
