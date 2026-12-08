'use client';

import { Tabs } from '@base-ui/react/tabs';
import type { SchemaNode, TabNode, TabsNode } from '@fila-ts/core';
import { cn } from 'cn';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { Badge } from '../ui/badge.tsx';
import { leavesOf, type NodeVisibility } from './form-state.ts';
import { gridColumnsClass } from './grid.ts';
import { SchemaIcon } from './schema-icon.tsx';

export interface SchemaTabsProps<L extends { readonly type: string }, C> {
  readonly node: TabsNode<L, C>;
  readonly nodeKey: string;
  readonly isNodeVisible: NodeVisibility<L, C>;
  readonly getLeafId?: ((leaf: L) => string) | undefined;
  readonly errorLeafIds?: ReadonlySet<string> | undefined;
  readonly revealLeaf?: { readonly id: string; readonly seq: number } | null | undefined;
  readonly keepMounted: boolean;
  readonly icons?: FilaIconRegistry | undefined;
  readonly renderNodes: (nodes: readonly SchemaNode<L, C>[], prefix: string) => ReactNode;
}

interface VisibleTab<L extends { readonly type: string }, C> {
  readonly key: string;
  readonly tab: TabNode<L, C>;
  readonly leafIds: ReadonlySet<string> | null;
}

/**
 * Renders a `@fila-ts/core` `TabsNode` on Base UI `Tabs`.
 *
 * When `keepMounted` is true (forms), inactive panels remain mounted in the DOM (hidden via
 * `hidden`), so fields in inactive tabs stay registered, validated and submitted (protocol §14.1).
 * Tabs with errored fields show a badge, and `revealLeaf` switches to the tab holding a focused
 * validation error.
 */
export function SchemaTabs<L extends { readonly type: string }, C>({
  node,
  nodeKey,
  isNodeVisible,
  getLeafId,
  errorLeafIds,
  revealLeaf,
  keepMounted,
  icons,
  renderNodes,
}: SchemaTabsProps<L, C>) {
  const visibleTabs = useMemo<VisibleTab<L, C>[]>(() => {
    const list: VisibleTab<L, C>[] = [];
    node.tabs.forEach((tab, index) => {
      const leaves = leavesOf(tab.schema);
      if (!isNodeVisible(tab, leaves)) return;
      const key = tab.key ?? `${nodeKey}.tabs.${index}`;
      const leafIds = getLeafId ? new Set(leaves.map(getLeafId)) : null;
      list.push({ key, tab, leafIds });
    });
    return list;
  }, [getLeafId, isNodeVisible, node.tabs, nodeKey]);

  const [selectedKey, setSelectedKey] = useState<string>(() => visibleTabs[0]?.key ?? '');
  const lastRevealSeqRef = useRef<number | null>(null);

  const activeKey = visibleTabs.some((item) => item.key === selectedKey)
    ? selectedKey
    : (visibleTabs[0]?.key ?? '');

  useEffect(() => {
    if (!revealLeaf || revealLeaf.seq === lastRevealSeqRef.current) return;
    lastRevealSeqRef.current = revealLeaf.seq;
    const match = visibleTabs.find((item) => item.leafIds?.has(revealLeaf.id));
    if (match) {
      setSelectedKey(match.key);
    }
  }, [revealLeaf, visibleTabs]);

  if (visibleTabs.length === 0) return null;

  return (
    <Tabs.Root
      data-slot="schema-tabs"
      value={activeKey}
      onValueChange={(next) => {
        if (typeof next === 'string') setSelectedKey(next);
      }}
      className="flex flex-col gap-4"
    >
      <Tabs.List
        data-slot="schema-tabs-list"
        className="inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-fila-lg bg-fila-muted p-1 text-fila-muted-foreground"
      >
        {visibleTabs.map(({ key, tab, leafIds }) => {
          let errorCount = 0;
          if (errorLeafIds && errorLeafIds.size > 0 && leafIds) {
            for (const id of leafIds) {
              if (errorLeafIds.has(id)) errorCount++;
            }
          }
          return (
            <Tabs.Tab
              key={key}
              value={key}
              data-slot="schema-tab"
              className={cn(
                // `text-fila-foreground/70`, not `text-fila-muted-foreground`: the list is `bg-fila-muted` (WCAG AA).
                'inline-flex items-center gap-1.5 rounded-fila-md px-3 py-1.5 font-medium text-fila-foreground/70 text-sm outline-none transition-colors',
                'hover:text-fila-foreground focus-visible:ring-3 focus-visible:ring-fila-ring/50',
                'data-active:bg-fila-background data-active:text-fila-foreground data-active:shadow-xs',
              )}
            >
              <SchemaIcon name={tab.icon} icons={icons} />
              <span>{tab.label}</span>
              {errorCount > 0 && (
                <Badge
                  variant="destructive"
                  className="h-4 min-w-4 px-1 text-[10px]"
                  aria-label={`${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`}
                >
                  {errorCount}
                </Badge>
              )}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>

      {visibleTabs.map(({ key, tab }) => (
        <Tabs.Panel
          key={key}
          value={key}
          keepMounted={keepMounted}
          data-slot="schema-tab-panel"
          className="outline-none focus-visible:ring-3 focus-visible:ring-fila-ring/50 [&[hidden]]:hidden"
        >
          <div className={cn('grid gap-4', gridColumnsClass(tab.columns))}>
            {renderNodes(tab.schema, key)}
          </div>
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
