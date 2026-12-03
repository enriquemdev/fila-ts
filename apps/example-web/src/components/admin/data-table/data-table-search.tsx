'use client';

import type { CrudOperators } from '@refinedev/core';
import type { ColumnFilter, Table } from '@tanstack/react-table';
import { SearchIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { SEARCH_FIELD } from '@/lib/data-provider';

type SearchFilter = ColumnFilter & { operator: CrudOperators };

/** Current global search term held in the table's column filters (see SEARCH_FIELD). */
export function getSearchTerm<TData>(table: Table<TData>): string {
  const filter = table.getState().columnFilters.find((f) => f.id === SEARCH_FIELD);
  return typeof filter?.value === 'string' ? filter.value : '';
}

export function setSearchTerm<TData>(table: Table<TData>, term: string): void {
  table.setColumnFilters((previous) => {
    const others = previous.filter((f) => f.id !== SEARCH_FIELD);
    if (!term) return others;
    const search: SearchFilter = { id: SEARCH_FIELD, value: term, operator: 'contains' };
    return [...others, search];
  });
}

/**
 * Global search with debounce. Stored as a `q` column filter so it is synced to the URL and resets
 * the page like any other filter; the data provider sends it as `search=`.
 */
export function DataTableSearch<TData>({
  table,
  placeholder = 'Search…',
  delay = 400,
}: {
  table: Table<TData>;
  placeholder?: string;
  delay?: number;
}) {
  const applied = getSearchTerm(table);
  const [value, setValue] = useState(applied);
  const lastApplied = useRef(applied);

  // Follow external changes (e.g. "clear filters", back/forward).
  useEffect(() => {
    if (applied !== lastApplied.current) {
      lastApplied.current = applied;
      setValue(applied);
    }
  }, [applied]);

  useEffect(() => {
    const term = value.trim();
    if (term === lastApplied.current) return;
    const timeout = setTimeout(() => {
      lastApplied.current = term;
      setSearchTerm(table, term);
    }, delay);
    return () => clearTimeout(timeout);
  }, [value, delay, table]);

  return (
    <div className="relative w-full max-w-xs">
      <SearchIcon className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 size-4 text-muted-foreground" />
      <Input
        type="search"
        aria-label="Search"
        placeholder={placeholder}
        className="pl-8"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    </div>
  );
}
