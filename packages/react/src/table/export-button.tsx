'use client';

/**
 * "Export CSV" of a list page (WP2.10, docs/protocol.md §20.9): exports what the table shows
 * (sort, search, filters, query builder, `trashed`), every page of it. Only offered when `GET /_me`
 * says `export: true` for the resource (the server's opt-in plus `viewAny` and `policy.export`):
 * unlike other buttons it is not optimistic, since a resource without export would answer 404.
 */
import type { AnyResource } from '@fila-ts/core';
import { type CrudFilter, type CrudSort, useDataProvider } from '@refinedev/core';
import { DownloadIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { canExportCsv } from '../data/data-provider.ts';
import { type FilaHttpError, isFilaHttpError } from '../data/errors.ts';
import { useAbilities } from '../panel/abilities.tsx';
import { Button } from '../ui/button.tsx';
import { Spinner } from '../ui/spinner.tsx';

export interface ExportCsvButtonProps {
  readonly resource: AnyResource;
  /** The table's current Refine sorters (`useResourceTable().table.sorters`). */
  readonly sorters: readonly CrudSort[];
  /** The table's current Refine filters, `$search` and `$trashed` included. */
  readonly filters: readonly CrudFilter[];
  readonly size?: 'sm' | 'default';
}

/** Whether the list of `resource` offers the CSV export (`_me` says so and the provider can). */
export function useCanExportCsv(resource: AnyResource): boolean {
  const abilities = useAbilities().forResource(resource.name);
  const provider = useDataProvider()();
  return abilities?.export === true && canExportCsv(provider);
}

/** Message of a failed export for a toast. */
export function exportErrorMessage(resource: AnyResource, error: unknown): string {
  if (!isFilaHttpError(error)) return 'Unexpected error';
  const failure = error as FilaHttpError;
  if (failure.statusCode === 403) {
    return `You are not allowed to export ${resource.pluralLabel.toLowerCase()}.`;
  }
  if (failure.code === 'network') return 'The API could not be reached. Try again.';
  return failure.message;
}

export function ExportCsvButton({
  resource,
  sorters,
  filters,
  size = 'default',
}: ExportCsvButtonProps) {
  const provider = useDataProvider()();
  const canExport = useCanExportCsv(resource);
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  if (!canExport || !canExportCsv(provider)) return null;

  const run = async () => {
    if (pending) return;
    setPending(true);
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    try {
      const result = await provider.exportCsv({
        resource: resource.name,
        sorters,
        filters,
        signal: abort.signal,
      });
      toast.success('Export started', {
        id: `fila-export-${resource.name}`,
        description:
          result.rows !== undefined
            ? `${result.rows} ${result.rows === 1 ? 'row' : 'rows'} · ${result.filename ?? 'CSV file'}`
            : result.filename,
      });
    } catch (error) {
      if (abort.signal.aborted) return;
      toast.error('Export failed', {
        id: `fila-export-${resource.name}`,
        description: exportErrorMessage(resource, error),
      });
    } finally {
      if (controller.current === abort) controller.current = null;
      setPending(false);
    }
  };

  return (
    <Button
      variant="outline"
      size={size}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() => void run()}
      data-testid="fila-export-csv"
    >
      {pending ? (
        <Spinner data-icon="inline-start" aria-hidden />
      ) : (
        <DownloadIcon data-icon="inline-start" aria-hidden />
      )}
      {pending ? 'Exporting…' : 'Export CSV'}
    </Button>
  );
}
