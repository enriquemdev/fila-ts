/**
 * The view registry: which component renders each panel page. `FilaPanel` resolves a page's view
 * as `resourceViews[resource][page] ?? views[page] ?? defaultViews[page]`.
 *
 * View components receive the resource and (for show/edit) the parsed id from the catch-all route,
 * never from Refine's `useResourceParams()`: Next keeps visited pages mounted but hidden
 * (`cacheComponents`), and those hooks read the *current* URL.
 */
import type { AnyResource, RecordId } from '@fila-ts/core';
import type { ComponentType } from 'react';
import type { FilaNotFoundReason } from '../routing/routes.ts';

/** Props of the list and create views. */
export interface FilaResourceViewProps {
  readonly resource: AnyResource;
}

/** Props of the show and edit views. */
export interface FilaRecordViewProps extends FilaResourceViewProps {
  /** Parsed with the resource's id codec; pass it to Refine hooks as `id`. */
  readonly id: RecordId;
}

export interface FilaHomeViewProps {
  readonly resources: readonly AnyResource[];
}

export interface FilaNotFoundViewProps {
  readonly reason: FilaNotFoundReason;
  /** The resource the URL named, if any. */
  readonly resource?: AnyResource;
}

/** Views of one resource's pages. */
export interface FilaResourceViews {
  readonly list?: ComponentType<FilaResourceViewProps>;
  readonly create?: ComponentType<FilaResourceViewProps>;
  readonly show?: ComponentType<FilaRecordViewProps>;
  readonly edit?: ComponentType<FilaRecordViewProps>;
}

/** Views of the whole panel: resource pages plus the home and not-found pages. */
export interface FilaViews extends FilaResourceViews {
  readonly home?: ComponentType<FilaHomeViewProps>;
  readonly notFound?: ComponentType<FilaNotFoundViewProps>;
}

/** Every view resolved (what `FilaPanel` keeps in its context). */
export type ResolvedFilaViews = Required<FilaViews>;

/** Per-resource overrides, by resource name. */
export type FilaResourceViewMap = Readonly<Partial<Record<string, FilaResourceViews>>>;
