import type { AnyResource } from '@fila-ts/core';
import type { ResourceProps } from '@refinedev/core';
import { normalizeBasePath } from '../routing/routes.ts';

/** Navigation data `FilaPanel` puts in each Refine resource's `meta.fila` (for layouts). */
export interface FilaResourceMeta {
  readonly group?: string;
  readonly sort?: number;
  readonly icon?: string;
}

/**
 * fila-ts resources → Refine resources with full paths under `basePath` (spike S3 §1), so Refine's
 * navigation helpers (`useNavigation`, `useLink`, breadcrumbs, redirects after save) produce panel
 * URLs. `meta.label` is the plural label; hidden resources keep their routes but `meta.hide`.
 */
export function toRefineResources(
  basePath: string,
  resources: readonly AnyResource[],
): ResourceProps[] {
  const base = normalizeBasePath(basePath);
  return resources.map((resource) => {
    const root = `${base}/${resource.name}`;
    const { group, sort, icon, hidden } = resource.navigation;
    const fila: FilaResourceMeta = {
      ...(group === undefined ? {} : { group }),
      ...(sort === undefined ? {} : { sort }),
      ...(icon === undefined ? {} : { icon }),
    };
    return {
      name: resource.name,
      list: root,
      create: `${root}/create`,
      show: `${root}/:id`,
      edit: `${root}/:id/edit`,
      meta: { label: resource.pluralLabel, canDelete: true, hide: hidden === true, fila },
    };
  });
}
