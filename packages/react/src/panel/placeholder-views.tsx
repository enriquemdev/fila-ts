'use client';

/**
 * Default views until `ResourceTable` (WP1.5) and `ResourceForm` (WP1.6) are registered. They read
 * real data through Refine (so the data provider and routing can be checked end to end) and show
 * loading, error and not-found states, but no filters, forms or actions.
 */
import { type BaseRecord, type HttpError, useList, useOne } from '@refinedev/core';
import { type ReactNode, useId, useState } from 'react';
import { PageHeader } from '../layout/page-header.tsx';
import { recordTitleOf } from './breadcrumbs.ts';
import { useFilaUrls } from './context.ts';
import { useFilaPageHeader } from './page-header.ts';
import { PanelLink } from './panel-link.tsx';
import { columnLabel, describeError, displayValue, readPath } from './placeholder-utils.ts';
import type {
  FilaHomeViewProps,
  FilaNotFoundViewProps,
  FilaRecordViewProps,
  FilaResourceViewProps,
} from './views.ts';

const linkClass = 'font-medium text-fila-primary underline-offset-4 hover:underline';
const buttonClass =
  'inline-flex h-8 items-center justify-center rounded-fila-md border border-fila-border bg-fila-background px-3 text-sm font-medium shadow-xs hover:bg-fila-muted disabled:pointer-events-none disabled:opacity-50';

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-fila-md border border-fila-border border-dashed p-3 text-fila-muted-foreground text-sm">
      {children}
    </p>
  );
}

function Loading() {
  return (
    <p role="status" className="text-fila-muted-foreground text-sm">
      Loading…
    </p>
  );
}

function ErrorState({ error, recordLabel }: { error: unknown; recordLabel?: string }) {
  const { title, message } = describeError(error, recordLabel);
  return (
    <div
      role="alert"
      className="rounded-fila-md border border-fila-destructive/40 bg-fila-destructive/5 p-4"
    >
      <p className="font-medium text-fila-destructive">{title}</p>
      <p className="text-fila-muted-foreground text-sm">{message}</p>
    </div>
  );
}

export function PlaceholderHome({ resources }: FilaHomeViewProps) {
  const urls = useFilaUrls();
  const visible = resources.filter((resource) => !resource.navigation.hidden);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Dashboard" />
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((resource) => (
          <li key={resource.name}>
            <PanelLink
              href={urls.list(resource)}
              className="block rounded-fila-lg border border-fila-border p-4 hover:bg-fila-muted"
            >
              <span className="font-medium">{resource.pluralLabel}</span>
            </PanelLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PlaceholderList({ resource }: FilaResourceViewProps) {
  const urls = useFilaUrls();
  const [page, setPage] = useState(1);
  const pageSize = resource.table.defaultPerPage;
  const { result, query } = useList<BaseRecord, HttpError>({
    resource: resource.name,
    pagination: { currentPage: page, pageSize, mode: 'server' },
    sorters: resource.table.defaultSort.map(({ field, order }) => ({ field, order })),
    errorNotification: false,
  });
  const total = result.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const columns = resource.table.columns;
  const titleField = resource.recordTitle;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={resource.pluralLabel}
        actions={
          <PanelLink href={urls.create(resource)} className={buttonClass}>
            New {resource.label.toLowerCase()}
          </PanelLink>
        }
      />
      <Notice>
        Placeholder list: register a list view (ResourceTable, WP1.5) for the full table.
      </Notice>
      {query.isError ? (
        <ErrorState error={query.error} />
      ) : query.isLoading ? (
        <Loading />
      ) : (
        <>
          <div className="overflow-x-auto rounded-fila-md border border-fila-border">
            <table
              data-slot="placeholder-table"
              aria-label={resource.pluralLabel}
              className="w-full text-sm"
            >
              <thead className="bg-fila-muted/50 text-left">
                <tr>
                  {columns.map((column) => (
                    <th key={column.field} scope="col" className="px-3 py-2 font-medium">
                      {columnLabel(column)}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.data.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columns.length + 1}
                      className="px-3 py-6 text-center text-fila-muted-foreground"
                    >
                      No {resource.pluralLabel.toLowerCase()} found
                    </td>
                  </tr>
                ) : (
                  result.data.map((record) => {
                    const id = record.id;
                    return (
                      <tr key={String(id)} className="border-fila-border border-t">
                        {columns.map((column, index) => {
                          const text = displayValue(
                            readPath(record, column.field),
                            column.placeholder,
                          );
                          return (
                            <td key={column.field} className="px-3 py-2">
                              {index === 0 && id !== undefined ? (
                                <PanelLink href={urls.show(resource, id)} className={linkClass}>
                                  {text}
                                </PanelLink>
                              ) : (
                                text
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-right">
                          {id !== undefined ? (
                            <PanelLink
                              href={urls.edit(resource, id)}
                              className={linkClass}
                              aria-label={`Edit ${displayValue(titleField ? record[titleField] : id)}`}
                            >
                              Edit
                            </PanelLink>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <nav aria-label="Pagination" className="flex items-center justify-between gap-3 text-sm">
            <span className="text-fila-muted-foreground">
              Page {page} of {pages} · {total} records
            </span>
            <span className="flex gap-2">
              <button
                data-slot="placeholder-page-button"
                type="button"
                className={buttonClass}
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous
              </button>
              <button
                data-slot="placeholder-page-button"
                type="button"
                className={buttonClass}
                disabled={page >= pages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </span>
          </nav>
        </>
      )}
    </div>
  );
}

export function PlaceholderCreate({ resource }: FilaResourceViewProps) {
  const urls = useFilaUrls();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={`Create ${resource.label.toLowerCase()}`} />
      <Notice>Placeholder: register a create view (ResourceForm, WP1.6) to render the form.</Notice>
      <FieldList resource={resource} />
      <PanelLink href={urls.list(resource)} className={linkClass}>
        Back to {resource.pluralLabel.toLowerCase()}
      </PanelLink>
    </div>
  );
}

function FieldList({ resource }: FilaResourceViewProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 data-slot="placeholder-heading" id={headingId} className="font-medium text-sm">
        Form fields
      </h2>
      <ul className="list-inside list-disc text-fila-muted-foreground text-sm">
        {resource.form.fields.map((field) => (
          <li key={field.name}>
            {field.label ?? field.name} <span className="font-mono">({field.type})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Loads the record and names it in the shell breadcrumbs ("Customers / Ada Lovelace / Edit"). */
function useRecord({ resource, id }: FilaRecordViewProps) {
  const one = useOne<BaseRecord, HttpError>({
    resource: resource.name,
    id,
    errorNotification: false,
  });
  const title = recordTitleOf(resource, one.result);
  useFilaPageHeader({ recordTitle: title });
  return { ...one, title };
}

export function PlaceholderShow(props: FilaRecordViewProps) {
  const { resource, id } = props;
  const urls = useFilaUrls();
  const { result, query, title } = useRecord(props);
  const keys = Object.keys(resource.schema.shape);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={title ?? `${resource.label} ${String(id)}`}
        actions={
          // Nothing to edit while loading or when the record is missing (404).
          result && !query.isError ? (
            <PanelLink href={urls.edit(resource, id)} className={buttonClass}>
              Edit
            </PanelLink>
          ) : null
        }
      />
      {query.isError ? (
        <ErrorState error={query.error} recordLabel={resource.label} />
      ) : query.isLoading || !result ? (
        <Loading />
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          {keys.map((key) => (
            <div key={key} className="contents">
              <dt className="font-medium">{columnLabel({ field: key })}</dt>
              <dd className="text-fila-muted-foreground">{displayValue(result[key])}</dd>
            </div>
          ))}
        </dl>
      )}
      <PanelLink href={urls.list(resource)} className={linkClass}>
        Back to {resource.pluralLabel.toLowerCase()}
      </PanelLink>
    </div>
  );
}

export function PlaceholderEdit(props: FilaRecordViewProps) {
  const { resource, id } = props;
  const urls = useFilaUrls();
  const { result, query, title } = useRecord(props);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={`Edit ${title ?? `${resource.label.toLowerCase()} ${String(id)}`}`} />
      <Notice>Placeholder: register an edit view (ResourceForm, WP1.6) to render the form.</Notice>
      {query.isError ? (
        <ErrorState error={query.error} recordLabel={resource.label} />
      ) : query.isLoading || !result ? (
        <Loading />
      ) : (
        <pre className="overflow-x-auto rounded-fila-md bg-fila-muted p-3 text-xs">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
      <FieldList resource={resource} />
      <PanelLink href={urls.show(resource, id)} className={linkClass}>
        Back to the record
      </PanelLink>
    </div>
  );
}

export function DefaultNotFound({ resource }: FilaNotFoundViewProps) {
  const urls = useFilaUrls();
  return (
    <div className="flex flex-col items-start gap-3">
      <PageHeader
        title="Page not found"
        description="This address does not match any page of the panel."
      />
      <PanelLink href={resource ? urls.list(resource) : urls.home()} className={buttonClass}>
        {resource ? `Back to ${resource.pluralLabel.toLowerCase()}` : 'Back to the dashboard'}
      </PanelLink>
    </div>
  );
}
