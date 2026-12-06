'use client';

import type { AnyResource, RecordId } from '@fila-ts/core';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  type BaseRecord,
  type RedirectAction,
  useForm as useRefineForm,
  useWarnAboutChange,
} from '@refinedev/core';
import { cn } from 'cn';
import { CircleAlertIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Resolver, useForm as useHookForm } from 'react-hook-form';
import { type FilaHttpError, getFormErrors, isFilaHttpError } from '../data/errors.ts';
import { PageHeader } from '../layout/page-header.tsx';
import { ErrorState, LoadingState } from '../layout/states.tsx';
import { recordTitleOf } from '../panel/breadcrumbs.ts';
import { useFilaUrls } from '../panel/context.ts';
import { useFilaPageHeader } from '../panel/page-header.ts';
import { FilaPageHeaderActions } from '../panel/page-header-actions.tsx';
import { PanelLink } from '../panel/panel-link.tsx';
import type { FilaRecordViewProps, FilaResourceViewProps } from '../panel/views.ts';
import { Button } from '../ui/button.tsx';
import { buttonVariants } from '../ui/button-variants.ts';
import { Card, CardContent, CardFooter } from '../ui/card.tsx';
import { FieldGroup } from '../ui/field.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { FormFieldRenderer } from './form-field-renderer.tsx';
import {
  createDefaultValues,
  extractEmbeddedRelationOption,
  type FormValues,
  pickDirtyPatch,
  recordToFormValues,
} from './form-values.ts';
import { DEFAULT_UNSAVED_CHANGES_MESSAGE, useUnsavedChangesGuard } from './use-unsaved-changes.ts';

const FULL_RESET = {
  keepDirtyValues: false,
  keepDirty: false,
  keepErrors: false,
} as const;

export interface ResourceFormLabels {
  /** Heading for `create`. Default: `Create <resource>`. */
  readonly createTitle?: string;
  /** Heading for `edit`. Default: `Edit <recordTitle>`. */
  readonly editTitle?: string;
  /** Submit button label for `create`. Default: `Create`. */
  readonly createSubmit?: string;
  /** Submit button label for `edit`. Default: `Save`. */
  readonly editSubmit?: string;
  /** Cancel link label. Default: `Cancel`. */
  readonly cancel?: string;
  /** Confirmation text when leaving with unsaved changes. */
  readonly unsavedChanges?: string;
  /** Top-bar link to the show page in `edit` mode. Default: `View`. */
  readonly viewRecord?: string;
  /** Notice shown when a background refetch updates a dirty edit form. */
  readonly serverUpdated?: string;
  /** Button label inside the server-updated notice. Default: `Reload latest`. */
  readonly reloadLatest?: string;
}

export interface ResourceFormProps {
  /** Resource defined with `@fila-ts/core`'s `defineResource`. */
  readonly resource: AnyResource;
  /** Whether the form creates a new record (`POST`) or edits an existing one (`PATCH`). */
  readonly action: 'create' | 'edit';
  /** Parsed record id, required when `action === 'edit'`. */
  readonly id?: RecordId;
  /** Where Refine redirects after a successful save. Default `'list'`. */
  readonly redirect?: RedirectAction;
  /** Warn before navigating away with unsaved edits. Default `true`. */
  readonly warnWhenUnsavedChanges?: boolean;
  /** Custom top-bar actions rendered through `<FilaPageHeaderActions>`. */
  readonly headerActions?: ReactNode;
  /** Override built-in English strings (i18n). */
  readonly labels?: ResourceFormLabels;
  readonly className?: string;
}

/**
 * Generated create/edit form for a `@fila-ts/core` resource:
 * - validates with `react-hook-form` + `@hookform/resolvers/zod` against `resource.input` (create)
 *   or `resource.update` (edit);
 * - renders every field in `resource.form.fields` (text, email, textarea, number/decimal, select,
 *   toggle, date via DateOnly `DatePicker`, datetime, and searchable `belongsTo` combobox);
 * - maps server errors (422 validation/unique/FK under each field; `_form`, unrendered fields and
 *   403 `forbidden` / 409 / 5xx in a form-level alert banner);
 * - sends partial `PATCH` payloads containing only modified fields in `edit`;
 * - shows a dedicated not-found state on 404 in `edit` (F0 gate N1);
 * - publishes `recordTitle` via `useFilaPageHeader` and guards unsaved changes across navigation
 *   and React `<Activity>` hiding.
 */
export function ResourceForm({
  resource,
  action,
  id,
  redirect = 'list',
  warnWhenUnsavedChanges = true,
  headerActions,
  labels,
  className,
}: ResourceFormProps) {
  const urls = useFilaUrls();
  const fieldNames = useMemo(
    () => resource.form.fields.map((field) => field.name),
    [resource.form.fields],
  );
  const fieldNameSet = useMemo(() => new Set(fieldNames), [fieldNames]);
  const initialCreateValues = useMemo(() => createDefaultValues(resource), [resource]);

  const resolver = useMemo<Resolver<FormValues>>(() => {
    const schema = action === 'create' ? resource.input : resource.update;
    // Zod 4 `ObjectSchema` satisfies `@hookform/resolvers/zod` at runtime; cast bridges generic variance.
    // `raw: true` validates without double-applying non-idempotent zod transforms on client + server (N1).
    return zodResolver(schema as never, undefined, {
      raw: true,
    }) as unknown as Resolver<FormValues>;
  }, [action, resource.input, resource.update]);

  const { setWarnWhen } = useWarnAboutChange();
  const [serverFormErrors, setServerFormErrors] = useState<readonly string[]>([]);
  const [savedRedirecting, setSavedRedirecting] = useState(false);
  const [serverUpdated, setServerUpdated] = useState(false);

  const onMutationErrorRef = useRef<(error: FilaHttpError) => void>(() => {});
  const onMutationSuccessRef = useRef<(data: { data?: BaseRecord } | undefined) => void>(() => {});

  // Use headless Refine `useForm` for query/mutation only (never `@refinedev/react-hook-form`,
  // which calls `setValue` with `respectDirty = false` on every refetch and clobbers drafts, I2).
  const { onFinish, formLoading, query } = useRefineForm<BaseRecord, FilaHttpError, FormValues>({
    resource: resource.name,
    action,
    ...(action === 'edit' && id !== undefined ? { id } : {}),
    redirect,
    queryOptions: {
      enabled: action === 'edit' && id !== undefined,
    },
    successNotification: (data) => ({
      type: 'success',
      message: action === 'create' ? `${resource.label} created` : `${resource.label} saved`,
      description: recordTitleOf(resource, data?.data as Record<string, unknown> | undefined),
    }),
    errorNotification: (error) => {
      if (isFilaHttpError(error) && error.statusCode === 422) {
        const { fieldErrors, formErrors } = getFormErrors(error, fieldNames);
        if (Object.keys(fieldErrors).length > 0) {
          return { type: 'error', message: 'Please fix the highlighted fields' };
        }
        return {
          type: 'error',
          message: 'Could not save',
          description: formErrors[0] ?? error.message,
        };
      }
      if (isFilaHttpError(error) && error.statusCode === 403) {
        return {
          type: 'error',
          message: 'Action not allowed',
          description: error.message,
        };
      }
      return {
        type: 'error',
        message: 'Could not save',
        description: isFilaHttpError(error) ? error.message : undefined,
      };
    },
    onMutationSuccess: (data) => onMutationSuccessRef.current(data),
    onMutationError: (error) => onMutationErrorRef.current(error),
  });

  const record = query?.data?.data as Record<string, unknown> | undefined;
  const serverValues = useMemo(
    () => (action === 'edit' && record ? recordToFormValues(resource, record) : undefined),
    [action, record, resource],
  );

  // Feed loaded server values via RHF `values` + `keepDirtyValues` + `keepDirty`: establishes
  // clean baselines on load, updates unmodified fields on background refetch without clobbering
  // in-progress edits, and keeps `isDirty` active so the unsaved-changes guard stays armed (I2).
  const form = useHookForm<FormValues>({
    resolver,
    defaultValues: initialCreateValues,
    values: serverValues,
    resetOptions: { keepDirtyValues: true, keepDirty: true, keepErrors: true },
  });

  const {
    control,
    handleSubmit,
    reset,
    setError,
    setFocus,
    formState: { isDirty, isSubmitting, dirtyFields },
  } = form;

  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
  const latestServerValuesRef = useRef<FormValues | undefined>(undefined);
  latestServerValuesRef.current = serverValues;
  const lastRecordIdRef = useRef<RecordId | undefined>(id);
  const lastServerSnapshotRef = useRef<string | null>(null);
  const formErrorsBannerRef = useRef<HTMLDivElement>(null);
  const [pendingFocus, setPendingFocus] = useState<
    { kind: 'field'; name: string } | { kind: 'banner' } | null
  >(null);

  onMutationSuccessRef.current = (data) => {
    setServerUpdated(false);
    if (redirect !== false) {
      setSavedRedirecting(true);
    }
    if (action === 'edit' && data?.data) {
      const next = recordToFormValues(resource, data.data as Record<string, unknown>);
      lastServerSnapshotRef.current = JSON.stringify(next);
      reset(next, FULL_RESET);
    } else if (action === 'create') {
      reset(createDefaultValues(resource), FULL_RESET);
    }
  };

  onMutationErrorRef.current = (error) => {
    const { fieldErrors, formErrors } = getFormErrors(error, fieldNames);
    // Group nested paths (e.g. `items.0.quantity`, `items.1.price`) under their root field so
    // multiple messages are concatenated rather than overwriting each other (N3).
    const grouped = new Map<string, string[]>();
    for (const [key, messages] of Object.entries(fieldErrors)) {
      const target = fieldNameSet.has(key) ? key : (key.split('.')[0] ?? key);
      if (!fieldNameSet.has(target)) continue;
      const bucket = grouped.get(target);
      if (bucket) bucket.push(...messages);
      else grouped.set(target, [...messages]);
    }

    // Apply in `resource.form.fields` order and focus the first errored field (I3). Because
    // controls stay `disabled={isSubmitting}` until `handleSubmit` unwinds, also defer a
    // `setFocus()` / banner focus until `!isSubmitting`.
    let firstErrorField: string | null = null;
    for (const name of fieldNames) {
      const messages = grouped.get(name);
      if (!messages?.length) continue;
      const isFirst = firstErrorField === null;
      if (isFirst) firstErrorField = name;
      setError(name, { type: 'server', message: messages.join(' ') }, { shouldFocus: isFirst });
    }
    setServerFormErrors(formErrors);
    if (firstErrorField !== null) {
      setPendingFocus({ kind: 'field', name: firstErrorField });
    } else if (formErrors.length > 0) {
      setPendingFocus({ kind: 'banner' });
    }
  };

  useEffect(() => {
    if (isSubmitting || !pendingFocus) return;
    setPendingFocus(null);
    if (pendingFocus.kind === 'field') {
      setFocus(pendingFocus.name);
    } else {
      formErrorsBannerRef.current?.focus();
    }
  }, [isSubmitting, pendingFocus, setFocus]);

  const recordTitle = action === 'edit' ? recordTitleOf(resource, record) : undefined;

  useFilaPageHeader(action === 'edit' ? { recordTitle } : {});

  // Track server changes on the active record so dirty forms can notify the user without
  // overwriting their draft; reset cleanly if `id` switches on the same mounted instance.
  useEffect(() => {
    if (action !== 'edit' || !serverValues) return;
    const serialized = JSON.stringify(serverValues);
    if (lastRecordIdRef.current !== id) {
      lastRecordIdRef.current = id;
      lastServerSnapshotRef.current = serialized;
      setServerUpdated(false);
      setServerFormErrors([]);
      reset(serverValues, FULL_RESET);
      return;
    }
    if (lastServerSnapshotRef.current === null) {
      lastServerSnapshotRef.current = serialized;
      return;
    }
    if (lastServerSnapshotRef.current !== serialized) {
      lastServerSnapshotRef.current = serialized;
      if (dirtyRef.current) {
        setServerUpdated(true);
      }
    }
  }, [action, id, reset, serverValues]);

  useEffect(() => {
    if (!isDirty && serverUpdated) {
      setServerUpdated(false);
    }
  }, [isDirty, serverUpdated]);

  const discardDraft = useCallback(() => {
    const saved = latestServerValuesRef.current;
    reset(action === 'edit' && saved ? saved : createDefaultValues(resource), FULL_RESET);
    setServerFormErrors([]);
    setServerUpdated(false);
    setSavedRedirecting(false);
  }, [action, reset, resource]);

  // When Next hides the page under React `<Activity>`, only reset automatically if the unsaved
  // changes guard is disabled; otherwise confirmed leaves call `discardDraft`, and unconfirmed
  // leaves (e.g. a cancelled `popstate` round-trip or browser without Navigation API) keep the
  // dirty draft intact rather than discarding it silently (WP1.6 review I1).
  useEffect(
    () => () => {
      if (!warnWhenUnsavedChanges) {
        discardDraft();
      } else {
        setSavedRedirecting(false);
      }
    },
    [discardDraft, warnWhenUnsavedChanges],
  );

  useUnsavedChangesGuard(
    isDirty && !savedRedirecting,
    warnWhenUnsavedChanges,
    labels?.unsavedChanges ?? DEFAULT_UNSAVED_CHANGES_MESSAGE,
    discardDraft,
  );

  const title =
    action === 'create'
      ? (labels?.createTitle ?? `Create ${resource.label.toLowerCase()}`)
      : (labels?.editTitle ??
        `Edit ${recordTitle ?? `${resource.label.toLowerCase()} ${String(id ?? '')}`}`);

  const submitLabel =
    action === 'create' ? (labels?.createSubmit ?? 'Create') : (labels?.editSubmit ?? 'Save');
  const cancelLabel = labels?.cancel ?? 'Cancel';
  const listHref = urls.list(resource);

  const onSubmit = handleSubmit(async (values) => {
    setServerFormErrors([]);
    const payload = action === 'edit' ? pickDirtyPatch(values, dirtyFields, resource) : values;
    try {
      const result = await onFinish(payload);
      if (result !== undefined && redirect !== false) {
        setSavedRedirecting(true);
      }
    } catch {
      // `onMutationError` maps field and form errors; Refine's `onFinish` resets `warnWhen`
      // before running the mutation, so re-sync it while the form remains dirty (N5).
      setSavedRedirecting(false);
      if (warnWhenUnsavedChanges && dirtyRef.current) {
        setWarnWhen(true);
      }
    }
  });

  // Top-bar actions rendered via portal inside the page's React subtree (WP1.3b I2).
  const topBarActions =
    headerActions ??
    (action === 'edit' && id !== undefined && !query?.isError ? (
      <PanelLink
        href={urls.show(resource, id)}
        className={buttonVariants({ variant: 'outline', size: 'sm' })}
      >
        {labels?.viewRecord ?? 'View'}
      </PanelLink>
    ) : null);

  if (action === 'edit' && query?.isError) {
    const error = query.error;
    const isNotFound = isFilaHttpError(error) && error.statusCode === 404;
    return (
      <div className={cn('mx-auto flex w-full max-w-2xl flex-col gap-4', className)}>
        <PageHeader title={title} />
        <ErrorState
          title={
            isNotFound
              ? `${resource.label} not found`
              : `Could not load ${resource.label.toLowerCase()}`
          }
          description={isFilaHttpError(error) ? error.message : 'Unexpected error'}
          onRetry={isNotFound ? undefined : () => void query.refetch()}
          action={
            <PanelLink href={listHref} className={buttonVariants({ variant: 'outline' })}>
              Back to {resource.pluralLabel.toLowerCase()}
            </PanelLink>
          }
        />
      </div>
    );
  }

  const isLoadingRecord = action === 'edit' && (query?.isLoading || !record);

  return (
    <div className={cn('mx-auto flex w-full max-w-2xl flex-col gap-4', className)}>
      {topBarActions && <FilaPageHeaderActions>{topBarActions}</FilaPageHeaderActions>}
      <PageHeader title={title} />
      <Card>
        <form noValidate aria-label={title} onSubmit={onSubmit}>
          <CardContent className="flex flex-col gap-4 pt-6 pb-4">
            {serverUpdated && (
              <div
                role="status"
                data-slot="server-updated-notice"
                className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 px-3 py-2 text-muted-foreground text-sm"
              >
                <span>
                  {labels?.serverUpdated ??
                    'This record was updated on the server. Your unsaved changes have been kept.'}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (serverValues) {
                      reset(serverValues, FULL_RESET);
                      setServerUpdated(false);
                    }
                  }}
                >
                  {labels?.reloadLatest ?? 'Reload latest'}
                </Button>
              </div>
            )}
            {serverFormErrors.length > 0 && (
              <div
                ref={formErrorsBannerRef}
                tabIndex={-1}
                role="alert"
                data-slot="form-errors"
                className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-destructive text-sm outline-none focus-visible:ring-3 focus-visible:ring-destructive/30"
              >
                <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                {serverFormErrors.length === 1 ? (
                  <p>{serverFormErrors[0]}</p>
                ) : (
                  <ul className="list-inside list-disc space-y-1">
                    {serverFormErrors.map((message, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: server may emit duplicate form messages (N9).
                      <li key={`${index}-${message}`}>{message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {isLoadingRecord ? (
              <LoadingState
                variant="skeleton"
                rows={Math.max(3, resource.form.fields.length)}
                label={`Loading ${resource.label.toLowerCase()}…`}
              />
            ) : (
              <FieldGroup>
                {resource.form.fields.map((field) => (
                  <FormFieldRenderer
                    key={field.name}
                    resource={resource}
                    field={field}
                    control={control}
                    action={action}
                    disabled={isSubmitting}
                    initialRelationOption={
                      field.type === 'belongsTo' && record
                        ? extractEmbeddedRelationOption(
                            resource,
                            field.relation,
                            record[field.name],
                            record,
                          )
                        : null
                    }
                  />
                ))}
              </FieldGroup>
            )}
          </CardContent>
          <CardFooter className="justify-end gap-2">
            <PanelLink href={listHref} className={buttonVariants({ variant: 'outline' })}>
              {cancelLabel}
            </PanelLink>
            <Button type="submit" disabled={isLoadingRecord || formLoading || isSubmitting}>
              {(formLoading || isSubmitting) && <Spinner aria-hidden data-icon="inline-start" />}
              {submitLabel}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}

/** Default `create` view registered in `defaultViews`. */
export function ResourceCreateView({ resource }: FilaResourceViewProps) {
  return <ResourceForm resource={resource} action="create" />;
}

/** Default `edit` view registered in `defaultViews`. */
export function ResourceEditView({ resource, id }: FilaRecordViewProps) {
  return <ResourceForm resource={resource} action="edit" id={id} />;
}
