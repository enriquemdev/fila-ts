'use client';

import { ResourceCreateView, ResourceEditView } from '../form/resource-form.tsx';
import {
  DefaultNotFound,
  PlaceholderHome,
  PlaceholderList,
  PlaceholderShow,
} from './placeholder-views.tsx';
import type { ResolvedFilaViews } from './views.ts';

/**
 * Views used when neither `resourceViews` nor `views` of `FilaPanel` set one. WP1.5 replaces `list`
 * with `ResourceTable` and WP1.6 `create`/`edit` with `ResourceForm`.
 */
export const defaultViews: ResolvedFilaViews = {
  home: PlaceholderHome,
  list: PlaceholderList,
  create: ResourceCreateView,
  show: PlaceholderShow,
  edit: ResourceEditView,
  notFound: DefaultNotFound,
};
