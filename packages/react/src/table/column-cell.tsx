'use client';

import type { BadgeColor, Column } from '@fila-ts/core';
import { CheckIcon, XIcon } from 'lucide-react';
import { Badge } from '../ui/badge.tsx';
import {
  badgeColor,
  badgeLabel,
  formatDateValue,
  formatMoneyValue,
  formatNumberValue,
  formatTextValue,
  isBlank,
  readPath,
} from './format.ts';

/**
 * Badge colors on the host's tokens where shadcn has one (gray, primary, danger); info, success and
 * warning have no shadcn token, so they use Tailwind's palette as tints (AA contrast in both themes).
 */
const BADGE_CLASSES: Record<
  BadgeColor,
  { variant: 'secondary' | 'default' | 'destructive' | 'outline'; className?: string }
> = {
  gray: { variant: 'secondary' },
  primary: { variant: 'default' },
  danger: { variant: 'destructive' },
  info: {
    variant: 'outline',
    className: 'border-transparent bg-sky-500/15 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200',
  },
  success: {
    variant: 'outline',
    className:
      'border-transparent bg-emerald-500/15 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200',
  },
  warning: {
    variant: 'outline',
    className:
      'border-transparent bg-amber-500/15 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  },
};

export interface ColumnCellProps {
  column: Column;
  record: unknown;
  locale: string;
}

/** Renders one cell from the column definition (`text`, `badge`, `boolean`, `date`, `number`, `money`). */
export function ColumnCell({ column, record, locale }: ColumnCellProps) {
  const value = readPath(record, column.field);
  const placeholder = (
    <span className="text-fila-muted-foreground">{column.placeholder ?? '—'}</span>
  );
  if (isBlank(value)) return placeholder;

  switch (column.type) {
    case 'badge': {
      const color = badgeColor(column, value);
      const { variant, className } = Object.hasOwn(BADGE_CLASSES, color)
        ? BADGE_CLASSES[color]
        : BADGE_CLASSES.gray;
      return (
        <Badge variant={variant} className={className}>
          {badgeLabel(column, value)}
        </Badge>
      );
    }
    case 'boolean': {
      if (typeof value !== 'boolean') return placeholder;
      return value ? (
        <span className="inline-flex items-center text-emerald-700 dark:text-emerald-400">
          <CheckIcon aria-hidden className="size-4" />
          <span className="sr-only">Yes</span>
        </span>
      ) : (
        <span className="inline-flex items-center text-fila-muted-foreground">
          <XIcon aria-hidden className="size-4" />
          <span className="sr-only">No</span>
        </span>
      );
    }
    case 'date':
    case 'datetime': {
      const text = formatDateValue(value, column.type, locale);
      if (text === undefined) return <>{formatTextValue(value)}</>;
      return (
        <time dateTime={String(value)} className="tabular-nums">
          {text}
        </time>
      );
    }
    case 'number': {
      const text = formatNumberValue(value, locale, column.decimals);
      return <span className="tabular-nums">{text ?? formatTextValue(value)}</span>;
    }
    case 'money': {
      const text = formatMoneyValue(value, column.currency, locale);
      return <span className="tabular-nums">{text ?? formatTextValue(value)}</span>;
    }
    case 'text': {
      const full = formatTextValue(value);
      const text = formatTextValue(value, column.limit);
      return text === full ? text : <span title={full}>{text}</span>;
    }
  }
}
