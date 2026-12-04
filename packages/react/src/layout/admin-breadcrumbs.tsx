'use client';

import { cn } from 'cn';
import { Fragment } from 'react';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '../ui/breadcrumb.tsx';
import { useShellContext } from './shell-context.ts';
import type { BreadcrumbEntry } from './types.ts';

export interface AdminBreadcrumbsProps {
  items: readonly BreadcrumbEntry[];
  className?: string;
}

/**
 * Header breadcrumbs. The last entry is the current page. On small screens only the parent and the
 * current page are shown, so the header never wraps.
 */
export function AdminBreadcrumbs({ items, className }: AdminBreadcrumbsProps) {
  const { link: Link, labels } = useShellContext();
  if (items.length === 0) return null;
  const last = items.length - 1;

  return (
    <Breadcrumb aria-label={labels.breadcrumb} className={cn('min-w-0', className)}>
      <BreadcrumbList className="flex-nowrap">
        {items.map((crumb, index) => {
          const isLast = index === last;
          // Hidden below `md`: everything except the parent of the current page and the page itself.
          const compact = index < last - 1 ? 'hidden md:inline-flex' : undefined;
          // A separator is shown on mobile only when the item before it is.
          const compactSeparator = index < last ? 'hidden md:inline-flex' : undefined;
          return (
            <Fragment key={crumb.href ?? `crumb-${index}`}>
              {index > 0 && <BreadcrumbSeparator className={compactSeparator} />}
              <BreadcrumbItem className={cn('min-w-0', compact)}>
                {isLast || !crumb.href ? (
                  <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink className="truncate" render={<Link href={crumb.href} />}>
                    {crumb.label}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
