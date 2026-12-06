/**
 * Visibility of schema nodes on the client (docs/protocol.md §14.2–§14.3, §15).
 *
 * - Forms evaluate their closures **only** through `@fila-ts/core`'s `resolveFormState` (the same
 *   bounded fixed point as the server's `applyFormRules`, never `evaluateFormState`). A field's
 *   state already folds in every container around it (section, grid, fieldset, tabs, tab, step), so
 *   a layout node is shown when at least one field inside it is visible (`formNodeVisibility`):
 *   container closures never run against unresolved values.
 * - Infolists evaluate `visible` closures directly with their `InfolistContext`
 *   (`closureNodeVisibility`): they are presentation only.
 */
import {
  type Dynamic,
  type FieldState,
  type FormField,
  type FormRootNode,
  type FormRuleInput,
  type FormRuleNodes,
  flattenSchema,
  resolveFormState,
  type SchemaNode,
} from '@fila-ts/core';

/** Evaluates a `Dynamic<boolean, C>` `visible` prop. Only `=== true` shows; a throw hides (§14.3). */
export function evaluateVisible<C>(visible: Dynamic<boolean, C> | undefined, context: C): boolean {
  if (visible === undefined) return true;
  if (typeof visible !== 'function') return visible === true;
  try {
    return (visible as (ctx: C) => boolean)(context) === true;
  } catch {
    return false;
  }
}

/**
 * Decides whether a layout node, tab or wizard step is rendered, from its `visible` prop and the
 * leaves inside it (in document order).
 */
export type NodeVisibility<L, C> = (
  node: { readonly visible?: Dynamic<boolean, C> | undefined },
  leaves: readonly L[],
) => boolean;

/** The leaves under some schema nodes (helper for `NodeVisibility` callers). */
export function leavesOf<L extends { readonly type: string }, C>(
  nodes: readonly SchemaNode<L, C>[],
): L[] {
  return flattenSchema(nodes as readonly FormRootNode<L, C>[]);
}

/**
 * Node visibility from `visible` closures (infolists, previews). With `isLeafVisible`, a node whose
 * leaves are all hidden is hidden too (no empty cards or tabs).
 */
export function closureNodeVisibility<L, C>(
  context: C,
  isLeafVisible?: (leaf: L) => boolean,
): NodeVisibility<L, C> {
  return (node, leaves) =>
    evaluateVisible(node.visible, context) &&
    (isLeafVisible === undefined || leaves.some((leaf) => isLeafVisible(leaf)));
}

/** The resolved field states of a form, by name. */
export interface ResolvedClientFormState {
  readonly fields: readonly FieldState[];
  readonly byName: ReadonlyMap<string, FieldState>;
}

/**
 * Evaluates a form's fields with `resolveFormState` (fixed point; a non-writable value never counts
 * for its dependents), indexed by field name.
 */
export function resolveClientFormState(
  nodes: FormRuleNodes,
  input: FormRuleInput,
): ResolvedClientFormState {
  const fields = resolveFormState(nodes, input);
  return { fields, byName: new Map(fields.map((field) => [field.name, field])) };
}

/**
 * Node visibility of a form: shown when any field inside is visible in `state` (the field states
 * already include every container's `visible` at the fixed point).
 */
export function formNodeVisibility<C>(
  state: ResolvedClientFormState,
): NodeVisibility<FormField, C> {
  return (_node, leaves) => leaves.some((leaf) => state.byName.get(leaf.name)?.visible === true);
}
