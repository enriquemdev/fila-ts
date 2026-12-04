'use client';

// fila-ts: not in the shadcn registry (its "Date Picker" is a docs example). Values are date-only
// strings (`YYYY-MM-DD`, whole UTC days like core's `protocolDate()`), not local-midnight `Date`s,
// so the day picked is the day saved and shown in any timezone (WP1.4 review I6).

import { MAX_DATE, MIN_DATE } from '@fila-ts/core';
import { cn } from 'cn';
import { CalendarIcon } from 'lucide-react';
import * as React from 'react';
import type { DateRange, Locale, Matcher } from 'react-day-picker';
import { Button } from './button.tsx';
import { Calendar } from './calendar.tsx';
import {
  clampDateOnly,
  createDateOnlyFormatter,
  type DateOnly,
  type DateOnlyRange,
  fromDateOnly,
  isDateOnly,
  toDateOnly,
} from './date-only.ts';
import { Popover, PopoverContent, PopoverTrigger } from './popover.tsx';

type CalendarProps = React.ComponentProps<typeof Calendar>;

interface DatePickerBaseProps {
  /** Text shown while nothing is selected. */
  placeholder?: string;
  disabled?: boolean;
  /** Forwarded to the trigger button (pair it with a `<Label htmlFor>` / `<FieldLabel htmlFor>`). */
  id?: string;
  'aria-invalid'?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
  /** Ref to the trigger button (react-hook-form's `field.ref`, so `setFocus()` reaches it). */
  ref?: React.Ref<HTMLButtonElement>;
  /** Called when the trigger loses focus (react-hook-form's `field.onBlur`, for `onTouched`). */
  onBlur?: React.FocusEventHandler<HTMLButtonElement>;
  /**
   * date-fns locale for the calendar and the default label (`locale.code` → `Intl`). Without it
   * both are `en-US`: the label never uses the runtime's locale, so SSR and hydration agree.
   */
  locale?: Locale;
  /** Earliest selectable day (`YYYY-MM-DD`). Defaults to, and is clamped to, core's `MIN_DATE`. */
  minDate?: DateOnly;
  /** Latest selectable day (`YYYY-MM-DD`). Defaults to, and is clamped to, core's `MAX_DATE`. */
  maxDate?: DateOnly;
  className?: string;
  /** Alignment of the popup relative to the trigger. */
  align?: 'start' | 'center' | 'end';
}

export interface DatePickerProps extends DatePickerBaseProps {
  /**
   * Controlled value, `YYYY-MM-DD`. `null` means "controlled, empty"; `undefined` leaves it
   * uncontrolled. An invalid or out-of-range string shows as empty.
   */
  value?: DateOnly | null;
  defaultValue?: DateOnly | null;
  /** The picked day as `YYYY-MM-DD`, or `null` when the user clears it. */
  onValueChange?: (value: DateOnly | null) => void;
  /** Renders `<input type="hidden" name={name} value="YYYY-MM-DD">` for native form posts. */
  name?: string;
  /** Formats the label. Defaults to `Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })`. */
  formatDate?: (value: DateOnly) => string;
  /** Extra props for the single-mode `<Calendar>` (e.g. `disabled`, `captionLayout`). */
  calendarProps?: Omit<
    Extract<CalendarProps, { mode: 'single' }>,
    'mode' | 'selected' | 'onSelect' | 'locale'
  >;
}

export interface DateRangePickerProps extends DatePickerBaseProps {
  /** Controlled value (`{ from, to? }` as `YYYY-MM-DD`); `null` = controlled, empty. */
  value?: DateOnlyRange | null;
  defaultValue?: DateOnlyRange | null;
  /** `{ from, to }` once both ends are picked, `{ from }` after the first click, `null` when cleared. */
  onValueChange?: (range: DateOnlyRange | null) => void;
  /** Formats each end of the range. Same default as `DatePicker`. */
  formatDate?: (value: DateOnly) => string;
  /** Months shown side by side (default 2; the popup scrolls on narrow screens). */
  numberOfMonths?: number;
  calendarProps?: Omit<
    Extract<CalendarProps, { mode: 'range' }>,
    'mode' | 'selected' | 'onSelect' | 'locale' | 'numberOfMonths'
  >;
}

function useControllableState<T>(
  value: T | null | undefined,
  defaultValue: T | null | undefined,
  onChange: ((value: T | null) => void) | undefined,
) {
  const [inner, setInner] = React.useState<T | null>(defaultValue ?? null);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const setValue = React.useCallback(
    (next: T | null) => {
      if (!controlled) setInner(next);
      onChange?.(next);
    },
    [controlled, onChange],
  );
  return [current, setValue] as const;
}

function useFormatter(
  formatDate: ((value: DateOnly) => string) | undefined,
  locale: Locale | undefined,
) {
  const code = locale?.code;
  // Memoized: building an Intl.DateTimeFormat on every render is not free (review I6).
  const fallback = React.useMemo(() => createDateOnlyFormatter(code), [code]);
  return formatDate ?? fallback;
}

/** Days outside `[minDate, maxDate]` are disabled, merged with the caller's own `disabled`. */
function useBounds(
  minDate: DateOnly | undefined,
  maxDate: DateOnly | undefined,
  disabled: Matcher | Matcher[] | undefined,
) {
  const min = clampDateOnly(minDate, MIN_DATE);
  const max = clampDateOnly(maxDate, MAX_DATE);
  return React.useMemo(() => {
    const before = fromDateOnly(min) as Date;
    const after = fromDateOnly(max) as Date;
    const own = disabled === undefined ? [] : Array.isArray(disabled) ? disabled : [disabled];
    return {
      disabled: [{ before }, { after }, ...own],
      // Navigation stops at explicit bounds only: the protocol's 0001–9999 would make the
      // `dropdown` caption list ten thousand years.
      startMonth: minDate === undefined ? undefined : before,
      endMonth: maxDate === undefined ? undefined : after,
      inRange: (value: DateOnly) => value >= min && value <= max,
    };
  }, [min, max, minDate, maxDate, disabled]);
}

function PickerTrigger({
  id,
  disabled,
  className,
  empty,
  children,
  ref,
  onBlur,
  ...aria
}: Pick<
  DatePickerBaseProps,
  | 'id'
  | 'disabled'
  | 'className'
  | 'aria-invalid'
  | 'aria-label'
  | 'aria-describedby'
  | 'ref'
  | 'onBlur'
> & { empty: boolean; children: React.ReactNode }) {
  return (
    <PopoverTrigger
      render={
        <Button
          id={id}
          ref={ref}
          onBlur={onBlur}
          variant="outline"
          disabled={disabled}
          data-empty={empty || undefined}
          className={cn(
            'w-full justify-start px-2.5 text-left font-normal data-empty:text-muted-foreground',
            className,
          )}
          {...aria}
        />
      }
    >
      <CalendarIcon data-icon="inline-start" />
      <span className="truncate">{children}</span>
    </PopoverTrigger>
  );
}

/** Single date input (`YYYY-MM-DD`): an outline button that opens a `Calendar` in a popover. */
export function DatePicker({
  value,
  defaultValue,
  onValueChange,
  placeholder = 'Pick a date',
  formatDate,
  locale,
  minDate,
  maxDate,
  name,
  align = 'start',
  calendarProps,
  ...triggerProps
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const [raw, setValue] = useControllableState(value, defaultValue, onValueChange);
  const current = isDateOnly(raw) ? raw : null;
  const selected = React.useMemo(() => fromDateOnly(current), [current]);
  const format = useFormatter(formatDate, locale);
  const bounds = useBounds(minDate, maxDate, calendarProps?.disabled);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PickerTrigger empty={!current} {...triggerProps}>
        {current ? format(current) : placeholder}
      </PickerTrigger>
      {name !== undefined && <input type="hidden" name={name} value={current ?? ''} />}
      <PopoverContent className="w-auto p-0" align={align}>
        <Calendar
          startMonth={bounds.startMonth}
          endMonth={bounds.endMonth}
          {...calendarProps}
          disabled={bounds.disabled}
          mode="single"
          locale={locale}
          selected={selected}
          defaultMonth={selected ?? calendarProps?.defaultMonth}
          onSelect={(next) => {
            const day = next ? toDateOnly(next) : null;
            if (day !== null && !bounds.inRange(day)) return;
            setValue(day);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function toRange(range: DateOnlyRange | null | undefined): DateRange | undefined {
  const from = fromDateOnly(range?.from);
  if (!from) return undefined;
  return { from, to: fromDateOnly(range?.to) };
}

/** Date range input (e.g. a "created between" filter). The popup stays open until closed. */
export function DateRangePicker({
  value,
  defaultValue,
  onValueChange,
  placeholder = 'Pick a date range',
  formatDate,
  locale,
  minDate,
  maxDate,
  align = 'start',
  numberOfMonths = 2,
  calendarProps,
  ...triggerProps
}: DateRangePickerProps) {
  const [range, setRange] = useControllableState(value, defaultValue, onValueChange);
  const selected = React.useMemo(() => toRange(range), [range]);
  const format = useFormatter(formatDate, locale);
  const bounds = useBounds(minDate, maxDate, calendarProps?.disabled);
  // Labels come from the validated `selected` (not the raw strings), so invalid input shows empty.
  const from = selected?.from ? toDateOnly(selected.from) : undefined;
  const to = selected?.to ? toDateOnly(selected.to) : undefined;
  const label = from ? (to ? `${format(from)} – ${format(to)}` : format(from)) : placeholder;

  return (
    <Popover>
      <PickerTrigger empty={!from} {...triggerProps}>
        {label}
      </PickerTrigger>
      <PopoverContent className="w-auto max-w-[calc(100vw-2rem)] overflow-x-auto p-0" align={align}>
        <Calendar
          startMonth={bounds.startMonth}
          endMonth={bounds.endMonth}
          {...calendarProps}
          disabled={bounds.disabled}
          mode="range"
          locale={locale}
          numberOfMonths={numberOfMonths}
          selected={selected}
          defaultMonth={selected?.from ?? calendarProps?.defaultMonth}
          onSelect={(next) => {
            if (!next?.from) {
              setRange(null);
              return;
            }
            const nextFrom = toDateOnly(next.from);
            const nextTo = next.to ? toDateOnly(next.to) : undefined;
            setRange(nextTo === undefined ? { from: nextFrom } : { from: nextFrom, to: nextTo });
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
