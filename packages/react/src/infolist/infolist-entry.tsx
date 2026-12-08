'use client';

import type {
  AnyResource,
  AnyValues,
  Column,
  InfolistContext,
  InfolistEntry,
  RecordId,
} from '@fila-ts/core';
import { cn } from 'cn';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { FilaPanelContext, type FilaPanelContextValue } from '../panel/context.ts';
import { PanelLink } from '../panel/panel-link.tsx';
import { evaluateVisible } from '../schema/form-state.ts';
import { ColumnCell } from '../table/column-cell.tsx';
import {
  badgeLabel,
  columnLabel,
  formatDateValue,
  formatMoneyValue,
  formatNumberValue,
  formatTextValue,
  isBlank,
  readPath,
} from '../table/format.ts';
import { Button } from '../ui/button.tsx';

export interface InfolistEntryViewProps {
  readonly resource: AnyResource;
  readonly entry: InfolistEntry;
  readonly record: AnyValues;
  readonly context: InfolistContext<AnyValues>;
  readonly locale: string;
}

/** Plain-text string copied by a `copyable` entry (always untruncated for text entries). */
export function copyableTextOf(
  entry: InfolistEntry,
  rawValue: unknown,
  locale: string,
  formattedOverride: string | undefined,
): string | undefined {
  if (formattedOverride !== undefined) {
    return isBlank(formattedOverride) ? undefined : formattedOverride;
  }
  if (isBlank(rawValue)) return undefined;
  switch (entry.type) {
    case 'text':
      return formatTextValue(rawValue);
    case 'badge':
      return badgeLabel(entry as Column & { type: 'badge' }, rawValue);
    case 'boolean':
      return typeof rawValue === 'boolean' ? (rawValue ? 'Yes' : 'No') : undefined;
    case 'date':
    case 'datetime':
      return formatDateValue(rawValue, entry.type, locale) ?? formatTextValue(rawValue);
    case 'number':
      return formatNumberValue(rawValue, locale, entry.decimals) ?? formatTextValue(rawValue);
    case 'money':
      return formatMoneyValue(rawValue, entry.currency, locale) ?? formatTextValue(rawValue);
  }
}

function resolveRelationLinkHref(
  resource: AnyResource,
  entry: InfolistEntry,
  record: AnyValues,
  panel: FilaPanelContextValue | null,
): string | undefined {
  if (!entry.link || !panel) return undefined;
  const dot = entry.field.indexOf('.');
  if (dot <= 0) return undefined;
  const relationName = entry.field.slice(0, dot);
  const relation = Object.hasOwn(resource.relations, relationName)
    ? resource.relations[relationName]
    : undefined;
  if (!relation) return undefined;
  const target = relation.resource();
  if (!panel.resourcesByName.has(target.name)) return undefined;

  let relatedId: unknown;
  const embedded = Object.hasOwn(record, relationName) ? record[relationName] : undefined;
  if (typeof embedded === 'object' && embedded !== null && Object.hasOwn(embedded, 'id')) {
    relatedId = (embedded as Record<string, unknown>).id;
  }
  if (
    (relatedId === undefined || relatedId === null) &&
    Object.hasOwn(record, relation.foreignKey)
  ) {
    relatedId = record[relation.foreignKey];
  }
  if (typeof relatedId !== 'string' && typeof relatedId !== 'number') return undefined;
  return panel.urls.show(target, relatedId as RecordId);
}

/**
 * Renders one `@fila-ts/core` `InfolistEntry`, reusing table `ColumnCell` renderers plus
 * `formatState`, `hiddenLabel`, `helperText`, `copyable` and relation `link`.
 */
export function InfolistEntryView({
  resource,
  entry,
  record,
  context,
  locale,
}: InfolistEntryViewProps) {
  const panel = useContext(FilaPanelContext);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const label = columnLabel(entry);
  const rawValue = readPath(record, entry.field);

  let hasFormattedOverride = false;
  let formattedOverride: string | undefined;
  if (entry.formatState) {
    hasFormattedOverride = true;
    try {
      const result = entry.formatState({ ...context, state: rawValue });
      formattedOverride = typeof result === 'string' ? result : undefined;
    } catch {
      formattedOverride = undefined;
    }
  }

  const copyText = entry.copyable
    ? copyableTextOf(entry, rawValue, locale, hasFormattedOverride ? formattedOverride : undefined)
    : undefined;

  const handleCopy = useCallback(async () => {
    if (!copyText) return;
    try {
      await navigator.clipboard?.writeText(copyText);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard API unavailable or denied: fail silently without crashing the view.
    }
  }, [copyText]);

  if (!evaluateVisible(entry.visible, context)) return null;

  const placeholder = (
    <span className="text-fila-muted-foreground">{entry.placeholder ?? '—'}</span>
  );

  let valueNode: ReactNode;
  if (hasFormattedOverride) {
    valueNode = isBlank(formattedOverride) ? placeholder : <span>{formattedOverride}</span>;
  } else {
    valueNode = <ColumnCell column={entry as Column} record={record} locale={locale} />;
  }

  const linkHref =
    !isBlank(rawValue) || (hasFormattedOverride && !isBlank(formattedOverride))
      ? resolveRelationLinkHref(resource, entry, record, panel)
      : undefined;

  if (linkHref) {
    valueNode = (
      <PanelLink
        href={linkHref}
        className="font-medium text-fila-primary underline-offset-4 hover:underline"
      >
        {valueNode}
      </PanelLink>
    );
  }

  return (
    <div data-slot="infolist-entry" className="min-w-0">
      <dl className="flex flex-col gap-1">
        <dt
          className={cn(
            'font-medium text-fila-muted-foreground text-xs',
            entry.hiddenLabel && 'sr-only',
          )}
        >
          {label}
        </dt>
        <dd className="flex min-w-0 items-center gap-1.5 break-words text-fila-foreground text-sm">
          <span className="min-w-0">{valueNode}</span>
          {copyText !== undefined && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-slot="infolist-copy"
              data-copied={copied || undefined}
              aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
              title={copied ? 'Copied' : 'Copy'}
              onClick={() => void handleCopy()}
              className="shrink-0 text-fila-muted-foreground hover:text-fila-foreground"
            >
              {copied ? (
                <CheckIcon
                  aria-hidden
                  className="size-3.5 text-emerald-600 dark:text-emerald-400"
                />
              ) : (
                <CopyIcon aria-hidden className="size-3.5" />
              )}
            </Button>
          )}
          {copied && (
            <span role="status" className="sr-only">
              Copied
            </span>
          )}
        </dd>
      </dl>
      {entry.helperText && (
        <p className="mt-1 text-fila-muted-foreground text-xs">{entry.helperText}</p>
      )}
    </div>
  );
}
