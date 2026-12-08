'use client';

/**
 * The confirmation and the form modal of an action (WP2.2, docs/protocol.md §13.5), one per page
 * surface (a table mounts one, not one per row): `useActionHost(resource)` gives `request(action,
 * target)` and the dialog element.
 *
 * - Without a form and without `confirmation`, the action runs at once.
 * - With `confirmation` only: an alert dialog with its texts.
 * - With a form: a modal with the action's `fields` rendered by the shared `SchemaRenderer` (the
 *   same layouts and reactive rules as a resource form, `operation: 'action'`), validated with the
 *   action's `form` schema, initial values from `fillForm`. A 422 puts `data.<field>` errors under
 *   their fields (`splitActionErrors`) and everything else in a banner.
 */
import {
  type ActionDescriptor,
  type AnyActionDefinition,
  type AnyResource,
  type AnyValues,
  type FieldErrors,
  type FormField,
  type FormRuleNodes,
  flattenSchema,
  getRecordAbilities,
  type ObjectSchema,
  splitActionErrors,
} from '@fila-ts/core';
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
import { type Resolver, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { isFilaHttpError } from '../data/errors.ts';
import { FormFieldRenderer } from '../form/form-field-renderer.tsx';
import { createDefaultValues, type FormValues } from '../form/form-values.ts';
import {
  emptyPasswordValues,
  passwordPlan,
  withConfirmationKeys,
} from '../form/password-values.ts';
import { createFormRulesResolver, type FormRulesSnapshot } from '../form/rules-resolver.ts';
import { useAbilities } from '../panel/abilities.tsx';
import { formNodeVisibility, resolveClientFormState } from '../schema/form-state.ts';
import { isWizardSchema, SchemaRenderer } from '../schema/schema-renderer.tsx';
import type { SchemaWizardController } from '../schema/schema-wizard.tsx';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog.tsx';
import { Button } from '../ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { optimisticChecker } from './action-access.ts';
import {
  captureFocusReturn,
  type FocusReturn,
  focusReturnTarget,
  restoreFocusSoon,
} from './focus-return.ts';
import {
  type ActionRunResult,
  type ActionTarget,
  actionErrorMessage,
  useActionRunner,
} from './use-action-runner.ts';

/** One action to run on one target. */
export interface ActionRequest {
  readonly descriptor: ActionDescriptor;
  readonly target: ActionTarget;
}

export interface ActionHostOptions {
  /** After a successful run (e.g. clear the table selection). */
  readonly onSuccess?: (result: ActionRunResult, request: ActionRequest) => void;
  /** On a record page: go to the list when a row action deleted the record or moved it away. */
  readonly listOnRecordGone?: boolean;
}

export interface ActionHost {
  /**
   * Runs the action, or opens its confirmation / form first. A request for an action that is
   * already running on the same target is ignored (no double submit, WP2.2 review M1).
   */
  readonly request: (descriptor: ActionDescriptor, target: ActionTarget) => void;
  /**
   * Whether this action runs on this target without a dialog right now (its button is busy: a
   * spinner, disabled). Each target is tracked on its own (WP2.2 review M1, N4).
   */
  readonly isRunning: (name: string, target: ActionTarget) => boolean;
  /**
   * Name of an action running without a dialog, or `undefined`.
   * @deprecated Use `isRunning(name, target)`: several actions (or rows) may run at once.
   */
  readonly running: string | undefined;
  /** Render it once (dialogs are portals). */
  readonly dialog: ReactNode;
}

function variantOf(descriptor: ActionDescriptor): 'destructive' | 'default' {
  return descriptor.color === 'danger' ? 'destructive' : 'default';
}

function runKey(name: string, target: ActionTarget): string {
  return `${name}\u0000${targetKey(target)}`;
}

/** The page surface's action dialogs and runner. */
export function useActionHost(resource: AnyResource, options: ActionHostOptions = {}): ActionHost {
  const run = useActionRunner(resource, { listOnRecordGone: options.listOnRecordGone });
  const [current, setCurrent] = useState<ActionRequest | null>(null);
  // Actions running without a dialog, by action and target: the ref guards synchronously (a double
  // click fires twice before React re-renders), the state renders the busy buttons.
  const inFlight = useRef(new Map<string, string>());
  const [running, setRunning] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Where focus goes back once the action or its dialog is done (M3).
  const focusRef = useRef<FocusReturn | null>(null);
  const onSuccessRef = useRef(options.onSuccess);
  onSuccessRef.current = options.onSuccess;

  const execute = useCallback(
    async (request: ActionRequest, data?: Readonly<Record<string, unknown>>) => {
      const result = await run({ ...request, data });
      onSuccessRef.current?.(result, request);
      return result;
    },
    [run],
  );

  const request = useCallback(
    (descriptor: ActionDescriptor, target: ActionTarget) => {
      const focus = captureFocusReturn();
      if (descriptor.hasForm || descriptor.confirmation !== undefined) {
        focusRef.current = focus;
        setCurrent({ descriptor, target });
        return;
      }
      const key = runKey(descriptor.name, target);
      if (inFlight.current.has(key)) return;
      inFlight.current.set(key, descriptor.name);
      setRunning(new Map(inFlight.current));
      execute({ descriptor, target })
        .catch((error: unknown) => {
          toast.error(`Could not run "${descriptor.label}"`, {
            description: actionErrorMessage(resource, error),
          });
        })
        .finally(() => {
          inFlight.current.delete(key);
          setRunning(new Map(inFlight.current));
          restoreFocusSoon(focus);
        });
    },
    [execute, resource],
  );

  const isRunning = useCallback(
    (name: string, target: ActionTarget) => running.has(runKey(name, target)),
    [running],
  );

  const close = useCallback(() => {
    setCurrent(null);
    restoreFocusSoon(focusRef.current);
  }, []);
  const finalFocus = useCallback(() => focusReturnTarget(focusRef.current) ?? true, []);
  const dialog = current ? (
    current.descriptor.hasForm && current.descriptor.definition ? (
      <ActionFormDialog
        // A new form per request: values never leak from one record to the next.
        key={`${current.descriptor.name}:${targetKey(current.target)}`}
        resource={resource}
        request={current}
        definition={current.descriptor.definition}
        onRun={(data) => execute(current, data)}
        onClose={close}
        finalFocus={finalFocus}
      />
    ) : (
      <ActionConfirmDialog
        key={`${current.descriptor.name}:${targetKey(current.target)}`}
        resource={resource}
        request={current}
        onRun={() => execute(current)}
        onClose={close}
        finalFocus={finalFocus}
      />
    )
  ) : null;

  return { request, isRunning, running: running.values().next().value, dialog };
}

/** Focus after a dialog closes: the trigger, or what is left around it (M3); else Base UI's default. */
type FinalFocus = () => HTMLElement | boolean;

function targetKey(target: ActionTarget): string {
  switch (target.kind) {
    case 'header':
      return 'header';
    case 'row':
      return `row:${String(target.id)}`;
    case 'bulk':
      return `bulk:${target.ids.map(String).join(',')}`;
  }
}

function targetText(resource: AnyResource, target: ActionTarget): string | undefined {
  if (target.kind !== 'bulk') return undefined;
  const count = target.ids.length;
  return `${count} ${(count === 1 ? resource.label : resource.pluralLabel).toLowerCase()} selected.`;
}

function ActionConfirmDialog({
  resource,
  request,
  onRun,
  onClose,
  finalFocus,
}: {
  resource: AnyResource;
  request: ActionRequest;
  onRun: () => Promise<unknown>;
  onClose: () => void;
  finalFocus: FinalFocus;
}) {
  const { descriptor, target } = request;
  const confirmation = descriptor.confirmation ?? {};
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(true);
  const confirm = () => {
    setPending(true);
    onRun()
      .then(() => setOpen(false))
      .catch((error: unknown) => {
        toast.error(`Could not run "${descriptor.label}"`, {
          description: actionErrorMessage(resource, error),
        });
        setOpen(false);
      })
      .finally(() => setPending(false));
  };
  const description = confirmation.description ?? targetText(resource, target);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !next && !pending && setOpen(false)}
      onOpenChangeComplete={(next) => !next && onClose()}
    >
      <AlertDialogContent size="sm" finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation.title ?? `${descriptor.label}?`}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {confirmation.cancelLabel ?? 'Cancel'}
          </AlertDialogCancel>
          <Button variant={variantOf(descriptor)} disabled={pending} onClick={confirm}>
            {pending && <Spinner data-icon="inline-start" aria-hidden />}
            {confirmation.confirmLabel ?? descriptor.label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const WIDTHS = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-xl',
  '2xl': 'sm:max-w-2xl',
} as const;

/**
 * A stand-in resource for the field renderer: its `input`/`update` are the action's form (labels,
 * nullability, enum options and defaults come from it). `belongsTo` fields are not allowed in
 * action forms (WP2.0), so nothing else of the resource is read.
 */
function formResource(resource: AnyResource, definition: AnyActionDefinition): AnyResource {
  const form = definition.form as AnyResource['input'];
  const schema = (definition.fields ?? []) as unknown as AnyResource['form']['schema'];
  return {
    ...resource,
    input: form,
    update: form,
    form: { fields: flattenSchema(schema) as AnyResource['form']['fields'], schema },
  } as AnyResource;
}

function ActionFormDialog({
  resource,
  request,
  definition,
  onRun,
  onClose,
  finalFocus,
}: {
  resource: AnyResource;
  request: ActionRequest;
  definition: AnyActionDefinition;
  onRun: (data: Readonly<Record<string, unknown>>) => Promise<unknown>;
  onClose: () => void;
  finalFocus: FinalFocus;
}) {
  const { descriptor, target } = request;
  const virtual = useMemo(() => formResource(resource, definition), [resource, definition]);
  const nodes = virtual.form.schema;
  const passwords = useMemo(
    () => passwordPlan(virtual.form.fields, nodes, definition.form as AnyResource['input']),
    [virtual, nodes, definition.form],
  );
  const fieldNames = useMemo(
    () =>
      withConfirmationKeys(
        virtual.form.fields.map((field) => field.name),
        passwords,
      ),
    [virtual, passwords],
  );
  const record = target.kind === 'row' ? (target.record as AnyValues | undefined) : undefined;
  const abilities = useAbilities().forResource(resource.name);
  const can = useMemo(
    () => optimisticChecker(abilities, getRecordAbilities(record)),
    [abilities, record],
  );

  const defaultValues = useMemo<FormValues>(() => {
    const values = createDefaultValues(virtual);
    if (typeof definition.fillForm !== 'function') return values;
    try {
      const filled = definition.fillForm({ record, can });
      for (const name of fieldNames) {
        if (filled && Object.hasOwn(filled, name)) values[name] = (filled as FormValues)[name];
      }
    } catch {
      // `fillForm` is UI only: a throwing one leaves the defaults.
    }
    // Passwords and their confirmations are never prefilled (§19.2), not even by `fillForm`.
    return { ...values, ...emptyPasswordValues(passwords) };
  }, [virtual, definition, record, can, fieldNames, passwords]);

  // The same rule-aware resolver as `ResourceForm` (WP2.4 review F3): a stale invalid value in a
  // hidden or disabled field never blocks the submit; `Required` and `Invalid option` like the server.
  // Empty passwords are not sent; confirmations are checked, and sent only when the action's form
  // declares them (the server checks them too, docs/protocol.md §19.2).
  const rulesRef = useRef<FormRulesSnapshot>({ record, can });
  rulesRef.current = { record, can };
  const resolver = useMemo<Resolver<FormValues>>(
    () =>
      createFormRulesResolver({
        nodes: nodes as FormRuleNodes,
        operation: 'action',
        schema: definition.form as ObjectSchema,
        defaultsSchema: definition.form as ObjectSchema,
        read: () => rulesRef.current,
        passwords,
      }),
    [nodes, definition.form, passwords],
  );
  const form = useForm<FormValues>({ resolver, defaultValues });
  const {
    control,
    handleSubmit,
    setError,
    setFocus,
    trigger,
    getFieldState,
    formState: { isSubmitting, errors },
  } = form;
  const watched = useWatch({ control });
  const live = useMemo(() => ({ ...defaultValues, ...watched }), [defaultValues, watched]);
  const state = useMemo(
    () =>
      resolveClientFormState(nodes as FormRuleNodes, {
        operation: 'action',
        values: live,
        record,
        schema: definition.form,
        can,
      }),
    [nodes, live, record, definition.form, can],
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  const [open, setOpen] = useState(true);
  const [formErrors, setFormErrors] = useState<readonly string[]>([]);
  const [reveal, setReveal] = useState<{ readonly id: string; readonly seq: number } | null>(null);
  const revealSeq = useRef(0);
  const bannerRef = useRef<HTMLDivElement>(null);
  const wizardRef = useRef<SchemaWizardController | null>(null);
  const wizard = isWizardSchema(nodes);

  const revealField = useCallback(
    (name: string) => {
      revealSeq.current += 1;
      setReveal({ id: name, seq: revealSeq.current });
      // After the reveal renders the field (tab, collapsed section, wizard step).
      queueMicrotask(() => setFocus(name));
    },
    [setFocus],
  );

  const applyServerErrors = (errorsByField: FieldErrors) => {
    const { data, request: requestErrors } = splitActionErrors(errorsByField);
    const banner: string[] = [];
    let first: string | null = null;
    for (const [key, messages] of Object.entries(data)) {
      const name = fieldNames.includes(key) ? key : key.split('.')[0];
      if (name !== undefined && fieldNames.includes(name)) {
        setError(name, { type: 'server', message: messages.join(' ') });
        first ??= name;
      } else {
        banner.push(...messages);
      }
    }
    for (const messages of Object.values(requestErrors)) banner.push(...messages);
    setFormErrors(banner);
    if (first !== null) revealField(first);
    else if (banner.length > 0) queueMicrotask(() => bannerRef.current?.focus());
  };

  const onSubmit = handleSubmit(
    async (values) => {
      setFormErrors([]);
      // `values` passed the rules resolver: only writable fields are sent (the server drops the
      // others anyway, §14.2).
      const data: Record<string, unknown> = {};
      for (const field of stateRef.current.fields) {
        if (field.writable && Object.hasOwn(values, field.name)) {
          data[field.name] = values[field.name];
        }
      }
      // A server-checked confirmation goes with its password (the resolver kept it only then).
      for (const { field, key, server } of passwords.confirmations) {
        if (server && Object.hasOwn(data, field) && Object.hasOwn(values, key)) {
          data[key] = values[key];
        }
      }
      try {
        await onRun(data);
        setOpen(false);
      } catch (error) {
        if (isFilaHttpError(error) && error.statusCode === 422 && error.errors) {
          applyServerErrors(error.errors);
        } else {
          setFormErrors([actionErrorMessage(resource, error)]);
          queueMicrotask(() => bannerRef.current?.focus());
        }
      }
    },
    (invalid) => {
      const first = fieldNames.find((name) => Boolean(invalid[name]));
      if (first) revealField(first);
    },
  );

  const validateStep = useCallback(
    async (leaves: readonly FormField[]): Promise<boolean> => {
      const active = leaves.filter((leaf) => {
        const field = stateRef.current.byName.get(leaf.name);
        return field ? field.writable : true;
      });
      const names = withConfirmationKeys(
        active.map((leaf) => leaf.name),
        passwords,
      );
      if (names.length === 0) return true;
      // The resolver checks zod, `Required` and `Invalid option` of the step's writable fields.
      if (!(await trigger(names))) {
        const target = names.find((name) => Boolean(getFieldState(name).error));
        if (target) revealField(target);
        return false;
      }
      return true;
    },
    [getFieldState, passwords, revealField, trigger],
  );

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.stopPropagation();
    const controller = wizardRef.current;
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
    if (
      wizard &&
      controller &&
      !controller.isLastStep() &&
      (submitter === null || submitter.hasAttribute('data-wizard-next'))
    ) {
      event.preventDefault();
      void controller.next();
      return;
    }
    void onSubmit(event);
  };

  const errorLeafIds = useMemo(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(errors)) if (errors[key]) ids.add(key);
    return ids;
  }, [errors]);

  const modal = definition.modal ?? {};
  const confirmation = descriptor.confirmation;
  const title = modal.heading ?? confirmation?.title ?? descriptor.label;
  const description =
    modal.description ?? confirmation?.description ?? targetText(resource, target);
  const submitLabel = modal.submitLabel ?? confirmation?.confirmLabel ?? descriptor.label;
  const cancelLabel = modal.cancelLabel ?? confirmation?.cancelLabel ?? 'Cancel';
  const formId = `fila-action-${descriptor.name}`;

  const submitButton = (
    <Button type="submit" form={formId} variant={variantOf(descriptor)} disabled={isSubmitting}>
      {isSubmitting && <Spinner data-icon="inline-start" aria-hidden />}
      {submitLabel}
    </Button>
  );
  const cancelButton = (
    <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => setOpen(false)}>
      {cancelLabel}
    </Button>
  );

  useEffect(() => {
    if (!open) setFormErrors([]);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !isSubmitting && setOpen(false)}
      onOpenChangeComplete={(next) => !next && onClose()}
    >
      <DialogContent
        finalFocus={finalFocus}
        className={cn('max-h-[calc(100dvh-2rem)] overflow-y-auto', WIDTHS[modal.width ?? 'lg'])}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form
          id={formId}
          noValidate
          method="post"
          aria-label={title}
          onSubmit={handleFormSubmit}
          className="flex flex-col gap-4"
        >
          {formErrors.length > 0 && (
            <div
              ref={bannerRef}
              tabIndex={-1}
              role="alert"
              data-slot="form-errors"
              className="flex items-start gap-2.5 rounded-fila-lg border border-fila-destructive/40 bg-fila-destructive/5 p-3 text-fila-destructive text-sm outline-none focus-visible:ring-3 focus-visible:ring-fila-destructive/30"
            >
              <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <div className="flex flex-col gap-1">
                {formErrors.map((message, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: messages may repeat.
                  <p key={`${index}-${message}`}>{message}</p>
                ))}
              </div>
            </div>
          )}
          <SchemaRenderer
            nodes={nodes}
            isNodeVisible={formNodeVisibility(state)}
            getLeafKey={(field) => field.name}
            getLeafId={(field) => field.name}
            errorLeafIds={errorLeafIds}
            revealLeaf={reveal}
            keepMounted
            wizard={
              wizard
                ? {
                    validateStep,
                    submitAction: submitButton,
                    cancelAction: cancelButton,
                    controllerRef: wizardRef,
                    nextSubmits: true,
                  }
                : undefined
            }
            renderLeaf={(field) =>
              state.byName.get(field.name)?.visible !== false && (
                <FormFieldRenderer
                  resource={virtual}
                  field={field}
                  control={control}
                  action="create"
                  disabled={isSubmitting}
                  fieldState={state.byName.get(field.name)}
                />
              )
            }
          />
        </form>
        {!wizard && (
          <DialogFooter>
            {cancelButton}
            {submitButton}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
