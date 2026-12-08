'use client';

import {
  type AnyResource,
  type ConditionalFilter,
  MAX_IN_VALUES,
  type RelationOption,
  type ResourceWhitelist,
  type ScalarValue,
  type SelectFilter,
  type SelectOption,
  type TableFilter,
  type TernaryFilter,
  type TrashedMode,
} from '@fila-ts/core';
import { useDataProvider } from '@refinedev/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ChevronDownIcon, FilterXIcon, SearchIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Checkbox } from '../ui/checkbox.tsx';
import { createDateOnlyFormatter, type DateOnly, type DateOnlyRange } from '../ui/date-only.ts';
import { DateRangePicker } from '../ui/date-picker.tsx';
import { Input } from '../ui/input.tsx';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '../ui/input-group.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { boundSearchInput } from './bound-input.ts';
import {
  filterKey,
  filterLabel,
  isEmptyFilterUiValue,
  selectFilterOptions,
  setFilterValue,
  type TableFilterValue,
  type TableFilterValues,
} from './filters.ts';
import { FilterArea } from './filters-sheet.tsx';
import { DEFAULT_TABLE_LOCALE } from './format.ts';
import { QueryBuilder } from './query-builder.tsx';
import { fitsCombinedFilterLimits } from './query-builder-model.ts';
import { fetchFilterOptions } from './relation-options.ts';
import { boundTableSearch } from './table-query.ts';
import { useDebouncedInput } from './use-debounced-input.ts';

type DateRangeFilterType = TableFilter & { type: 'dateRange' };

export interface TableToolbarProps {
  resource: AnyResource;
  whitelist: ResourceWhitelist;
  search: string;
  onSearchChange: (search: string) => void;
  filters: TableFilterValues;
  onFilterChange: (key: string, value: TableFilterValue | undefined) => void;
  /** The query builder's tree (`table.queryBuilder`, WP2.8); shown only when the resource has one. */
  queryBuilder?: ConditionalFilter | undefined;
  onQueryBuilderChange?: (next: ConditionalFilter | undefined) => void;
  /** Soft-delete trash filter (`resource.softDeletes`, WP2.6); defaults to `'without'`. */
  trashed?: TrashedMode;
  onTrashedChange?: (next: TrashedMode) => void;
  onReset: () => void;
  /** Locale of the date range filters (default `en-US`). */
  locale?: string;
}

/** Search box and the resource's filters (select, ternary, date range, text, trash), all in one row. */
export function TableToolbar({
  resource,
  whitelist,
  search,
  onSearchChange,
  filters,
  onFilterChange,
  queryBuilder,
  onQueryBuilderChange,
  trashed = 'without',
  onTrashedChange,
  onReset,
  locale = DEFAULT_TABLE_LOCALE,
}: TableToolbarProps) {
  // Reset also discards what was typed and not yet committed (review WP1.5 I4).
  const [resetToken, setResetToken] = useState(0);
  const [revertTokens, setRevertTokens] = useState<Readonly<Record<string, number>>>({});
  const [limitNotice, setLimitNotice] = useState<string | null>(null);
  const resetAll = () => {
    setLimitNotice(null);
    setRevertTokens({});
    setResetToken((token) => token + 1);
    onReset();
  };
  const handleFilterChange = (key: string, value: TableFilterValue | undefined) => {
    const removing = value === undefined || isEmptyFilterUiValue(value);
    if (!removing) {
      const candidate: Record<string, TableFilterValue> = { ...filters };
      setFilterValue(candidate, key, value);
      if (!fitsCombinedFilterLimits(resource.table.filters, candidate, queryBuilder)) {
        setLimitNotice('Filter limit reached. Clear or shorten an existing filter to add more.');
        setRevertTokens((previous) => ({
          ...previous,
          [key]: (Object.hasOwn(previous, key) ? (previous[key] ?? 0) : 0) + 1,
        }));
        return;
      }
    }
    setLimitNotice(null);
    onFilterChange(key, value);
  };
  const hasQueryBuilder = resource.table.queryBuilder.length > 0 && onQueryBuilderChange;
  const hasSoftDeletes = resource.softDeletes !== undefined && onTrashedChange !== undefined;
  const trashedActive = hasSoftDeletes && trashed !== 'without';
  const active =
    trashedActive ||
    (hasQueryBuilder && queryBuilder !== undefined) ||
    Object.values(filters).some((value) => !isEmptyFilterUiValue(value));
  const searchable = resource.table.search.length > 0;
  if (!searchable && resource.table.filters.length === 0 && !hasQueryBuilder && !hasSoftDeletes) {
    return null;
  }
  return (
    <search
      aria-label={`Search and filter ${resource.pluralLabel.toLowerCase()}`}
      className="flex flex-wrap items-center gap-2"
    >
      {searchable && (
        <SearchBox
          label={`Search ${resource.pluralLabel.toLowerCase()}`}
          value={search}
          onChange={onSearchChange}
          splitTerms={resource.table.splitSearchTerms}
          resetToken={resetToken}
        />
      )}
      {/* WP2.11: inline, or in a bottom sheet on phones. */}
      <FilterArea
        label={`Filter ${resource.pluralLabel.toLowerCase()}`}
        activeCount={
          Object.values(filters).filter((value) => !isEmptyFilterUiValue(value)).length +
          (trashedActive ? 1 : 0) +
          (hasQueryBuilder && queryBuilder !== undefined ? 1 : 0)
        }
      >
        {resource.table.filters.map((filter) => {
          const key = filterKey(filter);
          const filterResetToken =
            resetToken + (Object.hasOwn(revertTokens, key) ? (revertTokens[key] ?? 0) : 0);
          return (
            <FilterControl
              key={key}
              resource={resource}
              whitelist={whitelist}
              filter={filter}
              value={Object.hasOwn(filters, key) ? filters[key] : undefined}
              onChange={(value) => handleFilterChange(key, value)}
              locale={locale}
              resetToken={filterResetToken}
            />
          );
        })}
        {hasSoftDeletes && <TrashedFilterControl value={trashed} onChange={onTrashedChange} />}
        {hasQueryBuilder && (
          <QueryBuilder
            resource={resource}
            whitelist={whitelist}
            value={queryBuilder}
            onChange={(next) => {
              setLimitNotice(null);
              onQueryBuilderChange(next);
            }}
            tableFilters={filters}
            locale={locale}
            resetToken={resetToken}
          />
        )}
      </FilterArea>
      {(active || search.trim() !== '') && (
        <Button variant="ghost" onClick={resetAll}>
          <FilterXIcon data-icon="inline-start" aria-hidden />
          Reset
        </Button>
      )}
      {limitNotice && (
        <p role="status" className="w-full text-fila-muted-foreground text-xs">
          {limitNotice}
        </p>
      )}
    </search>
  );
}

function SearchBox({
  label,
  value,
  onChange,
  splitTerms,
  resetToken,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  splitTerms: boolean;
  resetToken: number;
}) {
  // What reaches the table (and the URL) is what the server accepts: trimmed, bounded, at most
  // MAX_SEARCH_TERMS terms (review WP1.5 I2).
  const normalize = useCallback((raw: string) => boundTableSearch(raw, splitTerms), [splitTerms]);
  const { draft, setDraft, flush } = useDebouncedInput(value, onChange, { normalize, resetToken });
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <InputGroup className="w-full sm:w-64">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder="Search…"
        value={draft}
        onChange={(event) => setDraft(boundSearchInput(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') flush(draft);
        }}
      />
      {draft !== '' && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="Clear search"
            onClick={() => {
              flush('');
              inputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

interface FilterControlProps<F extends TableFilter = TableFilter> {
  resource: AnyResource;
  whitelist: ResourceWhitelist;
  filter: F;
  value: TableFilterValue | undefined;
  onChange: (value: TableFilterValue | undefined) => void;
  locale: string;
  resetToken: number;
}

function FilterControl(props: FilterControlProps) {
  const { filter } = props;
  switch (filter.type) {
    case 'select':
      if (filter.relation)
        return <RelationFilter {...(props as FilterControlProps<SelectFilter>)} />;
      return filter.multiple ? (
        <MultiSelectFilter {...(props as FilterControlProps<SelectFilter>)} />
      ) : (
        <SingleSelectFilter {...(props as FilterControlProps<SelectFilter>)} />
      );
    case 'ternary':
      return <TernaryFilterControl {...(props as FilterControlProps<TernaryFilter>)} />;
    case 'dateRange':
      return <DateRangeFilter {...(props as FilterControlProps<DateRangeFilterType>)} />;
    case 'text':
      return (
        <TextFilterInput
          label={filterLabel(filter)}
          value={(props.value as string | undefined) ?? ''}
          onChange={(text) => props.onChange(text === '' ? undefined : text)}
          resetToken={props.resetToken}
        />
      );
  }
}

/** The range as the picker's trigger shows it (its text is part of the accessible name). */
function rangeText(range: DateOnlyRange, format: (value: DateOnly) => string): string {
  return range.to ? `${format(range.from)} – ${format(range.to)}` : format(range.from);
}

function DateRangeFilter({
  filter,
  value,
  onChange,
  locale,
}: FilterControlProps<DateRangeFilterType>) {
  const label = filterLabel(filter);
  const format = useMemo(() => createDateOnlyFormatter(locale), [locale]);
  const range = (value as DateOnlyRange | null | undefined) ?? null;
  return (
    <DateRangePicker
      // WCAG 2.5.3: with a range selected the button's text is the range, so the name starts
      // with the filter's label and still contains that text.
      aria-label={range ? `${label}: ${rangeText(range, format)}` : label}
      placeholder={label}
      calendarLabel={`${label}: choose a date range`}
      className="w-auto min-w-40"
      formatDate={format}
      value={range}
      onValueChange={(next) => onChange(next ?? undefined)}
    />
  );
}

function TextFilterInput({
  label,
  value,
  onChange,
  resetToken,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  resetToken: number;
}) {
  // Spaces are part of a text filter ("Ada " is not "Adaline"): only NUL and the length are bounded.
  const { draft, setDraft, flush } = useDebouncedInput(value, onChange, {
    normalize: boundSearchInput,
    resetToken,
  });
  return (
    <Input
      aria-label={label}
      placeholder={label}
      className="w-40"
      value={draft}
      onChange={(event) => setDraft(boundSearchInput(event.target.value))}
      onKeyDown={(event) => {
        if (event.key === 'Enter') flush(draft);
      }}
    />
  );
}

const TRASHED_ITEMS: readonly { value: TrashedMode; label: string }[] = [
  { value: 'without', label: 'Without trashed' },
  { value: 'with', label: 'With trashed' },
  { value: 'only', label: 'Only trashed' },
];

/** Soft-delete trash filter (`without` / `with` / `only`, docs/protocol.md §18.2). */
function TrashedFilterControl({
  value,
  onChange,
}: {
  value: TrashedMode;
  onChange: (value: TrashedMode) => void;
}) {
  const labelId = useId();
  return (
    <Select
      items={TRASHED_ITEMS}
      value={value}
      onValueChange={(next) => {
        if (next === 'without' || next === 'with' || next === 'only') onChange(next);
      }}
    >
      <SelectTrigger aria-labelledby={labelId} className="min-w-36">
        <span id={labelId} className="text-fila-muted-foreground">
          Trash
        </span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {TRASHED_ITEMS.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const ALL = '__all__';

/** A `Select` whose trigger shows "Label: value" and is named by the label. */
function LabeledSelect({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const labelId = useId();
  const all = [{ value: ALL, label: 'All' }, ...items];
  return (
    <Select
      items={all}
      value={value}
      onValueChange={(next) => onChange(typeof next === 'string' ? next : ALL)}
    >
      <SelectTrigger aria-labelledby={labelId} className="min-w-32">
        <span id={labelId} className="text-fila-muted-foreground">
          {label}
        </span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {all.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SingleSelectFilter({
  whitelist,
  filter,
  value,
  onChange,
}: FilterControlProps<SelectFilter>) {
  const options = selectFilterOptions(filter, whitelist.fields.get(filter.field)) ?? [];
  const current = Array.isArray(value) && value.length ? String(value[0]) : ALL;
  return (
    <LabeledSelect
      label={filterLabel(filter)}
      value={current}
      items={options.map((option) => ({ value: String(option.value), label: option.label }))}
      onChange={(next) => {
        const option = options.find((o) => String(o.value) === next);
        onChange(option ? [option.value] : undefined);
      }}
    />
  );
}

function TernaryFilterControl({ filter, value, onChange }: FilterControlProps<TernaryFilter>) {
  const current = value === true ? 'true' : value === false ? 'false' : ALL;
  return (
    <LabeledSelect
      label={filterLabel(filter)}
      value={current}
      items={[
        { value: 'true', label: filter.trueLabel ?? 'Yes' },
        { value: 'false', label: filter.falseLabel ?? 'No' },
      ]}
      onChange={(next) => onChange(next === 'true' ? true : next === 'false' ? false : undefined)}
    />
  );
}

/** Trigger of a multi-value filter: label, then the selection (one label or a count). */
function MultiTrigger({ label, selected }: { label: string; selected: readonly string[] }) {
  return (
    <PopoverTrigger
      render={
        <Button
          variant="outline"
          className={cn(
            'min-w-32 justify-between',
            selected.length > 0 && 'border-fila-primary/50',
          )}
        />
      }
    >
      <span className="text-fila-muted-foreground">{label}</span>
      {selected.length === 1 ? (
        <span className="max-w-40 truncate">{selected[0]}</span>
      ) : selected.length > 1 ? (
        <Badge variant="secondary">
          {selected.length}
          <span className="sr-only"> selected</span>
        </Badge>
      ) : null}
      <ChevronDownIcon data-icon="inline-end" aria-hidden className="text-fila-muted-foreground" />
    </PopoverTrigger>
  );
}

function OptionList({
  label,
  options,
  value,
  onChange,
  maxSelected,
}: {
  label: string;
  options: readonly SelectOption[];
  value: readonly ScalarValue[];
  onChange: (value: ScalarValue[]) => void;
  maxSelected?: number;
}) {
  const selected = new Set(value.map(String));
  const atLimit = maxSelected !== undefined && value.length >= maxSelected;
  if (options.length === 0) {
    return <p className="px-1 py-2 text-fila-muted-foreground text-sm">No options</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      {atLimit && (
        <p role="status" className="px-1 text-fila-muted-foreground text-xs">
          Maximum of {maxSelected} selections reached.
        </p>
      )}
      <fieldset className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
        <legend className="sr-only">{label}</legend>
        {options.map((option) => {
          const checked = selected.has(String(option.value));
          const disabled = !checked && atLimit;
          return (
            // biome-ignore lint/a11y/noLabelWithoutControl: Base UI's Checkbox renders the control (role="checkbox") inside the label.
            <label
              data-slot="filter-option"
              key={String(option.value)}
              className={cn(
                'flex items-center gap-2 rounded-fila-md px-1.5 py-1',
                disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-fila-muted',
              )}
            >
              <Checkbox
                checked={checked}
                disabled={disabled}
                onCheckedChange={(next) => {
                  if (next) {
                    if (checked || atLimit) return;
                    onChange([...value, option.value]);
                  } else {
                    onChange(value.filter((item) => String(item) !== String(option.value)));
                  }
                }}
              />
              <span className="truncate">{option.label}</span>
            </label>
          );
        })}
      </fieldset>
    </div>
  );
}

function MultiSelectFilter({
  whitelist,
  filter,
  value,
  onChange,
}: FilterControlProps<SelectFilter>) {
  const options = selectFilterOptions(filter, whitelist.fields.get(filter.field)) ?? [];
  const values = (Array.isArray(value) ? value : []) as readonly ScalarValue[];
  const label = filterLabel(filter);
  const selectedLabels = options
    .filter((option) => values.some((v) => String(v) === String(option.value)))
    .map((option) => option.label);
  return (
    <Popover>
      <MultiTrigger label={label} selected={selectedLabels} />
      <PopoverContent align="start" className="w-60" aria-label={label}>
        <OptionList
          label={label}
          options={options}
          value={values}
          maxSelected={MAX_IN_VALUES}
          onChange={(next) => {
            const picked = next.slice(0, MAX_IN_VALUES);
            onChange(picked.length ? picked : undefined);
          }}
        />
        {values.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            Clear
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Select filter on a `belongsTo` foreign key: options searched through `options/:relation`. */
function RelationFilter({
  resource,
  filter,
  value,
  onChange,
  resetToken,
}: FilterControlProps<SelectFilter>) {
  const relation = filter.relation as string;
  const label = filterLabel(filter);
  const values = (Array.isArray(value) ? value : []) as readonly ScalarValue[];
  const multiple = filter.multiple === true;
  const dataProvider = useDataProvider()();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { draft, setDraft } = useDebouncedInput(query, setQuery, { resetToken });

  // Labels of what is selected (from the URL or picked here), remembered once known. Filled from
  // effects, never while rendering: two answers that disagree on a label would overwrite each
  // other on every render (review WP1.5 I1).
  const [known, setKnown] = useState<ReadonlyMap<string, string>>(new Map());
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const remember = useCallback((options: readonly RelationOption[]) => {
    setKnown((previous) => {
      let next: Map<string, string> | undefined;
      for (const option of options) {
        const key = String(option.value);
        if (previous.get(key) === option.label) continue;
        next ??= new Map(previous);
        next.set(key, option.label);
      }
      return next ?? previous;
    });
  }, []);
  // Ids the API was already asked about are not asked again, found or not (an id that is gone or
  // out of scope would otherwise be requested after every answer).
  const missing = values.filter((v) => !known.has(String(v)) && !asked.has(String(v)));
  const labels = useQuery({
    queryKey: ['fila-ts', 'filter-options', resource.name, relation, 'ids', missing.map(String)],
    queryFn: async ({ signal }) => ({
      ids: missing.map(String),
      options: await fetchFilterOptions(dataProvider, { resource, relation, ids: missing, signal }),
    }),
    enabled: missing.length > 0,
    staleTime: 60_000,
  });
  const labelsData = labels.data;
  useEffect(() => {
    if (!labelsData) return;
    remember(labelsData.options);
    setAsked((previous) => new Set([...previous, ...labelsData.ids]));
  }, [labelsData, remember]);

  const results = useQuery({
    queryKey: ['fila-ts', 'filter-options', resource.name, relation, 'search', query],
    queryFn: ({ signal }) =>
      fetchFilterOptions(dataProvider, { resource, relation, search: query, signal }),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const resultsData = results.data;
  useEffect(() => {
    if (resultsData) remember(resultsData);
  }, [resultsData, remember]);

  const options = useMemo<SelectOption[]>(() => {
    const list: SelectOption[] = [];
    const seen = new Set<string>();
    // Selected first (so they can be unchecked even when the search does not return them).
    for (const v of values) {
      seen.add(String(v));
      list.push({ value: v, label: known.get(String(v)) ?? `#${String(v)}` });
    }
    for (const option of results.data ?? []) {
      if (seen.has(String(option.value))) continue;
      seen.add(String(option.value));
      list.push(option);
    }
    return list;
  }, [values, known, results.data]);

  const selectedLabels = values.map((v) => known.get(String(v)) ?? `#${String(v)}`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <MultiTrigger label={label} selected={selectedLabels} />
      <PopoverContent align="start" className="w-64" aria-label={label}>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={`Search ${label.toLowerCase()}`}
            placeholder="Search…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {results.isFetching && (
            <InputGroupAddon align="inline-end">
              <Spinner aria-hidden />
            </InputGroupAddon>
          )}
        </InputGroup>
        {results.isError ? (
          <p role="alert" className="px-1 py-2 text-fila-destructive text-sm">
            Could not load the options.
          </p>
        ) : results.isPending && open ? (
          <p role="status" className="px-1 py-2 text-fila-muted-foreground text-sm">
            Loading…
          </p>
        ) : (
          <OptionList
            label={label}
            options={options}
            value={values}
            maxSelected={multiple ? MAX_IN_VALUES : undefined}
            onChange={(next) => {
              const picked = multiple
                ? next.slice(0, MAX_IN_VALUES)
                : next.filter((v) => !values.includes(v)).slice(-1);
              onChange(picked.length ? picked : undefined);
            }}
          />
        )}
        {values.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            Clear
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
