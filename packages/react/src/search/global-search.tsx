'use client';

/**
 * Global search command palette (`Cmd+K` / `Ctrl+K`, WP2.6, docs/protocol.md §17):
 *
 * - Mounted in the top bar by `PanelLayout` whenever at least one resource declares `globalSearch`
 *   and is listable (`viewAny`).
 * - Fetches `GET /_search?q=…` through the data provider's `custom()`, only once the trimmed query
 *   reaches `MIN_GLOBAL_SEARCH_LENGTH` (2) characters, and validates the response with
 *   `globalSearchResponseSchema`.
 * - ARIA combobox + listbox: focus stays on the input and the active option is announced with
 *   `aria-activedescendant` (options are out of the Tab order and never take focus on click).
 *   `ArrowDown`/`ArrowUp` move (wrapping), `Enter` opens the record's show
 *   page, `Escape` closes. While the typed term is still debouncing, `Enter` searches it instead
 *   of opening a result of the previous term.
 */
import {
  GLOBAL_SEARCH_PATH,
  type GlobalSearchGroup,
  type GlobalSearchResult,
  globalSearchResponseSchema,
  MIN_GLOBAL_SEARCH_LENGTH,
  serializeGlobalSearchQuery,
} from '@fila-ts/core';
import { useDataProvider, useGo } from '@refinedev/core';
import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { SearchIcon, XIcon } from 'lucide-react';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { clientError } from '../data/errors.ts';
import { boundSearch } from '../data/list-query.ts';
import { useAbilities } from '../panel/abilities.tsx';
import { useFilaPanel } from '../panel/context.ts';
import { boundSearchInput } from '../table/bound-input.ts';
import { useDebouncedInput } from '../table/use-debounced-input.ts';
import { Button } from '../ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.tsx';
import { Kbd } from '../ui/kbd.tsx';
import { Spinner } from '../ui/spinner.tsx';

export interface GlobalSearchProps {
  /** Placeholder text inside the search input. Default `"Search…"`. */
  placeholder?: string;
  /** Accessible label for the dialog and trigger. Default `"Search"`. */
  label?: string;
  className?: string;
}

interface FlatResult {
  readonly key: string;
  readonly optionId: string;
  readonly resource: string;
  readonly result: GlobalSearchResult;
}

/** Command-palette global search (`⌘K` / `Ctrl+K`) wired to `GET /_search` and `FilaPanel`. */
export function GlobalSearch({
  placeholder = 'Search…',
  label = 'Search',
  className,
}: GlobalSearchProps) {
  const panel = useFilaPanel();
  const abilities = useAbilities();
  const dataProvider = useDataProvider();
  const go = useGo();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const enabled = useMemo(
    () =>
      panel.resources.some(
        (resource) =>
          resource.globalSearch !== undefined && abilities.allows(resource.name, 'viewAny'),
      ),
    [panel.resources, abilities],
  );

  const [open, setOpen] = useState(false);
  const shortcutHint = useShortcutHint();
  const [query, setQuery] = useState('');
  const [resetToken, setResetToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);

  const normalize = useCallback((raw: string) => boundSearch(raw, true) ?? '', []);
  const { draft, setDraft, flush } = useDebouncedInput(query, setQuery, {
    delay: 200,
    normalize,
    resetToken,
  });

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery('');
      setActiveIndex(0);
      setResetToken((token) => token + 1);
    }
  }, []);

  // Global Cmd+K / Ctrl+K shortcut.
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'k'
      ) {
        return;
      }
      event.preventDefault();
      handleOpenChange(!open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, open, handleOpenChange]);

  // Focus the search input whenever the palette opens.
  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => inputRef.current?.focus());
  }, [open]);

  const trimmed = query.trim();
  const ready = open && trimmed.length >= MIN_GLOBAL_SEARCH_LENGTH;

  const searchQuery = useQuery<readonly GlobalSearchGroup[]>({
    queryKey: ['fila-ts', 'global-search', trimmed],
    enabled: ready,
    retry: false,
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const provider = dataProvider();
      if (typeof provider.custom !== 'function') {
        throw clientError('invalid_request', 'The data provider has no custom()');
      }
      const { data: body } = await provider.custom({
        url: GLOBAL_SEARCH_PATH,
        method: 'get',
        query: serializeGlobalSearchQuery(trimmed),
        meta: { signal },
      });
      const parsed = globalSearchResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw clientError('invalid_response', 'The API returned an invalid search response');
      }
      return parsed.data.data;
    },
  });

  const groups = ready ? (searchQuery.data ?? []) : [];
  const flat = useMemo<readonly FlatResult[]>(() => {
    const items: FlatResult[] = [];
    for (const group of groups) {
      for (const result of group.results) {
        const key = `${group.resource}:${String(result.id)}`;
        items.push({
          key,
          optionId: `${listboxId}-opt-${items.length}`,
          resource: group.resource,
          result,
        });
      }
    }
    return items;
  }, [groups, listboxId]);

  const clampedIndex = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1);

  const selectItem = useCallback(
    (item: FlatResult) => {
      const target = panel.resourcesByName.get(item.resource);
      if (!target) return;
      const parsedId = target.id.parse(String(item.result.id));
      const href = parsedId.ok ? panel.urls.show(target, parsedId.value) : panel.urls.list(target);
      handleOpenChange(false);
      go({ to: href, type: 'push' });
    },
    [panel, go, handleOpenChange],
  );

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (flat.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flat.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (flat.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? flat.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // The results on screen belong to the applied term. While the typed one is still
      // debouncing, Enter searches it now instead of opening a stale result (review WP2.6 M3).
      if (normalize(draft) !== normalize(query)) {
        setActiveIndex(0);
        flush(draft);
        return;
      }
      const item = clampedIndex >= 0 ? flat[clampedIndex] : undefined;
      if (item) selectItem(item);
    }
  };

  // Keep the active option in view while moving with the keyboard.
  const activeId = clampedIndex >= 0 ? flat[clampedIndex]?.optionId : undefined;
  useEffect(() => {
    if (activeId === undefined) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  if (!enabled) return null;

  const activeOptionId = activeId;
  const draftTooShort = draft.trim().length < MIN_GLOBAL_SEARCH_LENGTH;
  const showingResults =
    !draftTooShort &&
    !searchQuery.isError &&
    ready &&
    !(searchQuery.isPending && flat.length === 0) &&
    flat.length > 0;

  let optionCursor = 0;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => handleOpenChange(true)}
        className={cn('h-8 gap-2 text-fila-muted-foreground sm:w-52 sm:justify-between', className)}
      >
        <span className="flex items-center gap-1.5">
          <SearchIcon aria-hidden className="size-3.5" />
          <span className="sr-only sm:not-sr-only">{label}</span>
        </span>
        {/* fila-ts: no keyboard-shortcut hint in touch density (WP2.11). */}
        <Kbd aria-hidden className="hidden sm:inline-flex fila-touch:hidden">
          {shortcutHint}
        </Kbd>
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogTitle className="sr-only">Global search</DialogTitle>
          <DialogDescription className="sr-only">
            Search across records and press Enter to open a result.
          </DialogDescription>
          <div className="flex items-center gap-2 border-b border-fila-border px-3 py-2.5">
            <SearchIcon aria-hidden className="size-4 shrink-0 text-fila-muted-foreground" />
            <input
              data-slot="global-search-input"
              ref={inputRef}
              type="search"
              role="combobox"
              aria-label="Global search"
              aria-expanded={showingResults}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-autocomplete="list"
              placeholder={placeholder}
              value={draft}
              onChange={(event) => {
                setActiveIndex(0);
                setDraft(boundSearchInput(event.target.value));
              }}
              onKeyDown={onInputKeyDown}
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-fila-muted-foreground"
            />
            {searchQuery.isFetching && <Spinner aria-hidden className="size-4 shrink-0" />}
            {draft !== '' && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Clear search"
                onClick={() => {
                  flush('');
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
              >
                <XIcon aria-hidden />
              </Button>
            )}
          </div>

          {/* The listbox role only while it holds options: status messages are not allowed
              inside one (axe aria-required-children, seen once the dialog portals into the panel). */}
          <div
            id={listboxId}
            {...(showingResults ? { role: 'listbox', 'aria-label': 'Search results' } : {})}
            className="max-h-80 overflow-y-auto p-2"
          >
            {draftTooShort ? (
              <p className="px-3 py-6 text-center text-fila-muted-foreground text-sm">
                Type at least {MIN_GLOBAL_SEARCH_LENGTH} characters to search…
              </p>
            ) : searchQuery.isError ? (
              <p role="alert" className="px-3 py-6 text-center text-fila-destructive text-sm">
                Search failed. Please try again.
              </p>
            ) : !ready || (searchQuery.isPending && flat.length === 0) ? (
              <p role="status" className="px-3 py-6 text-center text-fila-muted-foreground text-sm">
                Searching…
              </p>
            ) : flat.length === 0 ? (
              <p role="status" className="px-3 py-6 text-center text-fila-muted-foreground text-sm">
                No results found.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {groups.map((group) => {
                  const groupHeadingId = `${listboxId}-group-${group.resource}`;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: ARIA listbox option groups require role="group" inside role="listbox".
                    <div
                      key={group.resource}
                      role="group"
                      aria-labelledby={groupHeadingId}
                      className="flex flex-col gap-0.5"
                    >
                      <div
                        id={groupHeadingId}
                        className="px-2 py-1 font-medium text-fila-muted-foreground text-xs"
                      >
                        {group.label}
                      </div>
                      {group.results.map((result) => {
                        const index = optionCursor++;
                        const item = flat[index] as FlatResult;
                        const active = index === clampedIndex;
                        const detailEntries = Object.entries(result.details);
                        return (
                          <button
                            data-slot="global-search-option"
                            key={item.key}
                            id={item.optionId}
                            type="button"
                            role="option"
                            aria-selected={active}
                            // Combobox pattern: focus stays on the input (review WP2.6 M2).
                            tabIndex={-1}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => selectItem(item)}
                            className={cn(
                              'flex w-full flex-col gap-0.5 rounded-fila-md px-2.5 py-2 text-left text-sm transition-colors outline-none',
                              active
                                ? 'bg-fila-accent text-fila-accent-foreground'
                                : 'hover:bg-fila-accent/50',
                            )}
                          >
                            <span className="truncate font-medium">{result.title}</span>
                            {detailEntries.length > 0 && (
                              <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-fila-muted-foreground text-xs">
                                {detailEntries.map(([detailKey, detailValue]) => (
                                  <span key={detailKey} className="truncate">
                                    {detailKey}: {detailValue}
                                  </span>
                                ))}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * `⌘K` on Apple platforms, `Ctrl K` elsewhere (review WP2.6 N9). The server render and the first
 * client render say `⌘K` (no hydration mismatch); the platform is read after mounting.
 */
function useShortcutHint(): string {
  const [hint, setHint] = useState('⌘K');
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const platform = nav.userAgentData?.platform ?? nav.platform ?? '';
    if (!/mac|iphone|ipad|ipod/i.test(platform)) setHint('Ctrl K');
  }, []);
  return hint;
}
