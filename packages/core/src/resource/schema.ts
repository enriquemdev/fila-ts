/**
 * Schema layouts and reactive closures (WP2.0): the layout tree shared by forms, action modals and
 * infolists (Filament's unified schemas: `Section`, `Grid`, `Tabs`, `Fieldset`, `Wizard`), and the
 * context the isomorphic closures receive (`visible`, `disabled`, `required`, `options`, `default`).
 *
 * A layout node only arranges its children: it never names data. The leaves are form fields
 * (`FormField`), infolist entries (`InfolistEntry`) or action form fields, so one walker serves all
 * three (`flattenSchema`, `walkSchema`).
 *
 * What each closure means on the server (docs/protocol.md §14): `visible`, `disabled`, `required`
 * and `options` of a form field are **enforced** — re-evaluated on every write with
 * `applyFormRules` — once WP2.4 wires the engine into the server; until then they are visual only
 * (Gate F1, Gemini I5) and `defineResource` warns about writable disabled fields. `default`,
 * `afterStateUpdated` and everything in an infolist are presentation only. Nothing here is
 * "visual only" without saying so in its doc comment.
 */
import type { Ability } from '../policy/abilities.ts';
import type { KeysOf } from './types.ts';

/**
 * A function type checked bivariantly in its parameter (the React `EventHandler` trick), so a
 * resource whose closures read a concrete record type stays assignable to `AnyResource`. No `any`.
 */
export type Bivariant<C, T> = { bivarianceHack(context: C): T }['bivarianceHack'];

/** A static value, or a closure computing it from the context. */
export type Dynamic<T, C> = T | Bivariant<C, T>;

/**
 * What a schema is rendering for. `create`/`edit` are the resource form, `action` an action modal.
 * (Infolists are read-only and get `InfolistContext` instead.)
 */
export type FormOperation = 'create' | 'edit' | 'action';

/**
 * Context of the closures of a form field or a form layout node (Filament's `$get`, `$operation`,
 * `$record`). The same closure runs in the browser (live form state) and on the server (the request
 * body), so it must be **pure and synchronous**: no I/O, no DOM, no globals, no mutation.
 *
 * On the server the values are the **raw, not yet validated** request body (merged over the stored
 * record on `edit`), so a closure may see any JSON value: an exception is caught and fails closed
 * (docs/protocol.md §14.3).
 */
export interface FormContext<V, Rec> {
  readonly operation: FormOperation;
  /**
   * Current value of a field of this form, before validation. Client: the live form state. Server:
   * the request body, and on `edit` the stored record for keys the body does not send.
   */
  get<K extends KeysOf<V>>(name: K): V[K] | null | undefined;
  /** The record being edited (`edit`) or acted on (row action); `undefined` otherwise. */
  readonly record: Rec | undefined;
  /** An ability of the current user on this record (or on the resource when there is none). */
  can(ability: Ability): boolean;
}

/**
 * Context of `afterStateUpdated`: the form context plus the new and previous value of the field and
 * `set` to change another field. **Client only** (a UX convenience run when the user edits the
 * field): the server never calls it and validates the values it receives, whatever set them.
 */
export interface FieldUpdateContext<V, Rec, T> extends FormContext<V, Rec> {
  /** New value of the field (`T` is the field's input type). */
  readonly state: T | null | undefined;
  readonly old: T | null | undefined;
  set<K extends KeysOf<V>>(name: K, value: V[K] | null | undefined): void;
}

/**
 * Context of infolist closures. **Presentation only**: the record has already been sent to the
 * browser, so hiding an entry hides nothing from the user (use the record `schema` or a policy).
 */
export interface InfolistContext<Rec> {
  readonly record: Rec;
  can(ability: Ability): boolean;
}

// ── grid ────────────────────────────────────────────────────────────────────────────────────────

/** Tailwind-style breakpoints of a responsive grid (`default` = below `sm`). */
export type Breakpoint = 'default' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
/** Number of grid columns (1–12), fixed or per breakpoint (`{ default: 1, md: 2 }`). */
export type GridColumns = number | Readonly<Partial<Record<Breakpoint, number>>>;
/** Columns a child spans (1–12 or `'full'`), fixed or per breakpoint. */
export type ColumnSpan = number | 'full' | Readonly<Partial<Record<Breakpoint, number | 'full'>>>;

export const MAX_GRID_COLUMNS = 12;

// ── layout nodes ────────────────────────────────────────────────────────────────────────────────

interface LayoutBase<C> {
  /**
   * Stable key (tabs, wizard steps and collapsible sections remember their state by it; React
   * keys). Default: derived from the position. Unique within one schema.
   */
  readonly key?: string;
  /**
   * Show the node. In a form it hides **and disables** every field inside: they are not validated
   * and not written (enforced from WP2.4, §14). In an infolist it is presentation only.
   */
  readonly visible?: Dynamic<boolean, C>;
  readonly columnSpan?: ColumnSpan;
}

/** A titled block (Filament `Section`). Without `heading` it is a plain card. */
export interface SectionNode<L, C> extends LayoutBase<C> {
  readonly type: 'section';
  readonly heading?: string;
  readonly description?: string;
  readonly icon?: string;
  readonly collapsible?: boolean;
  /** Start collapsed (implies `collapsible`). */
  readonly collapsed?: boolean;
  /** Heading and description beside the content instead of above it. */
  readonly aside?: boolean;
  readonly columns?: GridColumns;
  readonly schema: readonly SchemaNode<L, C>[];
}

/** Children in a responsive grid, without chrome. */
export interface GridNode<L, C> extends LayoutBase<C> {
  readonly type: 'grid';
  readonly columns: GridColumns;
  readonly schema: readonly SchemaNode<L, C>[];
}

/** A bordered group with a legend (Filament `Fieldset`). */
export interface FieldsetNode<L, C> extends LayoutBase<C> {
  readonly type: 'fieldset';
  readonly label: string;
  readonly columns?: GridColumns;
  readonly schema: readonly SchemaNode<L, C>[];
}

export interface TabNode<L, C> {
  readonly key?: string;
  readonly label: string;
  readonly icon?: string;
  /** Hides the tab and, in a form, disables every field inside (enforced from WP2.4, §14). */
  readonly visible?: Dynamic<boolean, C>;
  readonly columns?: GridColumns;
  readonly schema: readonly SchemaNode<L, C>[];
}

/**
 * Tabs (Filament `Tabs`). Hidden tabs are still part of the form: only the active one is shown, all
 * are validated and submitted.
 */
export interface TabsNode<L, C> extends LayoutBase<C> {
  readonly type: 'tabs';
  readonly tabs: readonly TabNode<L, C>[];
}

export interface WizardStep<L, C> {
  readonly key?: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  /** Hides the step and disables every field inside (enforced from WP2.4, §14). */
  readonly visible?: Dynamic<boolean, C>;
  readonly columns?: GridColumns;
  readonly schema: readonly SchemaNode<L, C>[];
}

/**
 * A multi-step form (Filament `Wizard`). Only as the **single root node** of a form (resource form
 * or action modal), never nested and never in an infolist. Step-by-step validation is a client
 * convenience: the request carries the whole form and the server validates all of it at once.
 */
export interface WizardNode<L, C> {
  readonly type: 'wizard';
  readonly key?: string;
  readonly steps: readonly WizardStep<L, C>[];
  /** Let the user jump to any step (default: only back, or forward once the step is valid). */
  readonly skippable?: boolean;
}

/** Layout nodes allowed anywhere (everything but the wizard). */
export type LayoutNode<L, C> =
  | SectionNode<L, C>
  | GridNode<L, C>
  | FieldsetNode<L, C>
  | TabsNode<L, C>;

/** A node of a schema: a leaf (field, entry) or a layout node around more nodes. */
export type SchemaNode<L, C> = L | LayoutNode<L, C>;

/** Root nodes of a form: any schema node, or one wizard. */
export type FormRootNode<L, C> = SchemaNode<L, C> | WizardNode<L, C>;

export const LAYOUT_NODE_TYPES = ['section', 'grid', 'fieldset', 'tabs', 'wizard'] as const;
export type LayoutNodeType = (typeof LAYOUT_NODE_TYPES)[number];

const LAYOUT_TYPES: ReadonlySet<string> = new Set(LAYOUT_NODE_TYPES);
const BREAKPOINTS: ReadonlySet<string> = new Set(['default', 'sm', 'md', 'lg', 'xl', '2xl']);

/** Whether a node is a layout node (by its `type`); leaves never use these type names. */
export function isLayoutNode<L extends { readonly type: string }, C>(
  node: FormRootNode<L, C>,
): node is LayoutNode<L, C> | WizardNode<L, C> {
  return (
    typeof node === 'object' &&
    node !== null &&
    typeof node.type === 'string' &&
    LAYOUT_TYPES.has(node.type)
  );
}

/**
 * Where a leaf sits: the layout nodes (and tab/step) enclosing it, outermost first. The form-rule
 * engine reads their `visible` closures; renderers use `path` for keys.
 */
export interface SchemaContainer<C> {
  readonly type: LayoutNodeType | 'tab' | 'step';
  /** `key` of the node, or its position path (`0.tabs.1`). */
  readonly key: string;
  readonly visible?: Dynamic<boolean, C>;
}

export interface SchemaLeaf<L, C> {
  readonly leaf: L;
  readonly containers: readonly SchemaContainer<C>[];
}

/**
 * Every leaf of a schema in document order, with the containers around it. Tabs and wizard steps
 * count as containers (`tab`, `step`), so a hidden tab hides its fields. Malformed nodes are
 * skipped safely (structural validation is reported by `checkSchemaLayout`).
 */
export function walkSchema<L extends { readonly type: string }, C>(
  nodes: readonly FormRootNode<L, C>[],
): SchemaLeaf<L, C>[] {
  const leaves: SchemaLeaf<L, C>[] = [];
  const visit = (
    list: readonly FormRootNode<L, C>[],
    containers: readonly SchemaContainer<C>[],
    prefix: string,
  ) => {
    if (!Array.isArray(list)) return;
    list.forEach((node, index) => {
      if (typeof node !== 'object' || node === null || typeof node.type !== 'string') return;
      const position = prefix ? `${prefix}.${index}` : String(index);
      if (!isLayoutNode(node)) {
        leaves.push({ leaf: node as L, containers });
        return;
      }
      const key = node.key ?? position;
      const self: SchemaContainer<C> = {
        type: node.type,
        key,
        ...('visible' in node && node.visible !== undefined ? { visible: node.visible } : {}),
      };
      const inside = [...containers, self];
      switch (node.type) {
        case 'tabs':
          if (!Array.isArray(node.tabs)) return;
          node.tabs.forEach((tab, tabIndex) => {
            if (typeof tab !== 'object' || tab === null) return;
            const tabKey = tab.key ?? `${key}.tabs.${tabIndex}`;
            visit(
              tab.schema,
              [
                ...inside,
                {
                  type: 'tab',
                  key: tabKey,
                  ...(tab.visible === undefined ? {} : { visible: tab.visible }),
                },
              ],
              tabKey,
            );
          });
          return;
        case 'wizard':
          if (!Array.isArray(node.steps)) return;
          node.steps.forEach((step, stepIndex) => {
            if (typeof step !== 'object' || step === null) return;
            const stepKey = step.key ?? `${key}.steps.${stepIndex}`;
            visit(
              step.schema,
              [
                ...inside,
                {
                  type: 'step',
                  key: stepKey,
                  ...(step.visible === undefined ? {} : { visible: step.visible }),
                },
              ],
              stepKey,
            );
          });
          return;
        default:
          visit(node.schema, inside, key);
      }
    });
  };
  visit(nodes, [], '');
  return leaves;
}

/** The leaves of a schema in document order (what `form.fields` holds). */
export function flattenSchema<L extends { readonly type: string }, C>(
  nodes: readonly FormRootNode<L, C>[],
): L[] {
  return walkSchema(nodes).map(({ leaf }) => leaf);
}

function isValidGridCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_GRID_COLUMNS;
}

/**
 * Structural problems of a schema (wizard placement, grid sizes, columnSpan, empty containers,
 * duplicate keys), as messages prefixed with `where`. Leaves are checked by the caller.
 */
export function checkSchemaLayout<L extends { readonly type: string }, C>(
  where: string,
  nodes: readonly FormRootNode<L, C>[],
  options: { readonly allowWizard: boolean },
): string[] {
  const issues: string[] = [];
  const keys = new Set<string>();
  const checkKey = (path: string, key: string | undefined) => {
    if (key === undefined) return;
    if (typeof key !== 'string' || key === '')
      issues.push(`${path}: key must be a non-empty string`);
    else if (keys.has(key)) issues.push(`${path}: key "${key}" is used twice`);
    else keys.add(key);
  };
  const checkColumns = (path: string, columns: GridColumns | undefined) => {
    if (columns === undefined) return;
    if (typeof columns === 'number') {
      if (!isValidGridCount(columns)) {
        issues.push(`${path}: columns must be integers between 1 and ${MAX_GRID_COLUMNS}`);
      }
      return;
    }
    if (typeof columns !== 'object' || columns === null || Array.isArray(columns)) {
      issues.push(`${path}: columns must be integers between 1 and ${MAX_GRID_COLUMNS}`);
      return;
    }
    const entries = Object.entries(columns);
    if (entries.length === 0) {
      issues.push(`${path}: columns must specify at least one breakpoint`);
      return;
    }
    for (const [bp, value] of entries) {
      if (!BREAKPOINTS.has(bp)) {
        issues.push(`${path}: unknown breakpoint "${bp}" in columns`);
        continue;
      }
      if (!isValidGridCount(value)) {
        issues.push(`${path}: columns must be integers between 1 and ${MAX_GRID_COLUMNS}`);
        return;
      }
    }
  };
  const checkColumnSpan = (path: string, span: unknown) => {
    if (span === undefined) return;
    if (span === 'full' || isValidGridCount(span)) return;
    if (typeof span !== 'object' || span === null || Array.isArray(span)) {
      issues.push(
        `${path}: columnSpan must be "full", an integer between 1 and ${MAX_GRID_COLUMNS}, or a breakpoint map`,
      );
      return;
    }
    const entries = Object.entries(span);
    if (entries.length === 0) {
      issues.push(`${path}: columnSpan must specify at least one breakpoint`);
      return;
    }
    for (const [bp, value] of entries) {
      if (!BREAKPOINTS.has(bp)) {
        issues.push(`${path}: unknown breakpoint "${bp}" in columnSpan`);
        continue;
      }
      if (value !== 'full' && !isValidGridCount(value)) {
        issues.push(
          `${path}: columnSpan must be "full" or an integer between 1 and ${MAX_GRID_COLUMNS}`,
        );
        return;
      }
    }
  };
  const visit = (list: readonly FormRootNode<L, C>[], path: string, root: boolean) => {
    if (!Array.isArray(list)) {
      issues.push(`${path}: must be an array of nodes`);
      return;
    }
    list.forEach((node, index) => {
      const at = `${path}[${index}]`;
      if (typeof node !== 'object' || node === null || typeof node.type !== 'string') {
        issues.push(`${at}: not a schema node`);
        return;
      }
      if ('columnSpan' in node) checkColumnSpan(at, (node as { columnSpan?: unknown }).columnSpan);
      if (!isLayoutNode(node)) return;
      checkKey(at, node.key);
      switch (node.type) {
        case 'wizard':
          if (!options.allowWizard) issues.push(`${at}: a wizard is only allowed in forms`);
          else if (!root || list.length !== 1) {
            issues.push(`${at}: a wizard must be the only root node of its form`);
          }
          if (!Array.isArray(node.steps) || node.steps.length === 0) {
            issues.push(`${at}: a wizard needs at least one step`);
            return;
          }
          node.steps.forEach((step, stepIndex) => {
            const stepAt = `${at}.steps[${stepIndex}]`;
            if (typeof step !== 'object' || step === null) {
              issues.push(`${stepAt}: not a wizard step`);
              return;
            }
            checkKey(stepAt, step.key);
            checkColumns(stepAt, step.columns);
            visit(step.schema, `${stepAt}.schema`, false);
          });
          return;
        case 'tabs':
          if (!Array.isArray(node.tabs) || node.tabs.length === 0) {
            issues.push(`${at}: tabs need at least one tab`);
            return;
          }
          node.tabs.forEach((tab, tabIndex) => {
            const tabAt = `${at}.tabs[${tabIndex}]`;
            if (typeof tab !== 'object' || tab === null) {
              issues.push(`${tabAt}: not a tab`);
              return;
            }
            checkKey(tabAt, tab.key);
            checkColumns(tabAt, tab.columns);
            visit(tab.schema, `${tabAt}.schema`, false);
          });
          return;
        default:
          checkColumns(at, node.columns);
          visit(node.schema, `${at}.schema`, false);
      }
    });
  };
  visit(nodes, where, true);
  return issues;
}
