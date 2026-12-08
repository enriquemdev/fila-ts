'use client';

import { type Ability, isTrashedRecord } from '@fila-ts/core';
import { type BaseRecord, useOne } from '@refinedev/core';
import { cn } from 'cn';
import type { ReactNode } from 'react';
import { RecordPageActions } from '../actions/action-buttons.tsx';
import { type FilaHttpError, isFilaHttpError } from '../data/errors.ts';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { PageHeader } from '../layout/page-header.tsx';
import { ErrorState, LoadingState } from '../layout/states.tsx';
import { recordTitleOf } from '../panel/breadcrumbs.ts';
import { useFilaUrls } from '../panel/context.ts';
import { useFilaPageHeader } from '../panel/page-header.ts';
import { FilaPageHeaderActions } from '../panel/page-header-actions.tsx';
import { PanelLink } from '../panel/panel-link.tsx';
import type { FilaRecordViewProps } from '../panel/views.ts';
import { ResourceRelationManagers } from '../relation-managers/relation-managers.tsx';
import { DEFAULT_TABLE_LOCALE } from '../table/format.ts';
import { buttonVariants } from '../ui/button-variants.ts';
import { Card, CardContent } from '../ui/card.tsx';
import { ResourceInfolist } from './resource-infolist.tsx';

export interface ResourceViewProps extends FilaRecordViewProps {
  /** Locale for numbers, money and dates (`Intl`). Default `'en-US'`. */
  readonly locale?: string;
  /** Ability checker passed into infolist closures (`visible`, `formatState`). */
  readonly can?: (ability: Ability) => boolean;
  /** Replace the default `<PageHeader>` (`null` for none). */
  readonly header?: ReactNode;
  /**
   * Replace the default page-header actions: `resolveActions(resource, 'view')` filtered by the
   * record's `$abilities` (Edit, Delete and custom row actions with `placement.page`, WP2.2).
   */
  readonly headerActions?: ReactNode;
  /** Optional top-bar actions portaled into `<FilaPageHeaderActions>`. */
  readonly topBarActions?: ReactNode;
  /** Optional icon registry override for section/tab icons. */
  readonly icons?: FilaIconRegistry;
  /** Mount the resource's relation managers configured for `'view'`. Default `true`. */
  readonly relationManagers?: boolean;
  /** Extra content below the infolist and relation managers. */
  readonly children?: ReactNode;
  readonly className?: string;
}

/**
 * Default `show` view of `FilaPanel`: fetches the record with `useOne`, publishes `recordTitle` to
 * shell breadcrumbs, renders `resource.infolist` via `ResourceInfolist`, and handles loading,
 * error and 404 not-found states.
 */
export function ResourceView({
  resource,
  id,
  locale = DEFAULT_TABLE_LOCALE,
  can,
  header,
  headerActions,
  topBarActions,
  icons,
  relationManagers = true,
  children,
  className,
}: ResourceViewProps) {
  const urls = useFilaUrls();
  const { result, query } = useOne<BaseRecord, FilaHttpError>({
    resource: resource.name,
    id,
    errorNotification: false,
  });

  const recordTitle = recordTitleOf(resource, result);
  useFilaPageHeader({ recordTitle });

  const heading = recordTitle ?? `${resource.label} ${String(id)}`;
  const listHref = urls.list(resource);

  // Each button only when the record's `$abilities` allow it (unknown → shown; WP2.3 review I1).
  const defaultActions =
    result && !query.isError ? (
      <RecordPageActions
        resource={resource}
        id={id}
        record={result as Record<string, unknown>}
        place="view"
      />
    ) : null;

  if (query.isError) {
    const error = query.error;
    const isNotFound = isFilaHttpError(error) && error.statusCode === 404;
    // The policy denies `view` (§12.5: rows of a list may say `$abilities.view: false`): "Not
    // allowed", like the other pages the user may not open (WP2.1 review N5).
    const isForbidden = isFilaHttpError(error) && error.statusCode === 403;
    return (
      <div className={cn('mx-auto flex w-full max-w-4xl flex-col gap-4', className)}>
        {header === undefined ? <PageHeader title={heading} /> : header}
        <ErrorState
          title={
            isNotFound
              ? `${resource.label} not found`
              : isForbidden
                ? 'Not allowed'
                : `Could not load ${resource.label.toLowerCase()}`
          }
          description={
            isForbidden
              ? `You do not have permission to view this ${resource.label.toLowerCase()}.`
              : isFilaHttpError(error)
                ? error.message
                : 'Unexpected error'
          }
          onRetry={isNotFound || isForbidden ? undefined : () => void query.refetch()}
          action={
            <PanelLink href={listHref} className={buttonVariants({ variant: 'outline' })}>
              Back to {resource.pluralLabel.toLowerCase()}
            </PanelLink>
          }
        />
      </div>
    );
  }

  const isLoading = query.isLoading || !result;

  return (
    <div className={cn('mx-auto flex w-full max-w-4xl flex-col gap-4', className)}>
      {topBarActions && <FilaPageHeaderActions>{topBarActions}</FilaPageHeaderActions>}
      {header === undefined ? (
        <PageHeader
          title={heading}
          actions={headerActions !== undefined ? headerActions : defaultActions}
        />
      ) : (
        header
      )}
      {isLoading ? (
        <Card>
          <CardContent>
            <LoadingState
              variant="skeleton"
              rows={Math.max(3, resource.infolist.entries.length)}
              label={`Loading ${resource.label.toLowerCase()}…`}
            />
          </CardContent>
        </Card>
      ) : (
        <ResourceInfolist
          resource={resource}
          record={result}
          locale={locale}
          can={can}
          icons={icons}
        />
      )}
      {!isLoading && relationManagers && (
        <ResourceRelationManagers
          resource={resource}
          id={id}
          page="view"
          // Nothing can be written under a parent in the trash (§18.5).
          readOnly={isTrashedRecord(resource, result)}
          locale={locale}
        />
      )}
      {children}
      <div>
        <PanelLink
          href={listHref}
          className="font-medium text-fila-primary text-sm underline-offset-4 hover:underline"
        >
          Back to {resource.pluralLabel.toLowerCase()}
        </PanelLink>
      </div>
    </div>
  );
}
