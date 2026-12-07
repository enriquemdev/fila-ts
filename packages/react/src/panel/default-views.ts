'use client';

import { createElement } from 'react';
import { RecordPageActions } from '../actions/action-buttons.tsx';
import { useCachedRecord } from '../actions/use-cached-record.ts';
import { ResourceCreateView, ResourceForm } from '../form/resource-form.tsx';
import { ResourceView } from '../infolist/resource-view.tsx';
import { ResourceTable } from '../table/resource-table.tsx';
import { DefaultNotFound, PlaceholderHome } from './placeholder-views.tsx';
import type { FilaRecordViewProps, ResolvedFilaViews } from './views.ts';

/**
 * Default `edit` view: `ResourceForm` with the record header of WP2.2 in the top bar (View, Delete
 * and custom row actions with `placement.page`, filtered by the record's `$abilities`). The record
 * comes from the form's own query in Refine's cache (no second request); a row action invalidates
 * the resource, so the form reads it again (a dirty draft is kept and the form says the record
 * changed).
 */
export function ResourceEditPage({ resource, id }: FilaRecordViewProps) {
  const record = useCachedRecord(resource.name, id);
  return createElement(ResourceForm, {
    resource,
    action: 'edit',
    id,
    headerActions: record
      ? createElement(RecordPageActions, { resource, id, record, place: 'edit', size: 'sm' })
      : null,
  });
}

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
  edit: ResourceEditPage,
  notFound: DefaultNotFound,
};
