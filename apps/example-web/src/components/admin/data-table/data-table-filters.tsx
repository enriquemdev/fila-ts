'use client';

import type { Column } from '@tanstack/react-table';
import { endOfDay, format, startOfDay } from 'date-fns';
import { ListFilterIcon, XIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';

/**
 * Column filters (port of refine-ui's DataTableFilter* to Base UI). They write the TanStack column
 * filter; `@refinedev/react-table` turns it into a Refine `CrudFilter` using the column's
 * `meta.filterOperator` (e.g. `contains`, `between`).
 */

interface FilterPopoverProps {
  label: string;
  active: boolean;
  children: (close: () => void) => ReactNode;
}

function FilterPopover({ label, active, children }: FilterPopoverProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            data-active={active || undefined}
            className={active ? 'text-primary' : 'text-muted-foreground'}
          />
        }
      >
        <ListFilterIcon />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto">
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

function FilterActions({
  onClear,
  onApply,
  canApply = true,
}: {
  onClear: () => void;
  onApply: () => void;
  canApply?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button variant="ghost" size="sm" onClick={onClear}>
        <XIcon />
        Clear
      </Button>
      <Button size="sm" onClick={onApply} disabled={!canApply}>
        Apply
      </Button>
    </div>
  );
}

export function DataTableTextFilter<TData>({
  column,
  title,
}: {
  column: Column<TData>;
  title: string;
}) {
  const current = column.getFilterValue();
  const active = typeof current === 'string' && current !== '';
  const inputId = useId();

  return (
    <FilterPopover label={`Filter by ${title}`} active={active}>
      {(close) => (
        <TextFilterForm
          inputId={inputId}
          title={title}
          initial={active ? current : ''}
          onApply={(value) => {
            column.setFilterValue(value.trim() || undefined);
            close();
          }}
          onClear={() => {
            column.setFilterValue(undefined);
            close();
          }}
        />
      )}
    </FilterPopover>
  );
}

function TextFilterForm({
  inputId,
  title,
  initial,
  onApply,
  onClear,
}: {
  inputId: string;
  title: string;
  initial: string;
  onApply: (value: string) => void;
  onClear: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="flex w-64 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply(value);
      }}
    >
      <label htmlFor={inputId} className="font-medium text-sm">
        {title} contains
      </label>
      <Input
        id={inputId}
        value={value}
        autoFocus
        placeholder={`Filter by ${title.toLowerCase()}…`}
        onChange={(event) => setValue(event.target.value)}
      />
      <Separator />
      <FilterActions onClear={onClear} onApply={() => onApply(value)} />
    </form>
  );
}

function parseRange(value: unknown): DateRange | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [from, to] = value.map((part) => (typeof part === 'string' ? new Date(part) : undefined));
  if (!from || Number.isNaN(from.getTime())) return undefined;
  return { from, to: to && !Number.isNaN(to.getTime()) ? to : undefined };
}

export function formatRange(range: DateRange | undefined): string | undefined {
  if (!range?.from) return undefined;
  const from = format(range.from, 'PP');
  return range.to ? `${from} – ${format(range.to, 'PP')}` : from;
}

/**
 * Date range on a date-time column. Sends `between [startOfDay(from), endOfDay(to)]` as full ISO
 * date-times, so the range follows the user's time zone.
 */
export function DataTableDateRangeFilter<TData>({
  column,
  title,
}: {
  column: Column<TData>;
  title: string;
}) {
  const applied = parseRange(column.getFilterValue());

  return (
    <FilterPopover label={`Filter by ${title}`} active={applied !== undefined}>
      {(close) => (
        <DateRangeFilterForm
          initial={applied}
          onApply={(range) => {
            if (!range.from) return;
            column.setFilterValue([
              startOfDay(range.from).toISOString(),
              endOfDay(range.to ?? range.from).toISOString(),
            ]);
            close();
          }}
          onClear={() => {
            column.setFilterValue(undefined);
            close();
          }}
        />
      )}
    </FilterPopover>
  );
}

function DateRangeFilterForm({
  initial,
  onApply,
  onClear,
}: {
  initial: DateRange | undefined;
  onApply: (range: DateRange) => void;
  onClear: () => void;
}) {
  const [range, setRange] = useState<DateRange | undefined>(initial);
  return (
    <div className="flex flex-col gap-3">
      <Calendar
        mode="range"
        numberOfMonths={2}
        defaultMonth={range?.from}
        selected={range}
        onSelect={setRange}
      />
      <p className="text-muted-foreground text-sm" data-testid="date-range-label">
        {formatRange(range) ?? 'Pick a start and an end date'}
      </p>
      <Separator />
      <FilterActions
        onClear={onClear}
        onApply={() => range && onApply(range)}
        canApply={Boolean(range?.from)}
      />
    </div>
  );
}
