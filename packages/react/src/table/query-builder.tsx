'use client';

import {
  type AnyResource,
  type ConditionalFilter,
  type FilterOperator,
  type LogicalOperator,
  MAX_FILTERS,
  MAX_IN_VALUES,
  type RelationOption,
  type ResourceWhitelist,
  type SelectOption,
} from '@fila-ts/core';
import { useDataProvider } from '@refinedev/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import {
  ChevronDownIcon,
  FolderPlusIcon,
  ListFilterIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Checkbox } from '../ui/checkbox.tsx';
import { createDateOnlyFormatter, type DateOnly, isDateOnly } from '../ui/date-only.ts';
import { DatePicker } from '../ui/date-picker.tsx';
import { Input } from '../ui/input.tsx';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../ui/input-group.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.tsx';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { boundSearchInput } from './bound-input.ts';
import { type TableFilterValues, toFilterConditions } from './filters.ts';
import { DEFAULT_TABLE_LOCALE } from './format.ts';
import {
  canNestGroup,
  compileQueryBuilderDraft,
  countDraftNodes,
  countLeafConditions,
  createConditionDraft,
  createGroupDraft,
  defaultDraftValue,
  draftFromProtocolFilter,
  fitsCombinedFilterLimits,
  getQueryBuilderFields,
  operatorValueShape,
  parseScalarForField,
  QUERY_BUILDER_OPERATOR_LABELS,
  type QueryBuilderConditionDraft,
  type QueryBuilderDraftValue,
  type QueryBuilderFieldSpec,
  type QueryBuilderGroupDraft,
  type QueryBuilderNodeDraft,
  queryBuilderKey,
} from './query-builder-model.ts';
import { fetchFilterOptions } from './relation-options.ts';
import { useDebouncedInput } from './use-debounced-input.ts';

const MATCH_ITEMS: readonly { value: LogicalOperator; label: string }[] = [
  { value: 'and', label: 'All (AND)' },
  { value: 'or', label: 'Any (OR)' },
];

const BOOLEAN_ITEMS: readonly { value: string; label: string }[] = [
  { value: 'true', label: 'True' },
  { value: 'false', label: 'False' },
];

const TEXT_COMMIT_DELAY_MS = 250;

export interface QueryBuilderProps {
  resource: AnyResource;
  whitelist: ResourceWhitelist;
  /** Active query-builder filter tree (in protocol shape), or `undefined` when empty. */
  value: ConditionalFilter | undefined;
  onChange: (next: ConditionalFilter | undefined) => void;
  /** Currently active toolbar quick filters, used to check combined protocol limits. */
  tableFilters?: TableFilterValues;
  /** Locale for date pickers (default `en-US`). */
  locale?: string;
  /** Incremented by the toolbar on Reset so local incomplete drafts are cleared too. */
  resetToken?: number;
}

/**
 * Advanced filter builder (tablecn-style) driven by `resource.table.queryBuilder`:
 * supports field selection, type-appropriate operators from `whitelist.fields`, typed value inputs,
 * and nested `and`/`or` groups up to `MAX_FILTER_DEPTH`, respecting every protocol limit.
 */
export function QueryBuilder({
  resource,
  whitelist,
  value,
  onChange,
  tableFilters = {},
  locale = DEFAULT_TABLE_LOCALE,
  resetToken = 0,
}: QueryBuilderProps) {
  const fields = useMemo(() => getQueryBuilderFields(resource, whitelist), [resource, whitelist]);
  const fieldByPath = useMemo(() => new Map(fields.map((field) => [field.path, field])), [fields]);
  const formatDate = useMemo(() => createDateOnlyFormatter(locale), [locale]);

  const titleId = useId();
  const descId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<QueryBuilderGroupDraft>(() => draftFromProtocolFilter(value));
  const [limitNotice, setLimitNotice] = useState<string | null>(null);

  const valueKey = queryBuilderKey(value);
  const lastEmittedKeyRef = useRef<string>(valueKey);
  const prevResetTokenRef = useRef<number>(resetToken);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Keyboard focus after adding or removing a node (WP2.8 review N3): `<target>:<node id>` of a
  // `data-qb-focus` control, focused once the draft that renders it is committed.
  const panelRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each committed `draft`.
  useEffect(() => {
    const key = pendingFocusRef.current;
    if (key === null || !panelRef.current) return;
    pendingFocusRef.current = null;
    for (const element of panelRef.current.querySelectorAll<HTMLElement>('[data-qb-focus]')) {
      if (element.dataset.qbFocus === key) {
        element.focus();
        return;
      }
    }
  }, [draft]);

  const clearPendingCommit = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  useEffect(() => clearPendingCommit, [clearPendingCommit]);

  // External value changes (navigation, toolbar Reset, URL change) rehydrate the draft.
  useEffect(() => {
    if (resetToken !== prevResetTokenRef.current) {
      prevResetTokenRef.current = resetToken;
      clearPendingCommit();
      setLimitNotice(null);
      setDraft(createGroupDraft('and', []));
      lastEmittedKeyRef.current = '';
      return;
    }
    if (valueKey !== lastEmittedKeyRef.current) {
      clearPendingCommit();
      setLimitNotice(null);
      setDraft(draftFromProtocolFilter(value));
      lastEmittedKeyRef.current = valueKey;
    }
  }, [value, valueKey, resetToken, clearPendingCommit]);

  const compiled = useMemo(
    () => compileQueryBuilderDraft(draft, fields, whitelist),
    [draft, fields, whitelist],
  );

  const externalNodeCount = useMemo(
    () => toFilterConditions(resource.table.filters, tableFilters).length,
    [resource.table.filters, tableFilters],
  );
  const totalDraftNodes = countDraftNodes(draft);

  const commitDraft = useCallback(
    (candidate: QueryBuilderGroupDraft, revertTo?: QueryBuilderGroupDraft): boolean => {
      clearPendingCommit();
      const nextCompiled = compileQueryBuilderDraft(candidate, fields, whitelist);
      if (
        nextCompiled.rejected !== undefined ||
        (nextCompiled.filter &&
          !fitsCombinedFilterLimits(resource.table.filters, tableFilters, nextCompiled.filter))
      ) {
        setLimitNotice('Filter limit reached. Remove or shorten a filter to add more.');
        if (revertTo) setDraft(revertTo);
        return false;
      }
      setLimitNotice(null);
      const nextKey = queryBuilderKey(nextCompiled.filter);
      lastEmittedKeyRef.current = nextKey;
      if (nextKey !== valueKey) {
        onChange(nextCompiled.filter);
      }
      return true;
    },
    [
      clearPendingCommit,
      fields,
      whitelist,
      resource.table.filters,
      tableFilters,
      valueKey,
      onChange,
    ],
  );

  // The debounce timer commits with the latest `commitDraft` (current quick filters and value),
  // not the one of the render that started it (WP2.8 review N6).
  const commitDraftRef = useRef(commitDraft);
  commitDraftRef.current = commitDraft;

  const updateDraftImmediate = useCallback(
    (updater: (current: QueryBuilderGroupDraft) => QueryBuilderGroupDraft) => {
      const previous = draftRef.current;
      const next = updater(previous);
      setDraft(next);
      commitDraft(next, previous);
    },
    [commitDraft],
  );

  const updateDraftDebounced = useCallback(
    (updater: (current: QueryBuilderGroupDraft) => QueryBuilderGroupDraft) => {
      const next = updater(draftRef.current);
      setDraft(next);
      clearPendingCommit();
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        commitDraftRef.current(draftRef.current);
      }, TEXT_COMMIT_DELAY_MS);
    },
    [clearPendingCommit],
  );

  const flushDebounced = useCallback(() => {
    if (timerRef.current !== undefined) {
      commitDraft(draftRef.current);
    }
  }, [commitDraft]);

  if (fields.length === 0) return null;

  const firstField = fields[0] as QueryBuilderFieldSpec;
  const activeCount = value ? countLeafConditions([value]) : 0;
  const canAddCondition = externalNodeCount + totalDraftNodes + 1 <= MAX_FILTERS;
  const canAddGroup = externalNodeCount + totalDraftNodes + 2 <= MAX_FILTERS;

  const handleAddCondition = (groupId: string) => {
    if (!canAddCondition) {
      setLimitNotice(`Maximum of ${MAX_FILTERS} filter nodes reached.`);
      return;
    }
    setLimitNotice(null);
    const condition = createConditionDraft(firstField);
    pendingFocusRef.current = `field:${condition.id}`;
    setDraft((current) => appendChildToGroup(current, groupId, condition));
  };

  const handleAddGroup = (groupId: string) => {
    if (!canAddGroup) {
      setLimitNotice(`Maximum of ${MAX_FILTERS} filter nodes reached.`);
      return;
    }
    setLimitNotice(null);
    const starter = createConditionDraft(firstField);
    pendingFocusRef.current = `field:${starter.id}`;
    setDraft((current) => appendChildToGroup(current, groupId, createGroupDraft('or', [starter])));
  };

  const handleReset = () => {
    clearPendingCommit();
    setLimitNotice(null);
    const empty = createGroupDraft('and', []);
    pendingFocusRef.current = `add:${empty.id}`;
    setDraft(empty);
    lastEmittedKeyRef.current = '';
    if (value !== undefined) onChange(undefined);
  };

  const handleRemoveNode = (nodeId: string) => {
    // Focus does not fall to `body`: the previous sibling's remove button, else the next one's,
    // else the parent group's "Add condition".
    const place = findParent(draftRef.current, nodeId);
    if (place) {
      const { parent, index } = place;
      const sibling = parent.children[index - 1] ?? parent.children[index + 1];
      pendingFocusRef.current = sibling ? `remove:${sibling.id}` : `add:${parent.id}`;
    }
    updateDraftImmediate((current) => removeNode(current, nodeId));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) flushDebounced();
        setOpen(nextOpen);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            className={cn('justify-between', activeCount > 0 && 'border-fila-primary/50')}
          />
        }
      >
        <ListFilterIcon
          data-icon="inline-start"
          aria-hidden
          className="text-fila-muted-foreground"
        />
        Filters
        {activeCount > 0 && (
          <Badge variant="secondary">
            {activeCount}
            <span className="sr-only"> active</span>
          </Badge>
        )}
      </PopoverTrigger>
      <PopoverContent
        ref={panelRef}
        align="start"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="flex w-[min(94vw,44rem)] flex-col gap-3 p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h4
              data-slot="query-builder-title"
              id={titleId}
              className="font-medium text-sm leading-none"
            >
              Advanced filters
            </h4>
            <p id={descId} className="text-fila-muted-foreground text-xs">
              {draft.children.length > 0
                ? 'Combine conditions with AND / OR groups.'
                : 'Add a condition or group to refine rows.'}
            </p>
          </div>
          {draft.children.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-fila-muted-foreground text-xs">Match</span>
              <Select
                items={MATCH_ITEMS}
                value={draft.operator}
                onValueChange={(next) => {
                  if (next === 'and' || next === 'or') {
                    updateDraftImmediate((current) => ({ ...current, operator: next }));
                  }
                }}
              >
                <SelectTrigger aria-label="Match" className="h-8 min-w-28 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MATCH_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {draft.children.length > 0 && (
          <ul className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto pr-1">
            {draft.children.map((node, index) => (
              <QueryBuilderNodeRow
                key={node.id}
                node={node}
                index={index}
                path={String(index + 1)}
                parentOperator={draft.operator}
                depth={1}
                resource={resource}
                fields={fields}
                fieldByPath={fieldByPath}
                errors={compiled.errors}
                formatDate={formatDate}
                canAddCondition={canAddCondition}
                canAddGroup={canAddGroup}
                onAddCondition={handleAddCondition}
                onAddGroup={handleAddGroup}
                onUpdateGroupOperator={(groupId, operator) =>
                  updateDraftImmediate((current) => updateGroupOperator(current, groupId, operator))
                }
                onUpdateConditionImmediate={(condId, updater) =>
                  updateDraftImmediate((current) => updateCondition(current, condId, updater))
                }
                onUpdateConditionDebounced={(condId, updater) =>
                  updateDraftDebounced((current) => updateCondition(current, condId, updater))
                }
                onFlush={flushDebounced}
                onRemoveNode={handleRemoveNode}
              />
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canAddCondition}
            data-qb-focus={`add:${draft.id}`}
            onClick={() => handleAddCondition(draft.id)}
          >
            <PlusIcon data-icon="inline-start" aria-hidden />
            Add condition
          </Button>
          {canNestGroup(1) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canAddGroup}
              onClick={() => handleAddGroup(draft.id)}
            >
              <FolderPlusIcon data-icon="inline-start" aria-hidden />
              Add group
            </Button>
          )}
          {draft.children.length > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
              Clear conditions
            </Button>
          )}
        </div>

        {limitNotice && (
          <p role="status" className="text-fila-muted-foreground text-xs">
            {limitNotice}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ── Draft tree pure updaters ────────────────────────────────────────────────────────────────────

function appendChildToGroup(
  group: QueryBuilderGroupDraft,
  targetGroupId: string,
  child: QueryBuilderNodeDraft,
): QueryBuilderGroupDraft {
  if (group.id === targetGroupId) {
    return { ...group, children: [...group.children, child] };
  }
  return {
    ...group,
    children: group.children.map((node) =>
      node.kind === 'group' ? appendChildToGroup(node, targetGroupId, child) : node,
    ),
  };
}

function updateGroupOperator(
  group: QueryBuilderGroupDraft,
  targetGroupId: string,
  operator: LogicalOperator,
): QueryBuilderGroupDraft {
  if (group.id === targetGroupId) {
    return { ...group, operator };
  }
  return {
    ...group,
    children: group.children.map((node) =>
      node.kind === 'group' ? updateGroupOperator(node, targetGroupId, operator) : node,
    ),
  };
}

function updateCondition(
  group: QueryBuilderGroupDraft,
  targetId: string,
  updater: (condition: QueryBuilderConditionDraft) => QueryBuilderConditionDraft,
): QueryBuilderGroupDraft {
  return {
    ...group,
    children: group.children.map((node) => {
      if (node.kind === 'condition') {
        return node.id === targetId ? updater(node) : node;
      }
      return updateCondition(node, targetId, updater);
    }),
  };
}

function findParent(
  group: QueryBuilderGroupDraft,
  targetId: string,
): { parent: QueryBuilderGroupDraft; index: number } | undefined {
  const index = group.children.findIndex((node) => node.id === targetId);
  if (index >= 0) return { parent: group, index };
  for (const node of group.children) {
    if (node.kind !== 'group') continue;
    const found = findParent(node, targetId);
    if (found) return found;
  }
  return undefined;
}

function removeNode(group: QueryBuilderGroupDraft, targetId: string): QueryBuilderGroupDraft {
  return {
    ...group,
    children: group.children
      .filter((node) => node.id !== targetId)
      .map((node) => (node.kind === 'group' ? removeNode(node, targetId) : node)),
  };
}

// ── Node renderer (condition row or nested group) ───────────────────────────────────────────────

interface QueryBuilderNodeRowProps {
  node: QueryBuilderNodeDraft;
  index: number;
  /** Position in the tree, for accessible names ("Condition 2.1", "Group 2"). */
  path: string;
  parentOperator: LogicalOperator;
  /** Protocol depth of the parent group (root = 1). */
  depth: number;
  resource: AnyResource;
  fields: readonly QueryBuilderFieldSpec[];
  fieldByPath: ReadonlyMap<string, QueryBuilderFieldSpec>;
  errors: Readonly<Record<string, string>>;
  formatDate: (value: DateOnly) => string;
  canAddCondition: boolean;
  canAddGroup: boolean;
  onAddCondition: (groupId: string) => void;
  onAddGroup: (groupId: string) => void;
  onUpdateGroupOperator: (groupId: string, operator: LogicalOperator) => void;
  onUpdateConditionImmediate: (
    condId: string,
    updater: (condition: QueryBuilderConditionDraft) => QueryBuilderConditionDraft,
  ) => void;
  onUpdateConditionDebounced: (
    condId: string,
    updater: (condition: QueryBuilderConditionDraft) => QueryBuilderConditionDraft,
  ) => void;
  onFlush: () => void;
  onRemoveNode: (nodeId: string) => void;
}

function QueryBuilderNodeRow(props: QueryBuilderNodeRowProps) {
  const { node, index, path, parentOperator, depth } = props;
  const combinator = index === 0 ? 'Where' : parentOperator.toUpperCase();

  if (node.kind === 'group') {
    const groupDepth = depth + 1;
    return (
      <li className="flex flex-col gap-2 rounded-fila-md border border-fila-border bg-fila-muted/30 p-3">
        <fieldset aria-label={`Group ${path}`} className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="min-w-10 font-medium text-fila-muted-foreground text-xs">
                {combinator}
              </span>
              <Select
                items={MATCH_ITEMS}
                value={node.operator}
                onValueChange={(next) => {
                  if (next === 'and' || next === 'or') {
                    props.onUpdateGroupOperator(node.id, next);
                  }
                }}
              >
                <SelectTrigger aria-label="Group match" className="h-8 min-w-28 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MATCH_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove group ${path}`}
              data-qb-focus={`remove:${node.id}`}
              onClick={() => props.onRemoveNode(node.id)}
            >
              <Trash2Icon aria-hidden />
            </Button>
          </div>

          {node.children.length > 0 && (
            <ul className="flex flex-col gap-2">
              {node.children.map((child, childIndex) => (
                <QueryBuilderNodeRow
                  key={child.id}
                  {...props}
                  node={child}
                  index={childIndex}
                  path={`${path}.${childIndex + 1}`}
                  parentOperator={node.operator}
                  depth={groupDepth}
                />
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!props.canAddCondition}
              data-qb-focus={`add:${node.id}`}
              onClick={() => props.onAddCondition(node.id)}
            >
              <PlusIcon data-icon="inline-start" aria-hidden />
              Add condition
            </Button>
            {canNestGroup(groupDepth) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!props.canAddGroup}
                onClick={() => props.onAddGroup(node.id)}
              >
                <FolderPlusIcon data-icon="inline-start" aria-hidden />
                Add group
              </Button>
            )}
          </div>
        </fieldset>
      </li>
    );
  }

  return (
    <ConditionRow
      condition={node}
      path={path}
      combinator={combinator}
      resource={props.resource}
      fields={props.fields}
      fieldByPath={props.fieldByPath}
      error={props.errors[node.id]}
      formatDate={props.formatDate}
      onUpdateImmediate={(updater) => props.onUpdateConditionImmediate(node.id, updater)}
      onUpdateDebounced={(updater) => props.onUpdateConditionDebounced(node.id, updater)}
      onFlush={props.onFlush}
      onRemove={() => props.onRemoveNode(node.id)}
    />
  );
}

// ── Condition row ───────────────────────────────────────────────────────────────────────────────

function ConditionRow({
  condition,
  path,
  combinator,
  resource,
  fields,
  fieldByPath,
  error,
  formatDate,
  onUpdateImmediate,
  onUpdateDebounced,
  onFlush,
  onRemove,
}: {
  condition: QueryBuilderConditionDraft;
  path: string;
  combinator: string;
  resource: AnyResource;
  fields: readonly QueryBuilderFieldSpec[];
  fieldByPath: ReadonlyMap<string, QueryBuilderFieldSpec>;
  error: string | undefined;
  formatDate: (value: DateOnly) => string;
  onUpdateImmediate: (
    updater: (condition: QueryBuilderConditionDraft) => QueryBuilderConditionDraft,
  ) => void;
  onUpdateDebounced: (
    updater: (condition: QueryBuilderConditionDraft) => QueryBuilderConditionDraft,
  ) => void;
  onFlush: () => void;
  onRemove: () => void;
}) {
  const spec = fieldByPath.get(condition.field) ?? (fields[0] as QueryBuilderFieldSpec);
  const errorId = useId();
  const fieldItems = useMemo(
    () => fields.map((field) => ({ value: field.path, label: field.label })),
    [fields],
  );
  const operatorItems = useMemo(
    () =>
      spec.operators.map((op) => ({
        value: op,
        label: QUERY_BUILDER_OPERATOR_LABELS[op],
      })),
    [spec.operators],
  );

  const handleFieldChange = (nextPath: string | null) => {
    if (!nextPath) return;
    const nextSpec = fieldByPath.get(nextPath);
    if (!nextSpec) return;
    onUpdateImmediate((current) => {
      const nextOperator = nextSpec.operators.includes(current.operator)
        ? current.operator
        : (nextSpec.operators[0] as FilterOperator);
      return {
        ...current,
        field: nextPath,
        operator: nextOperator,
        value: defaultDraftValue(nextOperator),
      };
    });
  };

  const handleOperatorChange = (nextOp: string | null) => {
    if (!nextOp || !spec.operators.includes(nextOp as FilterOperator)) return;
    const operator = nextOp as FilterOperator;
    onUpdateImmediate((current) => {
      const sameShape = operatorValueShape(current.operator) === operatorValueShape(operator);
      return {
        ...current,
        operator,
        value: sameShape ? current.value : defaultDraftValue(operator),
      };
    });
  };

  return (
    <li className="flex flex-col gap-1">
      {/* Fixed names per control; the group tells rows apart (WP2.8 review N2). */}
      <fieldset
        aria-label={`Condition ${path}`}
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        <span className="min-w-10 font-medium text-fila-muted-foreground text-xs">
          {combinator}
        </span>

        <Select items={fieldItems} value={spec.path} onValueChange={handleFieldChange}>
          <SelectTrigger
            aria-label="Field"
            data-qb-focus={`field:${condition.id}`}
            className="h-8 min-w-32 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {fieldItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={operatorItems}
          value={condition.operator}
          onValueChange={handleOperatorChange}
        >
          <SelectTrigger aria-label="Operator" className="h-8 min-w-32 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {operatorItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <ConditionValueEditor
          resource={resource}
          spec={spec}
          operator={condition.operator}
          value={condition.value}
          invalid={Boolean(error)}
          describedBy={error ? errorId : undefined}
          formatDate={formatDate}
          onChangeImmediate={(nextValue) =>
            onUpdateImmediate((current) => ({ ...current, value: nextValue }))
          }
          onChangeDebounced={(nextValue) =>
            onUpdateDebounced((current) => ({ ...current, value: nextValue }))
          }
          onFlush={onFlush}
        />

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove condition ${path}`}
          data-qb-focus={`remove:${condition.id}`}
          onClick={onRemove}
        >
          <Trash2Icon aria-hidden />
        </Button>
      </fieldset>
      {error && (
        <p id={errorId} role="alert" className="pl-12 text-fila-destructive text-xs">
          {error}
        </p>
      )}
    </li>
  );
}

// ── Value editors by field type & operator ──────────────────────────────────────────────────────

function ConditionValueEditor({
  resource,
  spec,
  operator,
  value,
  invalid,
  describedBy,
  formatDate,
  onChangeImmediate,
  onChangeDebounced,
  onFlush,
}: {
  resource: AnyResource;
  spec: QueryBuilderFieldSpec;
  operator: FilterOperator;
  value: QueryBuilderDraftValue;
  invalid: boolean;
  /** Id of the row's error message (`aria-describedby`). */
  describedBy: string | undefined;
  formatDate: (value: DateOnly) => string;
  onChangeImmediate: (value: QueryBuilderDraftValue) => void;
  onChangeDebounced: (value: QueryBuilderDraftValue) => void;
  onFlush: () => void;
}) {
  const shape = operatorValueShape(operator);
  if (shape === 'none') return null;

  const { field } = spec;

  if (field.type === 'boolean') {
    const current = typeof value === 'string' && value !== '' ? value : '';
    return (
      <Select
        items={BOOLEAN_ITEMS}
        value={current}
        onValueChange={(next) => onChangeImmediate(typeof next === 'string' ? next : '')}
      >
        <SelectTrigger
          aria-label="Value"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="h-8 min-w-28 text-xs"
        >
          <SelectValue placeholder="Select…" />
        </SelectTrigger>
        <SelectContent>
          {BOOLEAN_ITEMS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (field.type === 'enum') {
    const options = spec.options ?? [];
    if (shape === 'list') {
      const selected = Array.isArray(value) ? (value as readonly string[]) : [];
      return (
        <EnumMultiValueEditor
          label={spec.label}
          options={options}
          value={selected}
          onChange={onChangeImmediate}
        />
      );
    }
    const items = options.map((opt) => ({ value: String(opt.value), label: opt.label }));
    const current = typeof value === 'string' ? value : '';
    return (
      <Select
        items={items}
        value={current}
        onValueChange={(next) => onChangeImmediate(typeof next === 'string' ? next : '')}
      >
        <SelectTrigger
          aria-label="Value"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="h-8 min-w-32 text-xs"
        >
          <SelectValue placeholder="Select…" />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (field.type === 'date' || field.type === 'datetime') {
    if (shape === 'range') {
      const [rawFrom = '', rawTo = ''] = Array.isArray(value) ? value : ['', ''];
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <DateScalarEditor
            ariaPrefix="From date"
            placeholder="From"
            value={rawFrom}
            invalid={invalid}
            describedBy={describedBy}
            formatDate={formatDate}
            onChangeImmediate={(next) => onChangeImmediate([next, rawTo])}
            onChangeDebounced={(next) => onChangeDebounced([next, rawTo])}
            onFlush={onFlush}
          />
          <span className="text-fila-muted-foreground text-xs" aria-hidden>
            –
          </span>
          <DateScalarEditor
            ariaPrefix="To date"
            placeholder="To"
            value={rawTo}
            invalid={invalid}
            describedBy={describedBy}
            formatDate={formatDate}
            onChangeImmediate={(next) => onChangeImmediate([rawFrom, next])}
            onChangeDebounced={(next) => onChangeDebounced([rawFrom, next])}
            onFlush={onFlush}
          />
        </div>
      );
    }
    return (
      <DateScalarEditor
        ariaPrefix="Value"
        placeholder="Pick a date"
        value={typeof value === 'string' ? value : ''}
        invalid={invalid}
        describedBy={describedBy}
        formatDate={formatDate}
        onChangeImmediate={onChangeImmediate}
        onChangeDebounced={onChangeDebounced}
        onFlush={onFlush}
      />
    );
  }

  if (field.type === 'id' && spec.relation) {
    const selected =
      shape === 'list'
        ? Array.isArray(value)
          ? (value as readonly string[])
          : []
        : typeof value === 'string' && value !== ''
          ? [value]
          : [];
    return (
      <RelationValueEditor
        resource={resource}
        relation={spec.relation}
        label={spec.label}
        multiple={shape === 'list'}
        value={selected}
        onChange={(next) => {
          if (shape === 'list') onChangeImmediate(next);
          else onChangeImmediate(next[0] ?? '');
        }}
      />
    );
  }

  if (shape === 'list') {
    const items = Array.isArray(value) ? (value as readonly string[]) : [];
    return <MultiValueInput spec={spec} value={items} onChange={onChangeImmediate} />;
  }

  if (shape === 'range') {
    const [rawFrom = '', rawTo = ''] = Array.isArray(value) ? value : ['', ''];
    const inputMode =
      field.numberKind === 'int' || field.numberKind === 'bigint' ? 'numeric' : 'decimal';
    return (
      <div className="flex items-center gap-1.5">
        <Input
          type="text"
          inputMode={inputMode}
          aria-label="From value"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder="Min"
          className="h-8 w-24 text-xs"
          value={rawFrom}
          onChange={(event) => onChangeDebounced([event.target.value, rawTo])}
          onBlur={onFlush}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onFlush();
          }}
        />
        <span className="text-fila-muted-foreground text-xs" aria-hidden>
          –
        </span>
        <Input
          type="text"
          inputMode={inputMode}
          aria-label="To value"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder="Max"
          className="h-8 w-24 text-xs"
          value={rawTo}
          onChange={(event) => onChangeDebounced([rawFrom, event.target.value])}
          onBlur={onFlush}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onFlush();
          }}
        />
      </div>
    );
  }

  // Scalar input: string, number, or non-relation id.
  const textValue = typeof value === 'string' ? value : '';
  const isString = field.type === 'string';
  const inputMode =
    field.type === 'number'
      ? field.numberKind === 'int' || field.numberKind === 'bigint'
        ? 'numeric'
        : 'decimal'
      : field.type === 'id' && field.idCodec?.kind === 'int'
        ? 'numeric'
        : undefined;
  const placeholder =
    field.type === 'number' ? 'Enter number…' : field.type === 'id' ? 'Enter ID…' : 'Enter value…';

  return (
    <Input
      type="text"
      inputMode={inputMode}
      aria-label="Value"
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      placeholder={placeholder}
      className="h-8 min-w-32 flex-1 text-xs"
      value={textValue}
      onChange={(event) =>
        onChangeDebounced(isString ? boundSearchInput(event.target.value) : event.target.value)
      }
      onBlur={onFlush}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onFlush();
      }}
    />
  );
}

/** Date picker for `YYYY-MM-DD`, preserving hydrated ISO instants as an editable input. */
function DateScalarEditor({
  ariaPrefix,
  placeholder,
  value,
  invalid,
  describedBy,
  formatDate,
  onChangeImmediate,
  onChangeDebounced,
  onFlush,
}: {
  ariaPrefix: string;
  placeholder: string;
  value: string;
  invalid: boolean;
  describedBy: string | undefined;
  formatDate: (value: DateOnly) => string;
  onChangeImmediate: (next: string) => void;
  onChangeDebounced: (next: string) => void;
  onFlush: () => void;
}) {
  if (value !== '' && !isDateOnly(value)) {
    return (
      <Input
        type="text"
        aria-label={ariaPrefix}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        placeholder={placeholder}
        className="h-8 w-44 text-xs"
        value={value}
        onChange={(event) => onChangeDebounced(event.target.value)}
        onBlur={onFlush}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onFlush();
        }}
      />
    );
  }
  const dateOnly = isDateOnly(value) ? value : null;
  return (
    <DatePicker
      aria-label={dateOnly ? `${ariaPrefix}: ${formatDate(dateOnly)}` : ariaPrefix}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      placeholder={placeholder}
      calendarLabel={`${ariaPrefix}: choose a date`}
      className="h-8 w-auto min-w-32 text-xs"
      formatDate={formatDate}
      value={dateOnly}
      onValueChange={(next) => onChangeImmediate(next ?? '')}
    />
  );
}

/** Multi-select popover for `enum` fields with `in` / `nin`. */
function EnumMultiValueEditor({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly SelectOption[];
  value: readonly string[];
  onChange: (next: readonly string[]) => void;
}) {
  const selected = new Set(value);
  const atLimit = value.length >= MAX_IN_VALUES;
  const selectedLabels = options
    .filter((option) => selected.has(String(option.value)))
    .map((option) => option.label);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm" className="h-8 min-w-32 justify-between text-xs" />
        }
      >
        <span className="sr-only">Value: </span>
        {selectedLabels.length === 0 ? (
          <span className="text-fila-muted-foreground">Select…</span>
        ) : selectedLabels.length === 1 ? (
          <span className="max-w-32 truncate">{selectedLabels[0]}</span>
        ) : (
          <Badge variant="secondary">
            {selectedLabels.length}
            <span className="sr-only"> selected</span>
          </Badge>
        )}
        <ChevronDownIcon
          data-icon="inline-end"
          aria-hidden
          className="text-fila-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-2" aria-label={`${label} values`}>
        <div className="flex flex-col gap-1">
          {atLimit && (
            <p role="status" className="px-1 text-fila-muted-foreground text-xs">
              Maximum of {MAX_IN_VALUES} values reached.
            </p>
          )}
          <fieldset className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
            <legend className="sr-only">{label}</legend>
            {options.map((option) => {
              const key = String(option.value);
              const checked = selected.has(key);
              const disabled = !checked && atLimit;
              return (
                // biome-ignore lint/a11y/noLabelWithoutControl: Base UI Checkbox renders role="checkbox" inside the label.
                <label
                  data-slot="query-builder-option"
                  key={key}
                  className={cn(
                    'flex items-center gap-2 rounded-fila-md px-1.5 py-1 text-xs',
                    disabled
                      ? 'cursor-not-allowed opacity-50'
                      : 'cursor-pointer hover:bg-fila-muted',
                  )}
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={(next) => {
                      if (next) {
                        if (checked || atLimit) return;
                        onChange([...value, key]);
                      } else {
                        onChange(value.filter((item) => item !== key));
                      }
                    }}
                  />
                  <span className="truncate">{option.label}</span>
                </label>
              );
            })}
          </fieldset>
          {value.length > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>
              Clear
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Tag/list editor for `string`, `number`, and non-relation `id` fields with `in` / `nin`. */
function MultiValueInput({
  spec,
  value,
  onChange,
}: {
  spec: QueryBuilderFieldSpec;
  value: readonly string[];
  onChange: (next: readonly string[]) => void;
}) {
  const [entry, setEntry] = useState('');
  const [itemError, setItemError] = useState<string | null>(null);
  const atLimit = value.length >= MAX_IN_VALUES;
  const isString = spec.field.type === 'string';

  const commitEntry = () => {
    if (atLimit) return;
    const raw = isString ? boundSearchInput(entry) : entry.trim();
    if (raw === '') return;
    const parsed = parseScalarForField(spec.field, raw);
    if (!parsed.ok) {
      setItemError(parsed.error);
      return;
    }
    const canonical = String(parsed.value);
    if (!value.includes(canonical)) {
      onChange([...value, canonical]);
    }
    setItemError(null);
    setEntry('');
  };

  return (
    <div className="flex min-w-44 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        {value.map((item) => (
          <Badge key={item} variant="secondary" className="gap-1 text-xs">
            <span className="max-w-32 truncate">{item}</span>
            <button
              data-slot="query-builder-chip-button"
              type="button"
              aria-label={`Remove ${item}`}
              className="rounded-xs opacity-70 hover:opacity-100"
              onClick={() => onChange(value.filter((existing) => existing !== item))}
            >
              <XIcon className="size-3" aria-hidden />
            </button>
          </Badge>
        ))}
        <div className="flex items-center gap-1">
          <Input
            type="text"
            aria-label="Add value"
            aria-invalid={Boolean(itemError) || undefined}
            disabled={atLimit}
            placeholder={atLimit ? `Max ${MAX_IN_VALUES}` : 'Add value…'}
            className="h-8 w-28 text-xs"
            value={entry}
            onChange={(event) => {
              setItemError(null);
              setEntry(isString ? boundSearchInput(event.target.value) : event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitEntry();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={atLimit || entry.trim() === ''}
            onClick={commitEntry}
          >
            Add
          </Button>
        </div>
      </div>
      {atLimit && (
        <p role="status" className="text-fila-muted-foreground text-xs">
          Maximum of {MAX_IN_VALUES} values reached.
        </p>
      )}
      {itemError && (
        <p role="alert" className="text-fila-destructive text-xs">
          {itemError}
        </p>
      )}
    </div>
  );
}

/** Searchable `belongsTo` picker for `id` foreign keys in `queryBuilder`. */
function RelationValueEditor({
  resource,
  relation,
  label,
  multiple,
  value,
  onChange,
}: {
  resource: AnyResource;
  relation: string;
  label: string;
  multiple: boolean;
  value: readonly string[];
  onChange: (next: readonly string[]) => void;
}) {
  const dataProvider = useDataProvider()();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { draft, setDraft } = useDebouncedInput(query, setQuery, {});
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

  const missing = value.filter((id) => !known.has(id) && !asked.has(id));
  const labels = useQuery({
    queryKey: ['fila-ts', 'qb-options', resource.name, relation, 'ids', missing],
    queryFn: async ({ signal }) => ({
      ids: missing,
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
    queryKey: ['fila-ts', 'qb-options', resource.name, relation, 'search', query],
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
    for (const id of value) {
      seen.add(id);
      list.push({ value: id, label: known.get(id) ?? `#${id}` });
    }
    for (const option of results.data ?? []) {
      const key = String(option.value);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ value: key, label: option.label });
    }
    return list;
  }, [value, known, results.data]);

  const selectedLabels = value.map((id) => known.get(id) ?? `#${id}`);
  const atLimit = multiple && value.length >= MAX_IN_VALUES;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm" className="h-8 min-w-32 justify-between text-xs" />
        }
      >
        <span className="sr-only">Value: </span>
        {selectedLabels.length === 0 ? (
          <span className="text-fila-muted-foreground">Select…</span>
        ) : selectedLabels.length === 1 ? (
          <span className="max-w-32 truncate">{selectedLabels[0]}</span>
        ) : (
          <Badge variant="secondary">
            {selectedLabels.length}
            <span className="sr-only"> selected</span>
          </Badge>
        )}
        <ChevronDownIcon
          data-icon="inline-end"
          aria-hidden
          className="text-fila-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-2" aria-label={label}>
        <div className="flex flex-col gap-1.5">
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
          {atLimit && (
            <p role="status" className="px-1 text-fila-muted-foreground text-xs">
              Maximum of {MAX_IN_VALUES} values reached.
            </p>
          )}
          {results.isError ? (
            <p role="alert" className="px-1 py-2 text-fila-destructive text-xs">
              Could not load the options.
            </p>
          ) : results.isPending && open ? (
            <p role="status" className="px-1 py-2 text-fila-muted-foreground text-xs">
              Loading…
            </p>
          ) : options.length === 0 ? (
            <p className="px-1 py-2 text-fila-muted-foreground text-xs">No options</p>
          ) : multiple ? (
            <fieldset className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              <legend className="sr-only">{label}</legend>
              {options.map((option) => {
                const key = String(option.value);
                const checked = value.includes(key);
                const disabled = !checked && atLimit;
                return (
                  // biome-ignore lint/a11y/noLabelWithoutControl: Base UI Checkbox renders role="checkbox" inside the label.
                  <label
                    data-slot="query-builder-option"
                    key={key}
                    className={cn(
                      'flex items-center gap-2 rounded-fila-md px-1.5 py-1 text-xs',
                      disabled
                        ? 'cursor-not-allowed opacity-50'
                        : 'cursor-pointer hover:bg-fila-muted',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={(next) => {
                        if (next) {
                          if (checked || atLimit) return;
                          onChange([...value, key]);
                        } else {
                          onChange(value.filter((item) => item !== key));
                        }
                      }}
                    />
                    <span className="truncate">{option.label}</span>
                  </label>
                );
              })}
            </fieldset>
          ) : (
            // `eq` / `ne` pick one value: radio semantics, not checkboxes (WP2.8 review N4).
            <RadioGroup
              aria-label={label}
              value={value[0] ?? null}
              onValueChange={(next) => onChange(typeof next === 'string' ? [next] : [])}
              className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
            >
              {options.map((option) => {
                const key = String(option.value);
                return (
                  // biome-ignore lint/a11y/noLabelWithoutControl: Base UI Radio renders role="radio" inside the label.
                  <label
                    data-slot="query-builder-option"
                    key={key}
                    className="flex cursor-pointer items-center gap-2 rounded-fila-md px-1.5 py-1 text-xs hover:bg-fila-muted"
                  >
                    <RadioGroupItem value={key} />
                    <span className="truncate">{option.label}</span>
                  </label>
                );
              })}
            </RadioGroup>
          )}
          {value.length > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>
              Clear
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
