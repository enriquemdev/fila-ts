'use client';

import {
  type Ability,
  type AnyResource,
  type FormField,
  formContext,
  INVALID_OPTION_MESSAGE,
  isEmptyFormValue,
  REQUIRED_MESSAGE,
  type RecordId,
} from '@fila-ts/core';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  type BaseRecord,
  type RedirectAction,
  useParsed,
  useForm as useRefineForm,
  useWarnAboutChange,
} from '@refinedev/core';
import { cn } from 'cn';
import { CircleAlertIcon } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type FieldError,
  type FieldErrors,
  type Resolver,
  useForm as useHookForm,
  useWatch,
} from 'react-hook-form';
import { type FilaHttpError, getFormErrors, isFilaHttpError } from '../data/errors.ts';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { PageHeader } from '../layout/page-header.tsx';
import { ErrorState, LoadingState } from '../layout/states.tsx';
import { useSchemaAbilities } from '../panel/abilities.tsx';
import { recordTitleOf } from '../panel/breadcrumbs.ts';
import { useFilaUrls } from '../panel/context.ts';
import { useFilaPageHeader } from '../panel/page-header.ts';
import { FilaPageHeaderActions } from '../panel/page-header-actions.tsx';
import { PanelLink } from '../panel/panel-link.tsx';
import type { FilaRecordViewProps, FilaResourceViewProps } from '../panel/views.ts';
import {
  hasRelationManagersForPage,
  ResourceRelationManagers,
} from '../relation-managers/relation-managers.tsx';
import {
  formNodeVisibility,
  type ResolvedClientFormState,
  resolveClientFormState,
} from '../schema/form-state.ts';
import { hasSurfaceLayout, isWizardSchema, SchemaRenderer } from '../schema/schema-renderer.tsx';
import type { SchemaWizardController } from '../schema/schema-wizard.tsx';
import { useHydrated } from '../theme/use-hydrated.ts';
import { Button } from '../ui/button.tsx';
import { buttonVariants } from '../ui/button-variants.ts';
import { Card, CardContent, CardFooter } from '../ui/card.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { FormFieldRenderer } from './form-field-renderer.tsx';
import {
  createDefaultValues,
  extractEmbeddedRelationOption,
  type FormValues,
  pickDirtyPatch,
  readCreatePrefill,
  recordToFormValues,
  resolveFieldMeta,
} from './form-values.ts';
import {
  passwordPlan,
  preparePasswordValues,
  scrubPasswordValues,
  withConfirmationKeys,
} from './password-values.ts';
import { DEFAULT_UNSAVED_CHANGES_MESSAGE, useUnsavedChangesGuard } from './use-unsaved-changes.ts';

/** What the rule-aware resolver needs from the latest render (read through a ref). */
interface FormRulesSnapshot {
  readonly record: Record<string, unknown> | undefined;
  readonly can: (ability: Ability) => boolean;
  readonly canWriteField: (name: string) => boolean;
  /** Loaded record as form values (edit): static `options` are only re-checked on a change. */
  readonly serverValues: FormValues | undefined;
}

const OPTIMISTIC_RULES: FormRulesSnapshot = {
  record: undefined,
  can: () => true,
  canWriteField: () => true,
  serverValues: undefined,
};

/** Top-level field of an error path (`items.0.price` → `items`). */
function rootField(path: string): string {
  return path.split('.')[0] ?? path;
}

function sameRoutePath(pathname: string, target: string): boolean {
  const trim = (value: string) => (value.length > 1 ? value.replace(/\/+$/, '') : value);
  return trim(pathname) === trim(target);
}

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
  /** Previous step label in a wizard form. Default: `Previous`. */
  readonly previousStep?: string;
  /** Next step label in a wizard form. Default: `Next`. */
  readonly nextStep?: string;
  /** Accessible name of the wizard steps navigation. Default: `Steps`. */
  readonly steps?: string;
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
  /** Ability checker passed to `resolveFormState` for reactive closures. */
  readonly can?: (ability: Ability) => boolean;
  /** Field-write ability checker passed to `resolveFormState`. */
  readonly canWriteField?: (name: string) => boolean;
  /** Optional icon registry override for section/tab/wizard icons. */
  readonly icons?: FilaIconRegistry;
  /** Custom top-bar actions rendered through `<FilaPageHeaderActions>`. */
  readonly headerActions?: ReactNode;
  /** Mount the resource's relation managers configured for `'edit'`. Default `true`. */
  readonly relationManagers?: boolean;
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
  can,
  canWriteField,
  icons,
  headerActions,
  relationManagers = true,
  labels,
  className,
}: ResourceFormProps) {
  const urls = useFilaUrls();
  const hydrated = useHydrated();
  // Password confirmations (§19.2) are form values too: server errors map onto them.
  const passwords = useMemo(
    () =>
      passwordPlan(
        resource.form.fields,
        resource.form.schema,
        action === 'create' ? resource.input : resource.update,
      ),
    [action, resource],
  );
  const passwordsRef = useRef(passwords);
  passwordsRef.current = passwords;
  const scrubVariables = useCallback(
    (variables: unknown) => scrubPasswordValues(variables, passwordsRef.current),
    [],
  );
  const fieldNames = useMemo(
    () =>
      withConfirmationKeys(
        resource.form.fields.map((field) => field.name),
        passwords,
      ),
    [resource.form.fields, passwords],
  );
  const fieldNameSet = useMemo(() => new Set(fieldNames), [fieldNames]);
  const { setWarnWhen } = useWarnAboutChange();
  const [serverFormErrors, setServerFormErrors] = useState<readonly string[]>([]);
  const [savedRedirecting, setSavedRedirecting] = useState(false);
  const [serverUpdated, setServerUpdated] = useState(false);

  const onMutationErrorRef = useRef<(error: FilaHttpError) => void>(() => {});
  /** Field states of the last render (who is visible), for mapping server errors. */
  const clientFormStateRef = useRef<ResolvedClientFormState | null>(null);
  const isFieldShown = useCallback(
    (name: string) => clientFormStateRef.current?.byName.get(name)?.visible !== false,
    [],
  );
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
    // The form never reads a mutation back from the cache: drop it as soon as it settles, and
    // scrub password values from its variables before it does (review WP2.9 M2, §19.2).
    createMutationOptions: {
      gcTime: 0,
      onSettled: (_data, _error, variables) => scrubVariables(variables),
    },
    updateMutationOptions: {
      gcTime: 0,
      onSettled: (_data, _error, variables) => scrubVariables(variables),
    },
    successNotification: (data) => ({
      type: 'success',
      message: action === 'create' ? `${resource.label} created` : `${resource.label} saved`,
      description: recordTitleOf(resource, data?.data as Record<string, unknown> | undefined),
    }),
    errorNotification: (error) => {
      if (isFilaHttpError(error) && error.statusCode === 422) {
        const { fieldErrors, formErrors } = getFormErrors(error, fieldNames);
        // Errors of hidden fields go to the banner (nothing to highlight).
        if (Object.keys(fieldErrors).some((path) => isFieldShown(rootField(path)))) {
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

  // Latest record and abilities for the resolver, `default` and `afterStateUpdated` closures (they
  // run outside render); populated before `initialCreateValues` so `default` closures see real `can`.
  const panelAbilities = useSchemaAbilities(resource.name, action === 'edit' ? record : undefined);
  const effectiveCan = can ?? panelAbilities.can;
  const effectiveCanWriteField = canWriteField ?? panelAbilities.canWriteField;
  const rulesRef = useRef<FormRulesSnapshot>(OPTIMISTIC_RULES);
  rulesRef.current = {
    record: action === 'edit' ? record : undefined,
    can: effectiveCan,
    canWriteField: effectiveCanWriteField,
    serverValues,
  };
  const parsedRoute = useParsed();
  const createPath = urls.create(resource);
  const onCreateRoute =
    action === 'create' &&
    (!parsedRoute.pathname || sameRoutePath(parsedRoute.pathname, createPath));
  const belongsToNames = useMemo(
    () =>
      resource.form.fields.filter((field) => field.type === 'belongsTo').map((field) => field.name),
    [resource.form.fields],
  );
  const rawPrefillKey = onCreateRoute
    ? belongsToNames
        .map((name) => {
          const value = parsedRoute.params?.[name];
          return typeof value === 'string' ? `${name}=${value}` : '';
        })
        .join('\u0000')
    : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rawPrefillKey` is the identity of `belongsTo` query params.
  const createPrefill = useMemo(
    () => (onCreateRoute ? readCreatePrefill(resource, parsedRoute.params) : {}),
    [onCreateRoute, rawPrefillKey, resource],
  );
  const createPrefillKey = JSON.stringify(createPrefill);

  const defaultValuesFor = useCallback(
    () =>
      createDefaultValues(resource, {
        can: (ability) => rulesRef.current.can(ability),
        prefill: action === 'create' ? createPrefill : undefined,
      }),
    [action, createPrefill, resource],
  );
  const initialCreateValues = useMemo(() => defaultValuesFor(), [defaultValuesFor]);

  /**
   * zod (`input` on create, `update` on edit) plus the form rules, on the values the server will
   * see (docs/protocol.md §14.2): a field that is not writable (hidden, disabled, denied) is left
   * out of the submitted values and its errors are dropped (it cannot block the form without a
   * visible error, WP2.3 review I3); a writable field gets `Required` and `Invalid option` like on
   * the server. Wizard steps (`trigger`) and re-validation on change go through it too.
   */
  const resolver = useMemo<Resolver<FormValues>>(() => {
    const schema = action === 'create' ? resource.input : resource.update;
    // Zod 4 `ObjectSchema` satisfies `@hookform/resolvers/zod` at runtime; cast bridges generic variance.
    // `raw: true` validates without double-applying non-idempotent zod transforms on client + server (N1).
    const validate = zodResolver(schema as never, undefined, {
      raw: true,
    }) as unknown as Resolver<FormValues>;
    return async (values, context, options) => {
      const rules = rulesRef.current;
      const ruleValues =
        action === 'edit' && rules.record ? { ...rules.record, ...values } : values;
      const state = resolveClientFormState(resource.form.schema, {
        operation: action,
        values: ruleValues,
        record: rules.record,
        schema: action === 'create' ? resource.input : undefined,
        can: rules.can,
        canWriteField: rules.canWriteField,
      });
      const blocked = new Set(
        state.fields.filter((field) => !field.writable).map((field) => field.name),
      );
      const writable: FormValues = {};
      for (const key of Object.keys(values)) {
        if (!blocked.has(key)) writable[key] = values[key];
      }
      // Empty passwords are not sent; confirmations are checked, and sent only to a server that
      // checks them (docs/protocol.md §19.2).
      const prepared = preparePasswordValues(writable, passwords, blocked);
      const submitted = prepared.values;
      const result = await validate(submitted, context, options);
      const errors: Record<string, unknown> = {};
      for (const [path, error] of Object.entries(result.errors)) {
        if (!blocked.has(rootField(path))) errors[path] = error;
      }
      for (const [key, message] of Object.entries(prepared.errors)) {
        errors[key] ??= { type: 'validate', message } satisfies FieldError;
      }
      for (const field of state.fields) {
        if (!field.writable || errors[field.name] !== undefined) continue;
        const value = values[field.name];
        if (field.required && isEmptyFormValue(value)) {
          errors[field.name] = { type: 'required', message: REQUIRED_MESSAGE } satisfies FieldError;
          continue;
        }
        // Like the server: computed options always; static ones on create, or once changed.
        const leaf = resource.form.fields.find((candidate) => candidate.name === field.name);
        const checkOptions =
          action === 'create' ||
          (leaf?.type === 'select' && typeof leaf.options === 'function') ||
          !Object.is(value, rules.serverValues?.[field.name]);
        if (
          field.options !== undefined &&
          checkOptions &&
          !isEmptyFormValue(value) &&
          !field.options.some((option) => option.value === value)
        ) {
          errors[field.name] = {
            type: 'validate',
            message: INVALID_OPTION_MESSAGE,
          } satisfies FieldError;
        }
      }
      if (Object.keys(errors).length > 0) {
        return { values: {}, errors: errors as FieldErrors<FormValues> };
      }
      return { values: submitted, errors: {} };
    };
  }, [action, resource, passwords]);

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
    trigger,
    getValues,
    getFieldState,
    setValue,
    formState: { isDirty, isSubmitting, isSubmitted, dirtyFields, errors },
  } = form;

  // Evaluate field & layout closures with `@fila-ts/core`'s fixed-point `resolveFormState`
  // (never `evaluateFormState`, docs/protocol.md §14.2).
  const watchedValues = useWatch({ control });
  const liveValues = useMemo<FormValues>(
    () =>
      action === 'edit'
        ? { ...(record ?? {}), ...(serverValues ?? {}), ...watchedValues }
        : { ...initialCreateValues, ...watchedValues },
    [action, initialCreateValues, record, serverValues, watchedValues],
  );
  const clientFormState = useMemo(
    () =>
      resolveClientFormState(resource.form.schema, {
        operation: action,
        values: liveValues,
        record,
        schema: action === 'create' ? resource.input : undefined,
        can: effectiveCan,
        canWriteField: effectiveCanWriteField,
      }),
    [
      action,
      effectiveCan,
      effectiveCanWriteField,
      liveValues,
      record,
      resource.form.schema,
      resource.input,
    ],
  );
  clientFormStateRef.current = clientFormState;
  const isNodeVisible = useMemo(() => formNodeVisibility(clientFormState), [clientFormState]);

  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
  const latestServerValuesRef = useRef<FormValues | undefined>(undefined);
  latestServerValuesRef.current = serverValues;
  const lastRecordIdRef = useRef<RecordId | undefined>(id);
  const lastServerSnapshotRef = useRef<string | null>(null);
  const formErrorsBannerRef = useRef<HTMLDivElement>(null);
  const wizardControllerRef = useRef<SchemaWizardController | null>(null);
  const revealSeqRef = useRef(0);
  const [revealLeaf, setRevealLeaf] = useState<{
    readonly id: string;
    readonly seq: number;
  } | null>(null);
  const [pendingFocus, setPendingFocus] = useState<
    { kind: 'field'; name: string } | { kind: 'banner' } | null
  >(null);

  const requestReveal = useCallback((fieldName: string) => {
    revealSeqRef.current += 1;
    setRevealLeaf({ id: fieldName, seq: revealSeqRef.current });
  }, []);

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
      reset(defaultValuesFor(), FULL_RESET);
    }
  };

  onMutationErrorRef.current = (error) => {
    const { fieldErrors, formErrors } = getFormErrors(error, fieldNames);
    // Group nested paths (e.g. `items.0.quantity`, `items.1.price`) under their root field so
    // multiple messages are concatenated rather than overwriting each other (N3).
    const grouped = new Map<string, string[]>();
    const hiddenFieldErrors: string[] = [];
    for (const [key, messages] of Object.entries(fieldErrors)) {
      const target = fieldNameSet.has(key) ? key : rootField(key);
      if (!fieldNameSet.has(target)) continue;
      if (!isFieldShown(target)) {
        // A hidden field cannot show its error: say it in the banner instead (WP2.3 review I3).
        const field = resource.form.fields.find((candidate) => candidate.name === target);
        const label = field ? resolveFieldMeta(resource, field).label : target;
        for (const message of messages) hiddenFieldErrors.push(`${label}: ${message}`);
        continue;
      }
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
    const bannerErrors = [...formErrors, ...hiddenFieldErrors];
    setServerFormErrors(bannerErrors);
    if (firstErrorField !== null) {
      requestReveal(firstErrorField);
      setPendingFocus({ kind: 'field', name: firstErrorField });
    } else if (bannerErrors.length > 0) {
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

  const lastCreatePrefillKeyRef = useRef(createPrefillKey);
  useEffect(() => {
    if (action !== 'create' || !onCreateRoute) return;
    if (lastCreatePrefillKeyRef.current === createPrefillKey) return;
    lastCreatePrefillKeyRef.current = createPrefillKey;
    if (!dirtyRef.current) {
      reset(defaultValuesFor(), FULL_RESET);
    }
  }, [action, createPrefillKey, defaultValuesFor, onCreateRoute, reset]);

  useEffect(() => {
    if (!isDirty && serverUpdated) {
      setServerUpdated(false);
    }
  }, [isDirty, serverUpdated]);

  const discardDraft = useCallback(() => {
    const saved = latestServerValuesRef.current;
    reset(action === 'edit' && saved ? saved : defaultValuesFor(), FULL_RESET);
    setServerFormErrors([]);
    setServerUpdated(false);
    setSavedRedirecting(false);
  }, [action, defaultValuesFor, reset]);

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

  const onInvalid = useCallback(
    (formFieldErrors: FieldErrors<FormValues>) => {
      const firstErrorField = fieldNames.find((name) => Boolean(formFieldErrors[name]));
      if (firstErrorField) {
        requestReveal(firstErrorField);
        setPendingFocus({ kind: 'field', name: firstErrorField });
      }
    },
    [fieldNames, requestReveal],
  );

  // `values` are the resolver's: only writable fields, already checked against the form rules.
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
  }, onInvalid);

  const wizardSchema = isWizardSchema(resource.form.schema);
  const surfaceLayout = hasSurfaceLayout(resource.form.schema);
  const hasEditRelationManagers =
    action === 'edit' &&
    id !== undefined &&
    relationManagers &&
    hasRelationManagersForPage(resource, 'edit');
  const containerWidth = surfaceLayout || hasEditRelationManagers ? 'max-w-4xl' : 'max-w-2xl';

  const errorLeafIds = useMemo(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(errors)) {
      if (errors[key] && clientFormState.byName.get(key)?.visible !== false) ids.add(key);
    }
    return ids;
  }, [clientFormState, errors]);

  // The resolver checks zod and the rules (`required`, `options`) of the step's writable fields.
  const validateWizardStep = useCallback(
    async (leaves: readonly FormField[]): Promise<boolean> => {
      const stepNames = withConfirmationKeys(
        leaves
          .filter((leaf) => clientFormStateRef.current?.byName.get(leaf.name)?.writable !== false)
          .map((leaf) => leaf.name),
        passwords,
      );
      if (stepNames.length === 0) return true;
      if (await trigger(stepNames)) return true;
      const target = stepNames.find((name) => Boolean(getFieldState(name).error));
      if (target) {
        requestReveal(target);
        setPendingFocus({ kind: 'field', name: target });
      }
      return false;
    },
    [getFieldState, passwords, requestReveal, trigger],
  );

  /** Runs a field's `afterStateUpdated` after the user changes it (UI only, docs/protocol.md §14.3). */
  const handleStateUpdated = useCallback(
    (field: FormField, state: unknown, old: unknown) => {
      const hook = field.afterStateUpdated;
      if (typeof hook !== 'function' || Object.is(state, old)) return;
      const rules = rulesRef.current;
      const values = getValues();
      const base = formContext({ operation: action, values, record: rules.record, can: rules.can });
      try {
        (hook as (context: unknown) => void)({
          operation: base.operation,
          record: base.record,
          can: base.can,
          // Live: a `get` after a `set` sees the new value.
          get: (name: string) => (fieldNameSet.has(name) ? getValues(name) : base.get(name)),
          state,
          old,
          set: (name: string, value: unknown) => {
            // Only fields of this form: anything else would be sent to the server as extra keys.
            if (!fieldNameSet.has(name)) return;
            setValue(name, value, {
              shouldDirty: true,
              shouldTouch: true,
              shouldValidate: isSubmitted,
            });
          },
        });
      } catch (error) {
        console.error(`[fila-ts] afterStateUpdated of "${field.name}" threw`, error);
      }
    },
    [action, fieldNameSet, getValues, isSubmitted, setValue],
  );

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    // Create, before the last step: "Next" (or Enter, whose default button is "Next") advances.
    // Edit: "Next" is a plain button, so Save (on every step) is the default and Enter saves.
    const controller = wizardControllerRef.current;
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
    const advances =
      submitter === null ? action === 'create' : submitter.hasAttribute('data-wizard-next');
    if (wizardSchema && controller && !controller.isLastStep() && advances) {
      event.preventDefault();
      void controller.next();
      return;
    }
    void onSubmit(event);
  };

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
      <div className={cn('mx-auto flex w-full flex-col gap-4', containerWidth, className)}>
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

  const statusBanners = (
    <>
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
    </>
  );

  const cancelButton = (
    <PanelLink href={listHref} className={buttonVariants({ variant: 'outline' })}>
      {cancelLabel}
    </PanelLink>
  );

  const submitButton = (
    // Inert until hydrated: before React's `onSubmit` exists, a native submit would send the
    // inputs to the browser (docs/protocol.md §19.2, review WP2.9 S1).
    <Button type="submit" disabled={!hydrated || isLoadingRecord || formLoading || isSubmitting}>
      {(formLoading || isSubmitting) && <Spinner aria-hidden data-icon="inline-start" />}
      {submitLabel}
    </Button>
  );

  const schemaContent = (
    <SchemaRenderer
      nodes={resource.form.schema}
      isNodeVisible={isNodeVisible}
      getLeafKey={(field) => field.name}
      getLeafId={(field) => field.name}
      errorLeafIds={errorLeafIds}
      revealLeaf={revealLeaf}
      keepMounted
      icons={icons}
      wizard={
        wizardSchema
          ? {
              validateStep: validateWizardStep,
              submitAction: submitButton,
              cancelAction: cancelButton,
              controllerRef: wizardControllerRef,
              nextSubmits: action === 'create',
              // Edit: the record is already complete, so every step is reachable and Save is
              // always available (Filament's skippable wizard on edit pages). Create validates
              // each step before the next one.
              ...(action === 'edit' ? { skippable: true, submitOnEveryStep: true } : {}),
              labels: {
                previous: labels?.previousStep,
                next: labels?.nextStep,
                steps: labels?.steps,
              },
            }
          : undefined
      }
      renderLeaf={(field) =>
        clientFormState.byName.get(field.name)?.visible !== false && (
          <FormFieldRenderer
            resource={resource}
            field={field}
            control={control}
            action={action}
            recordId={action === 'edit' ? id : undefined}
            disabled={isSubmitting}
            fieldState={clientFormState.byName.get(field.name)}
            onStateUpdated={handleStateUpdated}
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
        )
      }
    />
  );

  return (
    <div className={cn('mx-auto flex w-full flex-col gap-4', containerWidth, className)}>
      {topBarActions && <FilaPageHeaderActions>{topBarActions}</FilaPageHeaderActions>}
      <PageHeader title={title} />
      {surfaceLayout ? (
        <form
          noValidate
          method="post"
          aria-label={title}
          onSubmit={handleFormSubmit}
          className="flex flex-col gap-6"
        >
          {statusBanners}
          {isLoadingRecord ? (
            <Card>
              <CardContent className="pt-6 pb-4">
                <LoadingState
                  variant="skeleton"
                  rows={Math.max(3, resource.form.fields.length)}
                  label={`Loading ${resource.label.toLowerCase()}…`}
                />
              </CardContent>
            </Card>
          ) : (
            schemaContent
          )}
          {!wizardSchema && (
            <div className="flex items-center justify-end gap-2">
              {cancelButton}
              {submitButton}
            </div>
          )}
        </form>
      ) : (
        <Card>
          <form noValidate method="post" aria-label={title} onSubmit={handleFormSubmit}>
            <CardContent className="flex flex-col gap-4 pt-6 pb-4">
              {statusBanners}
              {isLoadingRecord ? (
                <LoadingState
                  variant="skeleton"
                  rows={Math.max(3, resource.form.fields.length)}
                  label={`Loading ${resource.label.toLowerCase()}…`}
                />
              ) : (
                schemaContent
              )}
            </CardContent>
            <CardFooter className="justify-end gap-2">
              {cancelButton}
              {submitButton}
            </CardFooter>
          </form>
        </Card>
      )}
      {hasEditRelationManagers && !isLoadingRecord && (
        <ResourceRelationManagers resource={resource} id={id} page="edit" />
      )}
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
