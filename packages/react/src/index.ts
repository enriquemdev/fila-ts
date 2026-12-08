// Data provider (WP1.3): Refine data provider for the fila-ts protocol, errors, QueryClient.

// ── Actions (WP2.2): header, row and bulk buttons, confirmation and form modals ───────────────────
export {
  isBulkActionAllowed,
  isHeaderActionAllowed,
  isRecordActionAllowed,
  isTrashed,
  optimisticChecker,
} from './actions/action-access.ts';
export {
  ActionButton,
  type ActionButtonProps,
  RecordPageActions,
  type RecordPageActionsProps,
  ResourceListActions,
  useCanCreate,
} from './actions/action-buttons.tsx';
export {
  type ActionHost,
  type ActionHostOptions,
  type ActionRequest,
  useActionHost,
} from './actions/action-dialog.tsx';
export {
  type ActionRunResult,
  type ActionTarget,
  actionErrorMessage,
  actionSuccessNotification,
  type RunActionOptions,
  redirectHref,
  showActionNotification,
  useActionRunner,
} from './actions/use-action-runner.ts';
export { useCachedRecord } from './actions/use-cached-record.ts';
export {
  canExportCsv,
  chunkIds,
  createFilaDataProvider,
  FILA_LIST_PATH,
  type FilaDataProvider,
  type FilaDataProviderOptions,
  type FilaDeleteManyResponse,
  type FilaExportCsvParams,
  type FilaExportCsvResult,
  type FilaExportMode,
  type FilaHeaders,
  GET_MANY_MAX_CONCURRENCY,
  GET_MANY_MAX_ENCODED_FILTER_LENGTH,
  listPathMeta,
} from './data/data-provider.ts';
export {
  type FilaClientErrorCode,
  type FilaHttpError,
  getFormErrors,
  isFilaHttpError,
  shouldRetryRequest,
  toFilaHttpError,
} from './data/errors.ts';
export {
  type ListQueryWarning,
  type ResolvedListQuery,
  type ToListQueryParams,
  TRASHED_FILTER_FIELD,
  toListQuery,
} from './data/list-query.ts';
export { createFilaQueryClient, filaQueryClientConfig } from './data/query-client.ts';
export {
  fetchRelationOptions,
  type RelationOptionsParams,
  type RelationOptionsQuery,
  type RelationOptionsRequest,
  relationOptionsParams,
} from './data/relation-options.ts';
// ── Form (WP1.6): ResourceForm generated from core resource definitions ─────────────────────────
export { BelongsToFieldControl, type BelongsToFieldProps } from './form/belongs-to-field.tsx';
export {
  FileFieldControl,
  type FileFieldProps,
  formatByteSize,
} from './form/file-field.tsx';
export { FormFieldRenderer, type FormFieldRendererProps } from './form/form-field-renderer.tsx';
export {
  createDefaultValues,
  extractEmbeddedRelationOption,
  type FormValues,
  fromDateTimeLocalInput,
  pickDirtyPatch,
  type ResolvedFieldMeta,
  readCreatePrefill,
  recordToFormValues,
  resolveFieldMeta,
  resolveSelectOptions,
  toDateTimeLocalInput,
} from './form/form-values.ts';
export {
  ResourceCreateView,
  ResourceEditView,
  ResourceForm,
  type ResourceFormLabels,
  type ResourceFormProps,
} from './form/resource-form.tsx';
export {
  DEFAULT_UNSAVED_CHANGES_MESSAGE,
  useUnsavedChangesGuard,
} from './form/use-unsaved-changes.ts';
// ── Infolist / View (WP2.3): ResourceInfolist and default `show` view ───────────────────────────
export {
  copyableTextOf,
  InfolistEntryView,
  type InfolistEntryViewProps,
} from './infolist/infolist-entry.tsx';
export { ResourceInfolist, type ResourceInfolistProps } from './infolist/resource-infolist.tsx';
export { ResourceView, type ResourceViewProps } from './infolist/resource-view.tsx';
// ── Layout (WP1.4): presentational admin shell, driven by props ─────────────────────────────────
export * from './layout/admin-breadcrumbs.tsx';
export * from './layout/admin-header.tsx';
export * from './layout/admin-nav.tsx';
export * from './layout/admin-shell.tsx';
export * from './layout/admin-sidebar.tsx';
// Resources → navigation and the icon registry (WP1.3b)
export {
  defaultNavigationIcons,
  type FilaIcon,
  type FilaIconProps,
  type FilaIconRegistry,
  fallbackNavigationIcon,
  resolveNavigationIcon,
} from './layout/icon-registry.tsx';
export { pathMatches, resolveActiveHref } from './layout/navigation.ts';
export * from './layout/page-header.tsx';
export {
  type NavigationFromResourcesOptions,
  navigationFromResources,
} from './layout/resource-navigation.tsx';
export * from './layout/states.tsx';
export * from './layout/types.ts';
export * from './layout/user-menu.tsx';
// Panel (WP1.3): <FilaPanel> (Refine + resources + views registry) and its hooks.
// Abilities (WP2.1): GET /_me in the panel; `abilityChecker` and `getRecordAbilities` come from core.
export {
  FILA_ME_QUERY_KEY,
  type FilaAbilities,
  type FilaAbilitiesStatus,
  useAbilities,
} from './panel/abilities.tsx';
export {
  defaultBreadcrumbLabels,
  defaultBreadcrumbs,
  type FilaBreadcrumbLabels,
  recordTitleOf,
} from './panel/breadcrumbs.ts';
export {
  type FilaPanelContextValue,
  useFilaPanel,
  useFilaResource,
  useFilaRoute,
  useFilaUrls,
} from './panel/context.ts';
export { defaultViews, ResourceEditPage } from './panel/default-views.ts';
export {
  FilaPanel,
  type FilaPanelDataOptions,
  type FilaPanelProps,
  type FilaRefineOptions,
} from './panel/fila-panel.tsx';
export { defaultIdentityToUser } from './panel/identity.ts';
export { type FilaLayoutProps, MinimalLayout } from './panel/minimal-layout.tsx';
export { sonnerNotificationProvider } from './panel/notification-provider.ts';
// Panel layout (WP1.3b): AdminShell as FilaPanel's default layout, page header, sidebar cookie.
export { useFilaPageHeader, useFilaPageHeaderState } from './panel/page-header.ts';
export {
  FilaPageHeaderActions,
  type FilaPageHeaderActionsProps,
  FilaPageHeaderActionsSlot,
  type FilaPageHeaderActionsSlotProps,
} from './panel/page-header-actions.tsx';
export type { FilaPageHeader, FilaPageHeaderState } from './panel/page-header-store.ts';
export { FilaPageScope, type FilaPageScopeProps } from './panel/page-scope.tsx';
export { PanelLayout } from './panel/panel-layout.tsx';
export { PanelLink, type PanelLinkProps } from './panel/panel-link.tsx';
export {
  DefaultNotFound,
  PlaceholderCreate,
  PlaceholderEdit,
  PlaceholderHome,
  PlaceholderList,
  PlaceholderShow,
} from './panel/placeholder-views.tsx';
export { type FilaResourceMeta, toRefineResources } from './panel/refine-resources.ts';
export {
  type FilaPanelBrand,
  type FilaShellConfig,
  type FilaShellOptions,
  useFilaShellConfig,
} from './panel/shell-config.ts';
export {
  FILA_SIDEBAR_COOKIE,
  type FilaCookieReader,
  FilaSidebarState,
  type FilaSidebarStateProps,
  readSidebarState,
} from './panel/sidebar-state.tsx';
export type {
  FilaHomeViewProps,
  FilaNotFoundViewProps,
  FilaRecordViewProps,
  FilaResourceViewMap,
  FilaResourceViewProps,
  FilaResourceViews,
  FilaViews,
  ResolvedFilaViews,
} from './panel/views.ts';
// ── Relation managers (WP2.5): hasMany tables on view/edit pages ────────────────────────────────
export {
  hasRelationManagersForPage,
  RelationManagerTable,
  type RelationManagerTableProps,
  type ResolvedRelationManager,
  ResourceRelationManagers,
  type ResourceRelationManagersProps,
  relationCreateHref,
  relationManagersForPage,
} from './relation-managers/relation-managers.tsx';
// Routing (WP1.3): the catch-all page and route helpers.
export { FilaPage, type FilaPageProps } from './routing/fila-page.tsx';
export { FilaView, type FilaViewProps } from './routing/fila-view.tsx';
export { FilaForbidden, useRouteAccess } from './routing/route-access.tsx';
export {
  createFilaUrls,
  type FilaNotFoundReason,
  type FilaPageKind,
  type FilaRoute,
  type FilaUrls,
  normalizeBasePath,
  RETURN_TO_PARAM,
  resolveFilaRoute,
  resolveReturnPath,
  routeKey,
} from './routing/routes.ts';
// ── Schema layouts (WP2.3): shared SchemaNode renderer for forms, infolists and action modals ───
export {
  closureNodeVisibility,
  evaluateVisible,
  formNodeVisibility,
  leavesOf,
  type NodeVisibility,
  type ResolvedClientFormState,
  resolveClientFormState,
} from './schema/form-state.ts';
export { columnSpanClass, gridColumnsClass } from './schema/grid.ts';
export { SchemaIcon } from './schema/schema-icon.tsx';
export {
  hasSurfaceLayout,
  isWizardSchema,
  SchemaRenderer,
  type SchemaRendererProps,
} from './schema/schema-renderer.tsx';
export { SchemaSection, type SchemaSectionProps } from './schema/schema-section.tsx';
export { SchemaTabs, type SchemaTabsProps } from './schema/schema-tabs.tsx';
export {
  SchemaWizard,
  type SchemaWizardConfig,
  type SchemaWizardController,
  type SchemaWizardProps,
} from './schema/schema-wizard.tsx';
// ── Global search (WP2.6): Cmd+K command palette in the top bar ─────────────────────────────────
export { GlobalSearch, type GlobalSearchProps } from './search/global-search.tsx';
// ── Table (WP1.5): ResourceTable, the default list view ──────────────────────────────────────────
export { ColumnCell, type ColumnCellProps } from './table/column-cell.tsx';
export {
  ExportCsvButton,
  type ExportCsvButtonProps,
  exportErrorMessage,
  useCanExportCsv,
} from './table/export-button.tsx';
export {
  filterKey,
  type TableFilterValue,
  type TableFilterValues,
  toFilterCondition,
} from './table/filters.ts';
export { DEFAULT_TABLE_LOCALE } from './table/format.ts';
export { ResourceTable, type ResourceTableProps } from './table/resource-table.tsx';
export {
  readTableQuery,
  TABLE_QUERY_PARAMS,
  type TableQueryState,
  writeTableQuery,
} from './table/table-query.ts';
export {
  type UseResourceTableOptions,
  useResourceTable,
} from './table/use-resource-table.ts';
// ── Theme (WP1.4) ───────────────────────────────────────────────────────────────────────────────
export * from './theme/fila-scope.tsx';
export * from './theme/theme-toggle.tsx';
export * from './theme/use-hydrated.ts';
// ── UI primitives (WP1.4): shadcn 4.24 `base-nova` on Base UI, styled with the host's tokens ───
export * from './ui/alert-dialog.tsx';
export * from './ui/avatar.tsx';
export * from './ui/badge.tsx';
export * from './ui/badge-variants.ts';
export * from './ui/breadcrumb.tsx';
export { Button, type ButtonProps } from './ui/button.tsx';
export * from './ui/button-group.tsx';
export * from './ui/button-group-variants.ts';
export { type ButtonVariantProps, buttonVariants } from './ui/button-variants.ts';
export * from './ui/calendar.tsx';
export * from './ui/card.tsx';
export * from './ui/checkbox.tsx';
export * from './ui/collapsible.tsx';
export * from './ui/combobox.tsx';
export * from './ui/combobox-anchor.ts';
export {
  createDateOnlyFormatter,
  type DateOnly,
  type DateOnlyRange,
  DEFAULT_DATE_LOCALE,
  dateOnlyToUtc,
  fromDateOnly,
  isDateOnly,
  toDateOnly,
} from './ui/date-only.ts';
export * from './ui/date-picker.tsx';
export * from './ui/dialog.tsx';
export * from './ui/dropdown-menu.tsx';
export * from './ui/empty.tsx';
export * from './ui/empty-variants.ts';
export * from './ui/field.tsx';
export * from './ui/field-variants.ts';
export * from './ui/input.tsx';
export * from './ui/input-group.tsx';
export * from './ui/input-group-variants.ts';
export * from './ui/kbd.tsx';
export * from './ui/label.tsx';
export * from './ui/pagination.tsx';
export * from './ui/popover.tsx';
export * from './ui/portal-container.ts';
export * from './ui/radio-group.tsx';
export * from './ui/scroll-area.tsx';
export * from './ui/select.tsx';
export * from './ui/separator.tsx';
export * from './ui/sheet.tsx';
export * from './ui/sidebar.tsx';
export { type SidebarContextProps, useSidebar } from './ui/sidebar-context.ts';
export * from './ui/sidebar-variants.ts';
export * from './ui/skeleton.tsx';
export * from './ui/spinner.tsx';
export * from './ui/switch.tsx';
export * from './ui/table.tsx';
export * from './ui/textarea.tsx';
export * from './ui/toaster.tsx';
export * from './ui/tooltip.tsx';
