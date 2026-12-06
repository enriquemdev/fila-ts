'use client';

import { ResourceCreateView, ResourceEditView } from '../form/resource-form.tsx';
import { ResourceView } from '../infolist/resource-view.tsx';
import { ResourceTable } from '../table/resource-table.tsx';
import { DefaultNotFound, PlaceholderHome } from './placeholder-views.tsx';
import type { ResolvedFilaViews } from './views.ts';

/**
 * Views used when neither `resourceViews` nor `views` of `FilaPanel` set one: `ResourceTable`
 * (list), `ResourceForm` (create/edit) and `ResourceView` (show/infolist). Only `home` is a
 * placeholder.
 */
export const defaultViews: ResolvedFilaViews = {
  home: PlaceholderHome,
  list: ResourceTable,
  create: ResourceCreateView,
  show: ResourceView,
  edit: ResourceEditView,
  notFound: DefaultNotFound,
};
