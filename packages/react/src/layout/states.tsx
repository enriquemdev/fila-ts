import { cn } from 'cn';
import { CircleAlertIcon, InboxIcon, RotateCcwIcon } from 'lucide-react';
import type * as React from 'react';
import { Button } from '../ui/button.tsx';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../ui/empty.tsx';
import { Skeleton } from '../ui/skeleton.tsx';
import { Spinner } from '../ui/spinner.tsx';

export interface EmptyStateProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Defaults to an inbox icon; `null` hides it. */
  icon?: React.ReactNode;
  /** Call to action (e.g. a "New customer" button). */
  action?: React.ReactNode;
  className?: string;
}

/** "Nothing here yet" placeholder (empty table, no results…). */
export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <Empty className={cn('border', className)}>
      <EmptyHeader>
        {icon !== null && (
          <EmptyMedia variant="icon">{icon ?? <InboxIcon aria-hidden />}</EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

export interface ErrorStateProps {
  title?: React.ReactNode;
  /** What went wrong. Pass a safe, user-facing message (never a raw server error). */
  description?: React.ReactNode;
  /** Shows a retry button when set. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Extra actions next to the retry button. */
  action?: React.ReactNode;
  className?: string;
}

/** Failed-to-load state (`role="alert"`), distinct from "no results". */
export function ErrorState({
  title = 'Something went wrong',
  description,
  onRetry,
  retryLabel = 'Try again',
  action,
  className,
}: ErrorStateProps) {
  return (
    <Empty role="alert" className={cn('border border-fila-destructive/30', className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-fila-destructive/10 text-fila-destructive">
          <CircleAlertIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {(onRetry || action) && (
        <EmptyContent className="flex-row justify-center">
          {onRetry && (
            <Button variant="outline" onClick={onRetry}>
              <RotateCcwIcon data-icon="inline-start" />
              {retryLabel}
            </Button>
          )}
          {action}
        </EmptyContent>
      )}
    </Empty>
  );
}

export interface LoadingStateProps {
  /** Accessible (and, for `spinner`, visible) text. */
  label?: string;
  /** `spinner` (default) or `skeleton` rows (tables, lists). */
  variant?: 'spinner' | 'skeleton';
  /** Skeleton rows. Default 5. */
  rows?: number;
  className?: string;
}

/** Loading placeholder announced to assistive tech (`role="status"`). */
export function LoadingState({
  label = 'Loading…',
  variant = 'spinner',
  rows = 5,
  className,
}: LoadingStateProps) {
  if (variant === 'skeleton') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className={cn('flex flex-col gap-2', className)}
      >
        <span className="sr-only">{label}</span>
        {Array.from({ length: rows }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows.
          <Skeleton key={index} className="h-9 w-full" />
        ))}
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn(
        'flex flex-1 items-center justify-center gap-2 p-6 text-fila-muted-foreground text-sm',
        className,
      )}
    >
      <Spinner aria-hidden />
      <span>{label}</span>
    </div>
  );
}
