'use client';

import { cn } from 'cn';
import { CalendarIcon } from 'lucide-react';
import * as React from 'react';
import type { DateRange, Locale } from 'react-day-picker';
import { Button } from './button.tsx';
import { Calendar } from './calendar.tsx';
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
  /** date-fns locale for the calendar and the default formatting (`locale.code` → `Intl`). */
  locale?: Locale;
  className?: string;
  /** Alignment of the popup relative to the trigger. */
  align?: 'start' | 'center' | 'end';
}

export interface DatePickerProps extends DatePickerBaseProps {
  /** Controlled value. `null` means "controlled, empty"; `undefined` leaves it uncontrolled. */
  value?: Date | null;
  defaultValue?: Date;
  onValueChange?: (date: Date | undefined) => void;
  /** Defaults to `Intl.DateTimeFormat(locale?.code, { dateStyle: 'medium' })`. */
  formatDate?: (date: Date) => string;
  /** Extra props for the single-mode `<Calendar>` (e.g. `disabled`, `startMonth`, `captionLayout`). */
  calendarProps?: Omit<
    Extract<CalendarProps, { mode: 'single' }>,
    'mode' | 'selected' | 'onSelect' | 'locale'
  >;
}

export interface DateRangePickerProps extends DatePickerBaseProps {
  value?: DateRange | null;
  defaultValue?: DateRange;
  onValueChange?: (range: DateRange | undefined) => void;
  /** Formats each end of the range. Same default as `DatePicker`. */
  formatDate?: (date: Date) => string;
  /** Months shown side by side (default 2; the popup scrolls on narrow screens). */
  numberOfMonths?: number;
  calendarProps?: Omit<
    Extract<CalendarProps, { mode: 'range' }>,
    'mode' | 'selected' | 'onSelect' | 'locale' | 'numberOfMonths'
  >;
}

function useControllableState<T>(
  value: T | null | undefined,
  defaultValue: T | undefined,
  onChange: ((value: T | undefined) => void) | undefined,
) {
  const [inner, setInner] = React.useState<T | undefined>(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? (value ?? undefined) : inner;
  const setValue = React.useCallback(
    (next: T | undefined) => {
      if (!controlled) setInner(next);
      onChange?.(next);
    },
    [controlled, onChange],
  );
  return [current, setValue] as const;
}

function defaultFormatter(locale: Locale | undefined) {
  const format = new Intl.DateTimeFormat(locale?.code, { dateStyle: 'medium' });
  return (date: Date) => format.format(date);
}

function PickerTrigger({
  id,
  disabled,
  className,
  empty,
  children,
  ...aria
}: Pick<
  DatePickerBaseProps,
  'id' | 'disabled' | 'className' | 'aria-invalid' | 'aria-label' | 'aria-describedby'
> & { empty: boolean; children: React.ReactNode }) {
  return (
    <PopoverTrigger
      render={
        <Button
          id={id}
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

/** Single date input: an outline button that opens a `Calendar` in a popover. */
export function DatePicker({
  value,
  defaultValue,
  onValueChange,
  placeholder = 'Pick a date',
  formatDate,
  locale,
  align = 'start',
  calendarProps,
  ...triggerProps
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const [date, setDate] = useControllableState(value, defaultValue, onValueChange);
  const format = formatDate ?? defaultFormatter(locale);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PickerTrigger empty={!date} {...triggerProps}>
        {date ? format(date) : placeholder}
      </PickerTrigger>
      <PopoverContent className="w-auto p-0" align={align}>
        <Calendar
          {...calendarProps}
          mode="single"
          locale={locale}
          selected={date}
          defaultMonth={date}
          onSelect={(next) => {
            setDate(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Date range input (e.g. a "created between" filter). The popup stays open until closed. */
export function DateRangePicker({
  value,
  defaultValue,
  onValueChange,
  placeholder = 'Pick a date range',
  formatDate,
  locale,
  align = 'start',
  numberOfMonths = 2,
  calendarProps,
  ...triggerProps
}: DateRangePickerProps) {
  const [range, setRange] = useControllableState(value, defaultValue, onValueChange);
  const format = formatDate ?? defaultFormatter(locale);
  const label = range?.from
    ? range.to
      ? `${format(range.from)} – ${format(range.to)}`
      : format(range.from)
    : placeholder;

  return (
    <Popover>
      <PickerTrigger empty={!range?.from} {...triggerProps}>
        {label}
      </PickerTrigger>
      <PopoverContent className="w-auto max-w-[calc(100vw-2rem)] overflow-x-auto p-0" align={align}>
        <Calendar
          {...calendarProps}
          mode="range"
          locale={locale}
          numberOfMonths={numberOfMonths}
          selected={range}
          defaultMonth={range?.from}
          onSelect={setRange}
        />
      </PopoverContent>
    </Popover>
  );
}
