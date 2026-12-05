import type { BreadcrumbEntry } from '../layout/types.ts';
import type { FilaRoute, FilaUrls } from '../routing/routes.ts';

/** Words of the default breadcrumbs (i18n). */
export interface FilaBreadcrumbLabels {
  create: string;
  edit: string;
  notFound: string;
}

export const defaultBreadcrumbLabels: FilaBreadcrumbLabels = {
  create: 'Create',
  edit: 'Edit',
  notFound: 'Not found',
};

/**
 * Breadcrumbs of a panel route, Filament style (the last entry is the current page; the home has
 * none, its title says it all):
 *
 *   list    Customers
 *   create  Customers / Create
 *   show    Customers / Ada Lovelace
 *   edit    Customers / Ada Lovelace / Edit
 *
 * `recordTitle` names the record; until it is known (the record is loading) the id stands in.
 */
export function defaultBreadcrumbs(
  route: FilaRoute,
  urls: FilaUrls,
  recordTitle?: string,
  labels: FilaBreadcrumbLabels = defaultBreadcrumbLabels,
): BreadcrumbEntry[] {
  switch (route.page) {
    case 'home':
      return [];
    case 'list':
      return [{ label: route.resource.pluralLabel }];
    case 'create':
      return [
        { label: route.resource.pluralLabel, href: urls.list(route.resource) },
        { label: labels.create },
      ];
    case 'show':
    case 'edit': {
      const { resource, id } = route;
      const title = recordTitle || resource.id.format(id);
      const parent = { label: resource.pluralLabel, href: urls.list(resource) };
      return route.page === 'show'
        ? [parent, { label: title }]
        : [parent, { label: title, href: urls.show(resource, id) }, { label: labels.edit }];
    }
    case 'not-found':
      return route.resource
        ? [
            { label: route.resource.pluralLabel, href: urls.list(route.resource) },
            { label: labels.notFound },
          ]
        : [{ label: labels.notFound }];
  }
}

/**
 * The display title of a record: `record[resource.recordTitle]` when it is a non-blank string or a
 * finite number, else `undefined` (callers fall back to the id).
 */
export function recordTitleOf(
  resource: { readonly recordTitle?: string | undefined },
  record: unknown,
): string | undefined {
  const key = resource.recordTitle;
  if (key === undefined || typeof record !== 'object' || record === null) return undefined;
  if (!Object.hasOwn(record, key)) return undefined;
  const value = (record as Record<string, unknown>)[key];
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed !== '' ? trimmed : undefined;
  }
  return undefined;
}
