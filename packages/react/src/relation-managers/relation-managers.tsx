'use client';

/**
 * Relation managers UI (WP2.5, docs/protocol.md §16): mounts a `ResourceTable` for each `hasMany`
 * relation manager declared on a parent resource, backed by `GET /:resource/:id/relations/:relation`.
 *
 * - Reuses the target resource's full table (columns, filters, search, sort, pagination, actions).
 * - Read-only on View when `readOnlyOnView` is `true` (the default): hides create, header, edit,
 *   delete, custom and bulk actions while keeping record view links.
 * - Read-only on every page (View and Edit, with no record links at all) when the target has
 *   `controller: false` (absent from `FilaPanel.resources` or omitted by a loaded `GET /_me`).
 * - Read-only on every page when the parent is in the trash (`readOnly`: nothing can be written
 *   under it, docs/protocol.md §18.5).
 * - Hidden when a loaded `GET /_me` denies `viewAny` on the target resource.
 * - "Create" opens the target's create page with `?<foreignKey>=<id>` prefilled and
 *   `&returnTo=<parent page>`, so saving (or cancelling) comes back to the parent.
 */
import {
  type AnyResource,
  type HasManyRelation,
  RELATION_MANAGER_PAGES,
  type RecordId,
  type RelationManagerPage,
  relationManagerPath,
} from '@fila-ts/core';
import { cn } from 'cn';
import { useId } from 'react';
import { ResourceListActions } from '../actions/action-buttons.tsx';
import { useAbilities } from '../panel/abilities.tsx';
import { useFilaPanel } from '../panel/context.ts';
import { type FilaUrls, RETURN_TO_PARAM } from '../routing/routes.ts';
import { DEFAULT_TABLE_LOCALE } from '../table/format.ts';
import { ResourceTable } from '../table/resource-table.tsx';

export interface ResolvedRelationManager {
  readonly name: string;
  readonly manager: HasManyRelation;
  readonly target: AnyResource;
  readonly foreignKey: string;
  readonly label: string;
  readonly readOnlyOnView: boolean;
}

/**
 * Builds the target's create URL with the parent's foreign key prefilled (`?<fk>=<id>`, §16) and,
 * when given, the parent page to return to after saving (`&returnTo=<path>`, see
 * `resolveReturnPath`).
 */
export function relationCreateHref(
  urls: Pick<FilaUrls, 'create'>,
  parent: AnyResource,
  id: RecordId,
  target: AnyResource,
  foreignKey: string,
  returnTo?: string,
): string {
  const params = new URLSearchParams([[foreignKey, parent.id.format(id)]]);
  if (returnTo !== undefined) params.set(RETURN_TO_PARAM, returnTo);
  return `${urls.create(target)}?${params.toString()}`;
}

/** Resolves the relation managers of `resource` configured for `page` (`'view'` or `'edit'`). */
export function relationManagersForPage(
  resource: AnyResource,
  page: RelationManagerPage,
): ResolvedRelationManager[] {
  const resolved: ResolvedRelationManager[] = [];
  for (const [name, manager] of Object.entries(resource.relationManagers)) {
    const pages = manager.pages ?? RELATION_MANAGER_PAGES;
    if (!pages.includes(page)) continue;
    let target: AnyResource | undefined;
    try {
      target = manager.resource();
    } catch {
      continue;
    }
    if (!target || typeof target !== 'object') continue;
    const inverse = Object.hasOwn(target.relations, manager.inverse)
      ? target.relations[manager.inverse]
      : undefined;
    if (!inverse) continue;
    resolved.push({
      name,
      manager,
      target,
      foreignKey: inverse.foreignKey,
      label: manager.label ?? target.pluralLabel,
      readOnlyOnView: manager.readOnlyOnView ?? true,
    });
  }
  return resolved;
}

/** Whether `resource` declares at least one relation manager mounted on `page`. */
export function hasRelationManagersForPage(
  resource: AnyResource,
  page: RelationManagerPage,
): boolean {
  return relationManagersForPage(resource, page).length > 0;
}

export interface RelationManagerTableProps {
  /** Parent resource (e.g. `customers`). */
  readonly resource: AnyResource;
  /** Parent record id (parsed with the parent's codec). */
  readonly id: RecordId;
  /** Key in `resource.relationManagers` (e.g. `'orders'`). */
  readonly name: string;
  /** Relation manager definition. */
  readonly manager: HasManyRelation;
  /** Which parent page hosts this table (`'view'` or `'edit'`). */
  readonly page: RelationManagerPage;
  /**
   * Force read-only (no create, edit or actions; record view links kept), e.g. for a parent in the
   * trash. Default `false`.
   */
  readonly readOnly?: boolean;
  /** Locale for numbers, money and dates (`Intl`). Default `'en-US'`. */
  readonly locale?: string;
  readonly className?: string;
}

/** Renders one relation manager table backed by `GET /:resource/:id/relations/:relation`. */
export function RelationManagerTable({
  resource,
  id,
  name,
  manager,
  page,
  readOnly: forceReadOnly = false,
  locale = DEFAULT_TABLE_LOCALE,
  className,
}: RelationManagerTableProps) {
  const headingId = useId();
  const panel = useFilaPanel();
  const abilities = useAbilities();

  let target: AnyResource | undefined;
  try {
    target = manager.resource();
  } catch {
    return null;
  }
  if (!target || typeof target !== 'object') return null;
  const inverse = Object.hasOwn(target.relations, manager.inverse)
    ? target.relations[manager.inverse]
    : undefined;
  if (!inverse) return null;

  // Wait for `_me` on initial session load so denied targets never fire a 403 and `controller: false`
  // targets never flash links before `_me` reports them absent. (`abilities={false}` is `'unavailable'`).
  if (abilities.status === 'loading') return null;

  // When `_me` explicitly denies `viewAny` on the target, omit the manager instead of issuing a 403.
  if (abilities.status === 'ready' && abilities.forResource(target.name)?.viewAny === false) {
    return null;
  }

  // A target with `controller: false` is omitted from `_me` (or absent from `FilaPanel.resources`)
  // and exposes no routes of its own → strictly read-only with no record links on every page (§16).
  const targetInPanel = panel.resourcesByName.has(target.name);
  const targetHasController =
    targetInPanel &&
    !(abilities.status === 'ready' && abilities.forResource(target.name) === undefined);

  const readOnly =
    forceReadOnly || !targetHasController || (page === 'view' && (manager.readOnlyOnView ?? true));
  const disableRecordLinks = !targetHasController;
  const listPath = relationManagerPath(resource.name, resource.id.format(id), name);
  // After saving the new child, come back to this parent page (review WP2.5 M1).
  const createHref = readOnly
    ? undefined
    : relationCreateHref(
        panel.urls,
        resource,
        id,
        target,
        inverse.foreignKey,
        page === 'edit' ? panel.urls.edit(resource, id) : panel.urls.show(resource, id),
      );
  const heading = manager.label ?? target.pluralLabel;

  return (
    <section
      aria-labelledby={headingId}
      data-slot="relation-manager"
      data-relation={name}
      className={cn('flex flex-col gap-4', className)}
    >
      <ResourceTable
        key={listPath}
        resource={target}
        locale={locale}
        listPath={listPath}
        syncWithUrl={false}
        readOnly={readOnly}
        disableRecordLinks={disableRecordLinks}
        createHref={createHref}
        tableLabel={heading}
        header={
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2
              data-slot="relation-manager-title"
              id={headingId}
              className="truncate font-fila-heading font-semibold text-lg tracking-tight"
            >
              {heading}
            </h2>
            {!readOnly && <ResourceListActions resource={target} createHref={createHref} />}
          </div>
        }
      />
    </section>
  );
}

export interface ResourceRelationManagersProps {
  readonly resource: AnyResource;
  readonly id: RecordId;
  readonly page: RelationManagerPage;
  /** Every manager read-only (e.g. the parent is in the trash). Default `false`. */
  readonly readOnly?: boolean;
  readonly locale?: string;
  readonly className?: string;
}

/** Mounts every relation manager of `resource` configured for `page` (`view` or `edit`). */
export function ResourceRelationManagers({
  resource,
  id,
  page,
  readOnly = false,
  locale = DEFAULT_TABLE_LOCALE,
  className,
}: ResourceRelationManagersProps) {
  const managers = relationManagersForPage(resource, page);
  if (managers.length === 0) return null;
  return (
    <div data-slot="relation-managers" className={cn('flex flex-col gap-6 pt-2', className)}>
      {managers.map((entry) => (
        <RelationManagerTable
          key={entry.name}
          resource={resource}
          id={id}
          name={entry.name}
          manager={entry.manager}
          page={page}
          readOnly={readOnly}
          locale={locale}
        />
      ))}
    </div>
  );
}
