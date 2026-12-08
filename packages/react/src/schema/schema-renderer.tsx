'use client';

import {
  type ColumnSpan,
  type FormRootNode,
  type GridColumns,
  isLayoutNode,
  type LayoutNode,
  type SchemaNode,
  type WizardNode,
} from '@fila-ts/core';
import { cn } from 'cn';
import type { ReactNode } from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { leavesOf, type NodeVisibility } from './form-state.ts';
import { columnSpanClass, gridColumnsClass } from './grid.ts';
import { SchemaSection } from './schema-section.tsx';
import { SchemaTabs } from './schema-tabs.tsx';
import { SchemaWizard, type SchemaWizardConfig } from './schema-wizard.tsx';

export interface SchemaRendererProps<L extends { readonly type: string }, C> {
  /** Root schema nodes: leaves and/or layout nodes (`wizard` allowed only as the sole root). */
  readonly nodes: readonly FormRootNode<L, C>[];
  /**
   * Whether a layout node, tab or wizard step is shown: `formNodeVisibility(states)` in forms
   * (fixed-point field states), `closureNodeVisibility(context)` in infolists.
   */
  readonly isNodeVisible: NodeVisibility<L, C>;
  /** Renders one leaf node. Return `null`/`undefined`/`false` to omit it (no empty grid cell). */
  readonly renderLeaf: (leaf: L, index: number) => ReactNode;
  /** Stable React key for a leaf node. */
  readonly getLeafKey: (leaf: L, index: number) => string;
  /**
   * Optional leaf identifier (e.g. `field.name`), used to show error counts on tabs/wizard steps
   * and auto-reveal containers when `revealLeaf` targets a hidden/collapsed field.
   */
  readonly getLeafId?: (leaf: L) => string;
  /** Leaf IDs currently in an error state (displays badges on tabs and wizard steps). */
  readonly errorLeafIds?: ReadonlySet<string>;
  /** Request to switch tabs / expand collapsed sections / jump wizard steps to show a leaf. */
  readonly revealLeaf?: { readonly id: string; readonly seq: number } | null;
  /** Keep inactive tab panels, collapsed sections and wizard steps mounted in DOM. Default `false`. */
  readonly keepMounted?: boolean;
  /** Grid columns for the root container (default: 1-column stack). */
  readonly columns?: GridColumns;
  /** Optional icon registry override (defaults to `<FilaPanel>` registry or built-in defaults). */
  readonly icons?: FilaIconRegistry;
  /** Wizard validation and footer controls (used by forms and action modals). */
  readonly wizard?: SchemaWizardConfig<L>;
  readonly className?: string;
}

/** Whether a schema starts with a single root `wizard` node. */
export function isWizardSchema<L extends { readonly type: string }, C>(
  nodes: readonly FormRootNode<L, C>[],
): nodes is readonly [WizardNode<L, C>] {
  return (
    nodes.length === 1 &&
    nodes[0] !== undefined &&
    isLayoutNode(nodes[0]) &&
    nodes[0].type === 'wizard'
  );
}

/**
 * Whether a schema uses self-contained surface layouts (`section`, `tabs`, `wizard`) at the root,
 * so host containers (`ResourceForm`, `ResourceInfolist`) avoid double-wrapping them in a `Card`.
 */
export function hasSurfaceLayout<L extends { readonly type: string }, C>(
  nodes: readonly FormRootNode<L, C>[],
): boolean {
  return nodes.some(
    (node) =>
      isLayoutNode(node) &&
      (node.type === 'section' || node.type === 'tabs' || node.type === 'wizard'),
  );
}

function readColumnSpan(node: unknown): ColumnSpan | undefined {
  if (typeof node === 'object' && node !== null && 'columnSpan' in node) {
    return (node as { readonly columnSpan?: ColumnSpan }).columnSpan;
  }
  return undefined;
}

/**
 * Shared layout renderer for `@fila-ts/core` `SchemaNode` trees: `section`, `grid`, `fieldset`,
 * `tabs`, and root `wizard`. Reused by `ResourceForm`, `ResourceInfolist` and action modals.
 */
export function SchemaRenderer<L extends { readonly type: string }, C>({
  nodes,
  isNodeVisible,
  renderLeaf,
  getLeafKey,
  getLeafId,
  errorLeafIds,
  revealLeaf,
  keepMounted = false,
  columns,
  icons,
  wizard,
  className,
}: SchemaRendererProps<L, C>) {
  const renderList = (list: readonly SchemaNode<L, C>[], prefix: string): ReactNode[] => {
    const out: ReactNode[] = [];
    list.forEach((node, index) => {
      const position = prefix ? `${prefix}.${index}` : String(index);
      if (!isLayoutNode(node)) {
        const leaf = node as L;
        const rendered = renderLeaf(leaf, index);
        if (rendered === null || rendered === undefined || rendered === false) return;
        const spanClass = columnSpanClass(readColumnSpan(leaf));
        out.push(
          <div key={getLeafKey(leaf, index)} className={cn('min-w-0', spanClass)}>
            {rendered}
          </div>,
        );
        return;
      }

      const layout = node as LayoutNode<L, C>;
      if (!isNodeVisible(layout, leavesOf<L, C>([layout]))) return;

      const key = layout.key ?? position;
      const spanClass = columnSpanClass(layout.columnSpan);
      let element: ReactNode;

      switch (layout.type) {
        case 'section':
          element = (
            <SchemaSection
              node={layout}
              getLeafId={getLeafId}
              revealLeaf={revealLeaf}
              keepMounted={keepMounted}
              icons={icons}
            >
              {renderList(layout.schema, key)}
            </SchemaSection>
          );
          break;

        case 'grid':
          element = (
            <div
              data-slot="schema-grid"
              className={cn('grid gap-4', gridColumnsClass(layout.columns))}
            >
              {renderList(layout.schema, key)}
            </div>
          );
          break;

        case 'fieldset':
          element = (
            <fieldset
              data-slot="schema-fieldset"
              className="min-w-0 rounded-fila-lg border border-fila-border p-4"
            >
              <legend className="px-1.5 font-medium text-sm">{layout.label}</legend>
              <div className={cn('grid gap-4', gridColumnsClass(layout.columns))}>
                {renderList(layout.schema, key)}
              </div>
            </fieldset>
          );
          break;

        case 'tabs':
          element = (
            <SchemaTabs
              node={layout}
              nodeKey={key}
              isNodeVisible={isNodeVisible}
              getLeafId={getLeafId}
              errorLeafIds={errorLeafIds}
              revealLeaf={revealLeaf}
              keepMounted={keepMounted}
              icons={icons}
              renderNodes={renderList}
            />
          );
          break;
      }

      out.push(
        <div key={key} className={cn('min-w-0', spanClass)}>
          {element}
        </div>,
      );
    });
    return out;
  };

  if (isWizardSchema(nodes)) {
    const wizardNode = nodes[0];
    const key = wizardNode.key ?? '0';
    return (
      <div className={cn('min-w-0', className)}>
        <SchemaWizard
          node={wizardNode}
          nodeKey={key}
          isNodeVisible={isNodeVisible}
          getLeafId={getLeafId}
          errorLeafIds={errorLeafIds}
          revealLeaf={revealLeaf}
          keepMounted={keepMounted}
          icons={icons}
          config={wizard}
          renderNodes={renderList}
        />
      </div>
    );
  }

  return (
    <div data-slot="schema-root" className={cn('grid gap-4', gridColumnsClass(columns), className)}>
      {renderList(nodes as readonly SchemaNode<L, C>[], '')}
    </div>
  );
}
