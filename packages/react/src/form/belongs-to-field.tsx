'use client';

import type {
  AnyResource,
  BelongsToField as BelongsToFieldDef,
  OptionsResponse,
  RecordId,
  RelationOption,
} from '@fila-ts/core';
import { useCustom } from '@refinedev/core';
import { type Ref, useMemo, useState } from 'react';
import type { FilaHttpError } from '../data/errors.ts';
import { type RelationOptionsQuery, relationOptionsParams } from '../data/relation-options.ts';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '../ui/combobox.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { useDebouncedValue } from './use-debounced-value.ts';

export interface BelongsToFieldProps {
  resource: AnyResource;
  field: BelongsToFieldDef;
  id: string;
  value: RecordId | null;
  onChange: (value: RecordId | null) => void;
  onBlur?: () => void;
  /** Ref forwarded to the underlying combobox `<input>` so react-hook-form can focus errors. */
  inputRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  describedBy?: string;
  /** Option pre-derived from the loaded record's embedded relation while `?ids=` confirms it. */
  initialOption?: RelationOption | null;
  /** Debounce delay (ms) for server-side search queries. Default 200. */
  debounceMs?: number;
}

/**
 * Searchable combobox for a `belongsTo` field backed by `GET /:resource/options/:relation`
 * (docs/protocol.md §10.4):
 * - resolves the initial/current value's label via `?ids=<value>` (`relationOptionsParams`);
 * - searches on the server via `?search=<text>` respecting the target resource's
 *   `table.splitSearchTerms` so queries with > `MAX_SEARCH_TERMS` words are bounded on the client;
 * - disables client-side label filtering when `searchable` is on, so server-side multi-field
 *   matches (e.g. searching customers by email) stay visible.
 */
export function BelongsToFieldControl({
  resource,
  field,
  id,
  value,
  onChange,
  onBlur,
  inputRef,
  disabled = false,
  invalid = false,
  required = false,
  describedBy,
  initialOption = null,
  debounceMs = 200,
}: BelongsToFieldProps) {
  const relation = resource.relations[field.relation];
  const target = relation?.resource();
  const splitTerms = target?.table.splitSearchTerms ?? true;
  const searchable = field.searchable ?? true;

  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [editingInput, setEditingInput] = useState<string | null>(null);
  const [pickedOption, setPickedOption] = useState<RelationOption | null>(null);

  const debouncedSearch = useDebouncedValue(searchText, searchable ? debounceMs : 0);

  // Resolve the current value's label via `?ids=<value>` (protocol §10.4).
  const idParams = useMemo(
    () =>
      relationOptionsParams({
        resource: resource.name,
        relation: field.relation,
        ids: value !== null ? [value] : [],
      }),
    [resource.name, field.relation, value],
  );

  const idQuery = useCustom<
    OptionsResponse,
    FilaHttpError,
    RelationOptionsQuery,
    unknown,
    OptionsResponse
  >({
    url: idParams?.url ?? '',
    method: 'get',
    config: idParams ? { query: idParams.query } : undefined,
    queryOptions: {
      enabled: idParams !== null,
      staleTime: 60_000,
    },
    errorNotification: false,
  });

  // Search options when the popup is open.
  const searchParams = useMemo(
    () =>
      relationOptionsParams({
        resource: resource.name,
        relation: field.relation,
        ...(searchable && debouncedSearch.trim() ? { search: debouncedSearch } : {}),
        splitTerms,
      }),
    [resource.name, field.relation, searchable, debouncedSearch, splitTerms],
  );

  const searchQuery = useCustom<
    OptionsResponse,
    FilaHttpError,
    RelationOptionsQuery,
    unknown,
    OptionsResponse
  >({
    url: searchParams?.url ?? '',
    method: 'get',
    config: searchParams ? { query: searchParams.query } : undefined,
    queryOptions: {
      enabled: open && searchParams !== null,
    },
    errorNotification: false,
  });

  const resolvedById = useMemo(() => {
    const list = idQuery.result.data?.data;
    if (!Array.isArray(list) || value === null) return null;
    return list.find((option) => option.value === value) ?? null;
  }, [idQuery.result.data, value]);

  const searchOptions = useMemo<readonly RelationOption[]>(() => {
    const list = searchQuery.result.data?.data;
    return Array.isArray(list) ? list : [];
  }, [searchQuery.result.data]);

  const selectedOption = useMemo<RelationOption | null>(() => {
    if (value === null) return null;
    if (resolvedById) return resolvedById;
    if (pickedOption && pickedOption.value === value) return pickedOption;
    const fromSearch = searchOptions.find((option) => option.value === value);
    if (fromSearch) return fromSearch;
    if (initialOption && initialOption.value === value) return initialOption;
    return { value, label: `#${String(value)}` };
  }, [value, resolvedById, pickedOption, searchOptions, initialOption]);

  const displayInputValue = editingInput !== null ? editingInput : (selectedOption?.label ?? '');
  const isSearching =
    open && (searchQuery.query.isFetching || (searchable && searchText !== debouncedSearch));
  const placeholder =
    field.placeholder ??
    (target
      ? searchable
        ? `Search ${target.pluralLabel.toLowerCase()}…`
        : `Select ${target.label.toLowerCase()}`
      : 'Select an option…');
  const emptyText = target ? `No ${target.pluralLabel.toLowerCase()} found.` : 'No options found.';

  return (
    <Combobox<RelationOption>
      items={searchOptions}
      value={selectedOption}
      inputValue={displayInputValue}
      open={open}
      disabled={disabled}
      filter={searchable ? null : undefined}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => String(item.value)}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setEditingInput(null);
          setSearchText('');
          onBlur?.();
        }
      }}
      onInputValueChange={(nextInput, details) => {
        if (details.reason === 'input-change' || details.reason === 'input-clear') {
          setEditingInput(nextInput);
          if (searchable) setSearchText(nextInput);
          if (!open && details.reason === 'input-change') setOpen(true);
        }
      }}
      onValueChange={(next) => {
        setPickedOption(next);
        setEditingInput(null);
        setSearchText('');
        onChange(next ? next.value : null);
      }}
    >
      <ComboboxInput
        id={id}
        ref={inputRef}
        className="w-full"
        placeholder={placeholder}
        disabled={disabled}
        showClear={value !== null && !disabled}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        aria-describedby={describedBy}
      />
      <ComboboxContent>
        {searchQuery.query.isError ? (
          <div role="alert" className="px-2.5 py-2 text-center text-fila-destructive text-sm">
            {searchQuery.query.error?.message ?? 'Could not load options'}
          </div>
        ) : isSearching && searchOptions.length === 0 ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-3 text-fila-muted-foreground text-sm"
          >
            <Spinner aria-hidden />
            <span>Loading…</span>
          </div>
        ) : (
          <>
            <ComboboxEmpty>{emptyText}</ComboboxEmpty>
            <ComboboxList>
              {(item: RelationOption) => (
                <ComboboxItem key={String(item.value)} value={item}>
                  {item.label}
                </ComboboxItem>
              )}
            </ComboboxList>
          </>
        )}
      </ComboboxContent>
    </Combobox>
  );
}
