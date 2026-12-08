'use client';

import { type FormRootNode, flattenSchema, type SectionNode } from '@fila-ts/core';
import { cn } from 'cn';
import { ChevronDownIcon } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { Card, CardContent, CardDescription, CardHeader } from '../ui/card.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible.tsx';
import { gridColumnsClass } from './grid.ts';
import { SchemaIcon } from './schema-icon.tsx';

export interface SchemaSectionProps<L extends { readonly type: string }, C> {
  readonly node: SectionNode<L, C>;
  readonly getLeafId?: ((leaf: L) => string) | undefined;
  readonly revealLeaf?: { readonly id: string; readonly seq: number } | null | undefined;
  readonly keepMounted: boolean;
  readonly icons?: FilaIconRegistry | undefined;
  readonly children: ReactNode;
}

/**
 * Renders a `@fila-ts/core` `SectionNode`: titled card, plain card (without heading), `aside`
 * split layout, or `collapsible`/`collapsed` disclosure with `keepMounted` support for forms.
 * Headings are `h2`: the page title is the only `h1` (axe `heading-order`).
 */
export function SchemaSection<L extends { readonly type: string }, C>({
  node,
  getLeafId,
  revealLeaf,
  keepMounted,
  icons,
  children,
}: SchemaSectionProps<L, C>) {
  const headingId = useId();
  const isCollapsible = Boolean(node.collapsible || node.collapsed);
  const [open, setOpen] = useState(!node.collapsed);
  const lastRevealSeqRef = useRef<number | null>(null);

  const leafIds = useMemo(() => {
    if (!getLeafId || !isCollapsible) return null;
    const ids = new Set<string>();
    for (const leaf of flattenSchema(node.schema as readonly FormRootNode<L, C>[])) {
      ids.add(getLeafId(leaf));
    }
    return ids;
  }, [getLeafId, isCollapsible, node.schema]);

  // Auto-expand a collapsed section when form submission focuses an errored field inside it.
  useEffect(() => {
    if (!revealLeaf || !leafIds || revealLeaf.seq === lastRevealSeqRef.current) return;
    lastRevealSeqRef.current = revealLeaf.seq;
    if (leafIds.has(revealLeaf.id)) {
      setOpen(true);
    }
  }, [leafIds, revealLeaf]);

  const gridClass = cn('grid gap-4', gridColumnsClass(node.columns));
  const hasHeader = Boolean(node.heading || node.description || node.icon || isCollapsible);

  const body = <div className={gridClass}>{children}</div>;

  if (node.aside) {
    const headingContent = (
      <div className="flex flex-col gap-1">
        {(node.heading || node.icon || isCollapsible) && (
          <h2
            data-slot="schema-section-title"
            id={headingId}
            className="font-fila-heading font-medium text-base leading-snug"
          >
            {isCollapsible ? (
              <CollapsibleTrigger
                render={
                  <button
                    data-slot="schema-section-trigger"
                    type="button"
                    className="flex w-full items-center justify-between gap-2 rounded-fila-md text-left outline-none hover:text-fila-foreground/80 focus-visible:ring-3 focus-visible:ring-fila-ring/50"
                  />
                }
              >
                <span className="inline-flex items-center gap-2">
                  <SchemaIcon
                    name={node.icon}
                    icons={icons}
                    className="text-fila-muted-foreground"
                  />
                  <span>{node.heading ?? 'Details'}</span>
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    'size-4 shrink-0 text-fila-muted-foreground transition-transform duration-150',
                    open && 'rotate-180',
                  )}
                />
              </CollapsibleTrigger>
            ) : (
              <span className="inline-flex items-center gap-2">
                <SchemaIcon name={node.icon} icons={icons} className="text-fila-muted-foreground" />
                {node.heading}
              </span>
            )}
          </h2>
        )}
        {node.description && (
          <p className="text-fila-muted-foreground text-sm">{node.description}</p>
        )}
      </div>
    );

    const cardContent = (
      <Card>
        <CardContent>{body}</CardContent>
      </Card>
    );

    if (isCollapsible) {
      return (
        <Collapsible
          open={open}
          onOpenChange={setOpen}
          data-slot="schema-section"
          data-aside="true"
          className="grid grid-cols-1 gap-4 lg:grid-cols-3"
        >
          <div className="min-w-0 lg:col-span-1">{headingContent}</div>
          <div className="min-w-0 lg:col-span-2">
            <CollapsibleContent keepMounted={keepMounted} className="[&[hidden]]:hidden">
              {cardContent}
            </CollapsibleContent>
          </div>
        </Collapsible>
      );
    }

    return (
      <section
        aria-labelledby={node.heading ? headingId : undefined}
        data-slot="schema-section"
        data-aside="true"
        className="grid grid-cols-1 gap-4 lg:grid-cols-3"
      >
        <div className="min-w-0 lg:col-span-1">{headingContent}</div>
        <div className="min-w-0 lg:col-span-2">{cardContent}</div>
      </section>
    );
  }

  if (isCollapsible) {
    return (
      <Collapsible open={open} onOpenChange={setOpen} data-slot="schema-section">
        <Card>
          <CardHeader>
            <h2
              data-slot="schema-section-title"
              id={headingId}
              className="font-fila-heading font-medium text-base leading-snug"
            >
              <CollapsibleTrigger
                render={
                  <button
                    data-slot="schema-section-trigger"
                    type="button"
                    className="flex w-full items-center justify-between gap-2 rounded-fila-md text-left outline-none hover:text-fila-foreground/80 focus-visible:ring-3 focus-visible:ring-fila-ring/50"
                  />
                }
              >
                <span className="inline-flex items-center gap-2">
                  <SchemaIcon
                    name={node.icon}
                    icons={icons}
                    className="text-fila-muted-foreground"
                  />
                  <span>{node.heading ?? 'Details'}</span>
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    'size-4 shrink-0 text-fila-muted-foreground transition-transform duration-150',
                    open && 'rotate-180',
                  )}
                />
              </CollapsibleTrigger>
            </h2>
            {node.description && <CardDescription>{node.description}</CardDescription>}
          </CardHeader>
          <CollapsibleContent keepMounted={keepMounted} className="[&[hidden]]:hidden">
            <CardContent>{body}</CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    );
  }

  return (
    <Card
      data-slot="schema-section"
      role={node.heading ? 'region' : undefined}
      aria-labelledby={node.heading ? headingId : undefined}
    >
      {hasHeader && (
        <CardHeader>
          {(node.heading || node.icon) && (
            <h2
              id={headingId}
              data-slot="card-title"
              className="flex items-center gap-2 font-fila-heading font-medium text-base leading-snug"
            >
              <SchemaIcon name={node.icon} icons={icons} className="text-fila-muted-foreground" />
              {node.heading}
            </h2>
          )}
          {node.description && <CardDescription>{node.description}</CardDescription>}
        </CardHeader>
      )}
      <CardContent>{body}</CardContent>
    </Card>
  );
}
