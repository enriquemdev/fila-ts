'use client';

import {
  type AnyResource,
  confirmationKey,
  type FieldState,
  type FormField,
  type PasswordField,
  type RecordId,
  type RelationOption,
  type SelectOption,
} from '@fila-ts/core';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { type Control, Controller } from 'react-hook-form';
import { isDateOnly } from '../ui/date-only.ts';
import { DatePicker } from '../ui/date-picker.tsx';
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '../ui/field.tsx';
import { Input } from '../ui/input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { Switch } from '../ui/switch.tsx';
import { Textarea } from '../ui/textarea.tsx';
import { BelongsToFieldControl } from './belongs-to-field.tsx';
import { FileFieldControl } from './file-field.tsx';
import {
  type FormValues,
  fromDateTimeLocalInput,
  resolveFieldMeta,
  resolveSelectOptions,
  toDateTimeLocalInput,
} from './form-values.ts';
import { PasswordInput } from './password-input.tsx';

const EMPTY_SELECT_SENTINEL = '__fila_empty__';

export interface FormFieldRendererProps {
  resource: AnyResource;
  field: FormField;
  control: Control<FormValues>;
  action: 'create' | 'edit';
  /** Current record id on `edit` (forwarded to `file` upload controls as `?id=`). */
  recordId?: RecordId;
  /** Embedded relation option for `belongsTo` initial label before `?ids=` finishes. */
  initialRelationOption?: RelationOption | null;
  disabled?: boolean;
  /** Fixed-point evaluated state from `@fila-ts/core`'s `resolveFormState` (WP2.3). */
  fieldState?: FieldState;
  /**
   * Called after the user changes the value (not after a programmatic `set`), with the new and the
   * previous value: runs the field's `afterStateUpdated` (WP2.4).
   */
  onStateUpdated?: (field: FormField, state: unknown, old: unknown) => void;
}

/**
 * Renders one `@fila-ts/core` `FormField` bound to react-hook-form via `Controller`, with label,
 * helper text, validation error, `aria-invalid`, and `aria-describedby`.
 */
export function FormFieldRenderer({
  resource,
  field,
  control,
  action,
  recordId,
  initialRelationOption = null,
  disabled: formDisabled = false,
  fieldState: resolvedState,
  onStateUpdated,
}: FormFieldRendererProps) {
  const inputId = useId();
  const descriptionId = useId();
  const errorId = useId();

  if (resolvedState && !resolvedState.visible) {
    return null;
  }

  const meta = resolveFieldMeta(resource, field);
  const disabled = Boolean(
    formDisabled ||
      (resolvedState ? resolvedState.disabled : field.disabled === true) ||
      (action === 'edit' && !meta.updatable),
  );
  const selectOptions =
    field.type === 'select' ? resolveSelectOptions(resource, field, resolvedState) : undefined;
  // `required` from the rules (a writable field only): announced and marked in the label.
  const required = resolvedState?.required === true && resolvedState.writable && !disabled;
  const label = required ? (
    <>
      {meta.label}
      <span aria-hidden className="text-fila-destructive">
        *
      </span>
    </>
  ) : (
    meta.label
  );

  const main = (
    <Controller
      name={field.name}
      control={control}
      render={({ field: controlled, fieldState }) => {
        const rhf = {
          ...controlled,
          onChange: (next: unknown) => {
            const old = controlled.value;
            controlled.onChange(next);
            onStateUpdated?.(field, next, old);
          },
        };
        const error = fieldState.error;
        const invalid = Boolean(error);
        const describedBy =
          [field.helperText ? descriptionId : null, invalid ? errorId : null]
            .filter(Boolean)
            .join(' ') || undefined;

        if (field.type === 'toggle') {
          return (
            <Field
              orientation="horizontal"
              data-invalid={invalid || undefined}
              data-disabled={disabled || undefined}
            >
              <Switch
                id={inputId}
                name={rhf.name}
                ref={rhf.ref}
                checked={Boolean(rhf.value)}
                onCheckedChange={(checked) => rhf.onChange(checked)}
                onBlur={rhf.onBlur}
                disabled={disabled}
                aria-invalid={invalid || undefined}
                aria-describedby={describedBy}
              />
              <FieldContent>
                <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
                {field.helperText && (
                  <FieldDescription id={descriptionId}>{field.helperText}</FieldDescription>
                )}
                <FieldError id={errorId} errors={[error]} />
              </FieldContent>
            </Field>
          );
        }

        return (
          <Field data-invalid={invalid || undefined} data-disabled={disabled || undefined}>
            <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
            {renderControl({
              resource,
              field,
              meta,
              inputId,
              recordId,
              disabled,
              invalid,
              required,
              describedBy,
              rhf,
              initialRelationOption,
              selectOptions,
            })}
            {field.helperText && (
              <FieldDescription id={descriptionId}>{field.helperText}</FieldDescription>
            )}
            <FieldError id={errorId} errors={[error]} />
          </Field>
        );
      }}
    />
  );

  if (field.type === 'password' && field.confirm) {
    return (
      <>
        {main}
        <PasswordConfirmationField
          field={field}
          control={control}
          fieldLabel={meta.label}
          disabled={disabled}
          required={required}
        />
      </>
    );
  }
  return main;
}

/**
 * The "repeat the password" input of `confirm` (docs/protocol.md §19.2): its own form value under
 * the confirmation key, checked on submit (`preparePasswordValues`), never prefilled.
 */
function PasswordConfirmationField({
  field,
  control,
  fieldLabel: passwordLabel,
  disabled,
  required,
}: {
  field: PasswordField;
  control: Control<FormValues>;
  fieldLabel: string;
  disabled: boolean;
  required: boolean;
}) {
  const inputId = useId();
  const errorId = useId();
  const key = confirmationKey(field) ?? `${field.name}Confirmation`;
  const label =
    (typeof field.confirm === 'object' ? field.confirm.label : undefined) ??
    `Confirm ${passwordLabel.toLowerCase()}`;
  return (
    <Controller
      name={key}
      control={control}
      render={({ field: controlled, fieldState }) => {
        const invalid = Boolean(fieldState.error);
        return (
          <Field data-invalid={invalid || undefined} data-disabled={disabled || undefined}>
            <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
            <PasswordInput
              id={inputId}
              name={controlled.name}
              inputRef={controlled.ref}
              value={controlled.value}
              onChange={controlled.onChange}
              onBlur={controlled.onBlur}
              autoComplete="new-password"
              revealable={field.revealable !== false}
              revealLabel={`Show ${label.toLowerCase()}`}
              disabled={disabled}
              invalid={invalid}
              required={required}
              describedBy={invalid ? errorId : undefined}
            />
            <FieldError id={errorId} errors={[fieldState.error]} />
          </Field>
        );
      }}
    />
  );
}

interface RenderControlArgs {
  resource: AnyResource;
  field: FormField;
  meta: ReturnType<typeof resolveFieldMeta>;
  inputId: string;
  recordId: RecordId | undefined;
  disabled: boolean;
  invalid: boolean;
  required: boolean;
  describedBy: string | undefined;
  rhf: {
    name: string;
    value: unknown;
    onChange: (value: unknown) => void;
    onBlur: () => void;
    ref: React.Ref<never>;
  };
  initialRelationOption: RelationOption | null;
  selectOptions: readonly SelectOption[] | undefined;
}

function renderControl({
  resource,
  field,
  meta,
  inputId,
  recordId,
  disabled,
  invalid,
  required,
  describedBy,
  rhf,
  initialRelationOption,
  selectOptions,
}: RenderControlArgs) {
  const ariaRequired = required || undefined;
  switch (field.type) {
    case 'text':
    case 'email':
      return (
        <Input
          id={inputId}
          name={rhf.name}
          ref={rhf.ref}
          type={field.type}
          autoComplete={field.autoComplete}
          placeholder={field.placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-required={ariaRequired}
          aria-describedby={describedBy}
          value={typeof rhf.value === 'string' ? rhf.value : ''}
          onBlur={rhf.onBlur}
          onChange={(event) => {
            const raw = event.target.value;
            rhf.onChange(raw === '' && meta.info.nullable ? null : raw);
          }}
        />
      );

    case 'textarea':
      return (
        <Textarea
          id={inputId}
          name={rhf.name}
          ref={rhf.ref}
          rows={field.rows}
          placeholder={field.placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-required={ariaRequired}
          aria-describedby={describedBy}
          value={typeof rhf.value === 'string' ? rhf.value : ''}
          onBlur={rhf.onBlur}
          onChange={(event) => {
            const raw = event.target.value;
            rhf.onChange(raw === '' && meta.info.nullable ? null : raw);
          }}
        />
      );

    case 'number': {
      // `decimalString()` stays a canonical string (no JS float rounding, docs/protocol.md §5.1).
      if (meta.info.numberKind === 'decimal') {
        return (
          <Input
            id={inputId}
            name={rhf.name}
            ref={rhf.ref}
            type="text"
            inputMode="decimal"
            placeholder={field.placeholder}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            aria-required={ariaRequired}
            aria-describedby={describedBy}
            value={
              typeof rhf.value === 'string'
                ? rhf.value
                : typeof rhf.value === 'number'
                  ? String(rhf.value)
                  : ''
            }
            onBlur={rhf.onBlur}
            onChange={(event) => {
              const raw = event.target.value;
              rhf.onChange(raw === '' && meta.info.nullable ? null : raw);
            }}
          />
        );
      }
      const isInt = meta.info.numberKind === 'int' || meta.info.numberKind === 'bigint';
      return (
        <NumericInput
          id={inputId}
          name={rhf.name}
          inputRef={rhf.ref}
          isInt={isInt}
          placeholder={field.placeholder}
          disabled={disabled}
          invalid={invalid}
          required={required}
          describedBy={describedBy}
          value={rhf.value}
          onChange={rhf.onChange}
          onBlur={rhf.onBlur}
        />
      );
    }

    case 'select': {
      const options = selectOptions ?? [];
      const items = meta.info.nullable
        ? [{ value: EMPTY_SELECT_SENTINEL, label: field.placeholder ?? 'None' }, ...options]
        : options;
      const currentValue =
        rhf.value === null || rhf.value === undefined || rhf.value === ''
          ? meta.info.nullable
            ? EMPTY_SELECT_SENTINEL
            : null
          : rhf.value;

      return (
        <SelectFieldControl
          items={items}
          currentValue={currentValue}
          nullable={meta.info.nullable}
          placeholder={field.placeholder ?? `Select ${meta.label.toLowerCase()}`}
          inputId={inputId}
          triggerRef={rhf.ref}
          disabled={disabled}
          invalid={invalid}
          ariaRequired={ariaRequired}
          describedBy={describedBy}
          onChange={rhf.onChange}
          onBlur={rhf.onBlur}
        />
      );
    }

    case 'date':
      return (
        <DatePicker
          id={inputId}
          name={rhf.name}
          ref={rhf.ref}
          placeholder={field.placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          value={isDateOnly(rhf.value) ? rhf.value : null}
          onValueChange={(next) => rhf.onChange(next)}
          onBlur={rhf.onBlur}
        />
      );

    case 'datetime':
      return (
        <Input
          id={inputId}
          name={rhf.name}
          ref={rhf.ref}
          type="datetime-local"
          step="1"
          placeholder={field.placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-required={ariaRequired}
          aria-describedby={describedBy}
          value={toDateTimeLocalInput(rhf.value)}
          onBlur={rhf.onBlur}
          onChange={(event) => {
            const iso = fromDateTimeLocalInput(event.target.value);
            rhf.onChange(iso ?? (meta.info.nullable ? null : ''));
          }}
        />
      );

    case 'belongsTo':
      return (
        <BelongsToFieldControl
          resource={resource}
          field={field}
          id={inputId}
          inputRef={rhf.ref}
          value={
            typeof rhf.value === 'string' || typeof rhf.value === 'number'
              ? (rhf.value as RecordId)
              : null
          }
          onChange={(next) => rhf.onChange(next)}
          onBlur={rhf.onBlur}
          disabled={disabled}
          invalid={invalid}
          required={required}
          describedBy={describedBy}
          initialOption={initialRelationOption}
        />
      );

    case 'password':
      return (
        <PasswordInput
          id={inputId}
          name={rhf.name}
          inputRef={rhf.ref}
          value={rhf.value}
          onChange={(next) => rhf.onChange(next)}
          onBlur={rhf.onBlur}
          autoComplete={field.autoComplete ?? 'new-password'}
          revealable={field.revealable !== false}
          placeholder={field.placeholder}
          disabled={disabled}
          invalid={invalid}
          required={required}
          describedBy={describedBy}
        />
      );

    case 'file':
      return (
        <FileFieldControl
          resource={resource}
          field={field}
          id={inputId}
          name={rhf.name}
          inputRef={rhf.ref}
          recordId={recordId}
          nullable={meta.info.nullable}
          value={
            Array.isArray(rhf.value)
              ? (rhf.value as readonly string[])
              : typeof rhf.value === 'string'
                ? rhf.value
                : null
          }
          onChange={(next) => rhf.onChange(next)}
          onBlur={rhf.onBlur}
          disabled={disabled}
          invalid={invalid}
          required={required}
          describedBy={describedBy}
        />
      );

    default:
      return null;
  }
}

interface SelectFieldControlProps {
  items: readonly SelectOption[];
  currentValue: unknown;
  nullable: boolean;
  placeholder: string;
  inputId: string;
  triggerRef: React.Ref<HTMLButtonElement>;
  disabled: boolean;
  invalid: boolean;
  ariaRequired: true | undefined;
  describedBy: string | undefined;
  onChange: (value: unknown) => void;
  onBlur: () => void;
}

/**
 * Controlled `<Select>` that keeps an out-of-range value intact when dynamic `options` change.
 * Base UI's `SelectPositioner` resets an unmatched value on `onMapChange` (`reason: 'none'`,
 * synthetic `base-ui` event), which only fires if the popup has been mounted once and would
 * silently mutate the form value (and trigger `afterStateUpdated`) without user input. Cancelling
 * that synthetic reset keeps client validation (`Invalid option`) aligned with the server (§14.2).
 */
function SelectFieldControl({
  items,
  currentValue,
  nullable,
  placeholder,
  inputId,
  triggerRef,
  disabled,
  invalid,
  ariaRequired,
  describedBy,
  onChange,
  onBlur,
}: SelectFieldControlProps) {
  const [open, setOpen] = useState(false);
  const committingRef = useRef(true);
  committingRef.current = true;
  useLayoutEffect(() => {
    committingRef.current = false;
  });

  return (
    <Select
      items={items}
      value={currentValue}
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
      onValueChange={(next, details) => {
        // Base UI's `SelectPositioner.onMapChange` runs in a child layout effect (before
        // `SelectRoot` syncs the new `value`) and fires a synthetic `reason: 'none'` reset whenever
        // the mounted items no longer contain the previous value. Always cancel that synthetic
        // reset; real clicks use `item-press`, autofill carries a `change` event, and closed
        // typeahead runs outside render/commit while `!open`.
        if (
          details.reason === 'none' &&
          details.event.type === 'base-ui' &&
          (open || committingRef.current)
        ) {
          details.cancel();
          return;
        }
        if (next === EMPTY_SELECT_SENTINEL || next === null) {
          onChange(nullable ? null : '');
        } else {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        id={inputId}
        ref={triggerRef}
        className="w-full"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-required={ariaRequired}
        aria-describedby={describedBy}
        onBlur={onBlur}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((option) => (
          <SelectItem key={String(option.value)} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const NUMERIC_INPUT = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseNumericInput(raw: string): number | null | string {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!NUMERIC_INPUT.test(trimmed)) return raw;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return raw;
  return parsed === 0 ? 0 : parsed;
}

function formatNumericValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return value;
  return '';
}

interface NumericInputProps {
  id: string;
  name: string;
  inputRef: React.Ref<HTMLInputElement>;
  isInt: boolean;
  placeholder?: string;
  disabled: boolean;
  invalid: boolean;
  required?: boolean;
  describedBy: string | undefined;
  value: unknown;
  onChange: (value: unknown) => void;
  onBlur: () => void;
}

/**
 * Text input with numeric `inputMode` that preserves the user's exact keystrokes (`1.05`, `0.05`,
 * `2.50`, intermediate `-` or `1.`) instead of letting React rewrite `<input type="number">`
 * mid-typing, while keeping RHF's value parsed to a finite number (or `null` when empty, or the
 * raw invalid string so Zod rejects incomplete/non-numeric input even on nullable fields).
 */
function NumericInput({
  id,
  name,
  inputRef,
  isInt,
  placeholder,
  disabled,
  invalid,
  required = false,
  describedBy,
  value,
  onChange,
  onBlur,
}: NumericInputProps) {
  const [text, setText] = useState(() => formatNumericValue(value));
  const [prevValue, setPrevValue] = useState(value);

  if (!Object.is(value, prevValue)) {
    setPrevValue(value);
    const parsedText = parseNumericInput(text);
    const matchesCurrent =
      Object.is(parsedText, value) ||
      (parsedText === null && (value === null || value === undefined));
    if (!matchesCurrent) {
      setText(formatNumericValue(value));
    }
  }

  return (
    <Input
      id={id}
      name={name}
      ref={inputRef}
      type="text"
      inputMode={isInt ? 'numeric' : 'decimal'}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-required={required || undefined}
      aria-describedby={describedBy}
      value={text}
      onBlur={onBlur}
      onChange={(event) => {
        const raw = event.target.value;
        setText(raw);
        onChange(parseNumericInput(raw));
      }}
    />
  );
}
