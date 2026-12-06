'use client';

import { ResourceCreateView, ResourceEditView } from '../form/resource-form.tsx';
import { ResourceTable } from '../table/resource-table.tsx';
import { DefaultNotFound, PlaceholderHome, PlaceholderShow } from './placeholder-views.tsx';
import type { ResolvedFilaViews } from './views.ts';

/**
 * Views used when neither `resourceViews` nor `views` of `FilaPanel` set one: `ResourceTable` (list)
 * and `ResourceForm` (create/edit). Only `home` and `show` are placeholders (infolists, Fase 2).
 */
export const defaultViews: ResolvedFilaViews = {
  home: PlaceholderHome,
  list: ResourceTable,
  create: ResourceCreateView,
  show: PlaceholderShow,
  edit: ResourceEditView,
  notFound: DefaultNotFound,
};
