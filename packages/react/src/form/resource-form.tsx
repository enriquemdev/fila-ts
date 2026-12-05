'use client';

import type { AnyResource, RecordId } from '@fila-ts/core';
import { zodResolver } from '@hookform/resolvers/zod';
import type { BaseRecord, RedirectAction } from '@refinedev/core';
import { useForm } from '@refinedev/react-hook-form';
import { cn } from 'cn';
import { CircleAlertIcon } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { Resolver } from 'react-hook-form';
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
    return zodResolver(schema as never) as unknown as Resolver<FormValues>;
  }, [action, resource.input, resource.update]);

  const [serverFormErrors, setServerFormErrors] = useState<readonly string[]>([]);
  const [savedRedirecting, setSavedRedirecting] = useState(false);

  const form = useForm<BaseRecord, FilaHttpError, FormValues>({
    resolver,
    defaultValues: initialCreateValues,
    // Handled explicitly in `onMutationError` via `getFormErrors` so `_form`, composite unique
    // fields absent from a partial PATCH, and 403 `forbidden` are never dropped (F0 gate I7).
    disableServerSideValidation: true,
    // Managed by `useUnsavedChangesGuard` so failed submits keep the guard active.
    warnWhenUnsavedChanges: false,
    refineCoreProps: {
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
          return { type: 'error', message: 'Please fix the highlighted fields' };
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
      onMutationSuccess: (data) => {
        setSavedRedirecting(true);
        if (redirect === false && data?.data) {
          reset(recordToFormValues(resource, data.data as Record<string, unknown>));
        }
      },
      onMutationError: (error) => {
        const { fieldErrors, formErrors } = getFormErrors(error, fieldNames);
        for (const [key, messages] of Object.entries(fieldErrors)) {
          const target = fieldNameSet.has(key) ? key : (key.split('.')[0] ?? key);
          if (fieldNameSet.has(target)) {
            form.setError(target, { type: 'server', message: messages.join(' ') });
          }
        }
        setServerFormErrors(formErrors);
      },
    },
  });

  const {
    control,
    handleSubmit,
    reset,
    formState: { isDirty, isSubmitting, dirtyFields },
    refineCore: { onFinish, formLoading, query },
  } = form;

  const record = query?.data?.data as Record<string, unknown> | undefined;
  const recordTitle = action === 'edit' ? recordTitleOf(resource, record) : undefined;

  useFilaPageHeader(action === 'edit' ? { recordTitle } : {});

  // Hydrate edit values cleanly via `reset()` so `defaultValues` and `dirtyFields` reflect the
  // loaded record (Refine's `useForm` calls `setValue` in a microtask without updating defaults).
  // Queuing our reset in a microtask inside an effect declared after `useForm` guarantees it runs
  // after Refine's microtask and establishes clean baselines.
  const hydratedKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
  const latestRecordRef = useRef<Record<string, unknown> | undefined>(undefined);
  latestRecordRef.current = record;

  useEffect(() => {
    if (action !== 'edit' || !record) return;
    const key = `${String(id)}:${query?.dataUpdatedAt ?? 0}`;
    if (hydratedKeyRef.current === key) return;
    // Do not clobber in-progress user edits on a background refetch of the same record.
    const sameRecord = hydratedKeyRef.current?.startsWith(`${String(id)}:`) ?? false;
    if (sameRecord && dirtyRef.current) return;

    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      hydratedKeyRef.current = key;
      reset(recordToFormValues(resource, record));
      setServerFormErrors([]);
      setSavedRedirecting(false);
    });
    return () => {
      active = false;
    };
  }, [action, id, query?.dataUpdatedAt, record, reset, resource]);

  // Reset discarded edits when the form unmounts or Next hides it under React `<Activity>`.
  useEffect(
    () => () => {
      const saved = latestRecordRef.current;
      hydratedKeyRef.current = null;
      reset(
        action === 'edit' && saved
          ? recordToFormValues(resource, saved)
          : createDefaultValues(resource),
      );
      setServerFormErrors([]);
      setSavedRedirecting(false);
    },
    [action, reset, resource],
  );

  useUnsavedChangesGuard(
    isDirty && !savedRedirecting,
    warnWhenUnsavedChanges,
    labels?.unsavedChanges ?? DEFAULT_UNSAVED_CHANGES_MESSAGE,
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
      if (result !== undefined) {
        setSavedRedirecting(true);
      }
    } catch {
      // `onMutationError` maps field and form errors; keep `isDirty` so the unsaved guard stays on.
      setSavedRedirecting(false);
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
            {serverFormErrors.length > 0 && (
              <div
                role="alert"
                data-slot="form-errors"
                className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-destructive text-sm"
              >
                <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                {serverFormErrors.length === 1 ? (
                  <p>{serverFormErrors[0]}</p>
                ) : (
                  <ul className="list-inside list-disc space-y-1">
                    {serverFormErrors.map((message) => (
                      <li key={message}>{message}</li>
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
