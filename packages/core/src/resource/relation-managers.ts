/**
 * Relation managers (WP2.0, docs/protocol.md §16), after Filament's: a table of the records of
 * another resource that belong to this one (`hasMany`), on the view and edit pages.
 *
 * A relation manager reuses the **target resource** entirely: its table (columns, filters, search,
 * sort, actions), its form, its policies and its scope. The only addition is the parent constraint
 * `inverse.foreignKey = parentId`, which the server adds to every query of
 * `GET /:resource/:id/relations/:relation` and the client cannot remove.
 */
import type { AnyResource, KeysOf } from './types.ts';

export const RELATION_MANAGER_PAGES = ['view', 'edit'] as const;
export type RelationManagerPage = (typeof RELATION_MANAGER_PAGES)[number];

/**
 * A to-many relation: records of `resource` whose `inverse` `belongsTo` relation points to this
 * resource (Prisma: the list side, `orders Order[]`). Create it with `hasMany()`.
 */
export interface HasManyRelation<T extends AnyResource = AnyResource, Inv extends string = string> {
  readonly type: 'hasMany';
  readonly resource: () => T;
  /** The `belongsTo` relation of the target that points back to this resource (`customer`). */
  readonly inverse: Inv;
  /** Heading of the table. Default: the target's `pluralLabel`. */
  readonly label?: string;
  /** Pages that show it. Default both, `['view', 'edit']`. */
  readonly pages?: readonly RelationManagerPage[];
  /**
   * On the view page, hide the target's create/edit/delete/custom actions (Filament's read-only
   * relation managers on view pages). Default `true`. The edit page always shows them, subject to
   * the target's policy.
   */
  readonly readOnlyOnView?: boolean;
}

export type RelationManager = HasManyRelation;
export type RelationManagerMap = Readonly<Record<string, RelationManager>>;

/**
 * Declares a `hasMany` relation manager. `inverse` names the target's `belongsTo` back to this
 * resource; the target's create form gets the parent's id in that foreign key.
 *
 * ```ts
 * relationManagers: { orders: hasMany(() => orders, { inverse: 'customer' }) }
 * ```
 *
 * When the target also points back here (`orders.customer` → `customers`), TypeScript cannot infer
 * both resources (TS7022): annotate one thunk, `hasMany((): AnyResource => orders, { inverse: 'customer' })`.
 * `deriveWhitelist` still checks `inverse` at startup.
 */
export function hasMany<T extends AnyResource, const Inv extends InverseOf<T>>(
  resource: () => T,
  options: HasManyOptions<Inv>,
): HasManyRelation<T, Inv>;
export function hasMany(
  resource: () => AnyResource,
  options: HasManyOptions<string>,
): HasManyRelation {
  return Object.freeze({
    type: 'hasMany',
    resource,
    inverse: options.inverse,
    ...(options.label === undefined ? {} : { label: options.label }),
    pages: Object.freeze([...(options.pages ?? RELATION_MANAGER_PAGES)]),
    readOnlyOnView: options.readOnlyOnView ?? true,
  });
}

/**
 * Relation names `inverse` may take: the target's relations, or any string when the thunk is
 * annotated as `AnyResource` (cyclic resources; checked at startup).
 */
export type InverseOf<T extends AnyResource> = string extends T['name']
  ? string
  : KeysOf<T['relations']>;

export interface HasManyOptions<Inv extends string> {
  readonly inverse: Inv;
  readonly label?: string;
  readonly pages?: readonly RelationManagerPage[];
  readonly readOnlyOnView?: boolean;
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const PAGES: ReadonlySet<string> = new Set(RELATION_MANAGER_PAGES);

/**
 * Structural problems that need only the definition (the target is a thunk, resolved by
 * `checkRelationManagerTargets` at whitelist time).
 */
export function checkRelationManagers(
  managers: RelationManagerMap,
  names: { readonly relations: ReadonlySet<string>; readonly recordKeys: ReadonlySet<string> },
): string[] {
  const issues: string[] = [];
  for (const [name, manager] of Object.entries(managers)) {
    const where = `relationManagers.${name}`;
    if (!IDENTIFIER.test(name)) issues.push(`${where}: the name must be an identifier`);
    if (names.relations.has(name) || names.recordKeys.has(name)) {
      issues.push(`${where}: the name is already a relation or a schema key`);
    }
    if (manager?.type !== 'hasMany' || typeof manager.resource !== 'function') {
      issues.push(`${where}: must be created with hasMany()`);
      continue;
    }
    if (typeof manager.inverse !== 'string' || !IDENTIFIER.test(manager.inverse)) {
      issues.push(`${where}: inverse must be the name of a belongsTo relation of the target`);
    }
    for (const page of manager.pages ?? []) {
      if (!PAGES.has(page)) issues.push(`${where}: unknown page "${page}"`);
    }
  }
  return issues;
}

/**
 * Checks each manager against its target: `inverse` is a `belongsTo` of the target whose own target
 * is `parent`. Returns the issues and, per manager, the resolved target and foreign key.
 */
export function resolveRelationManagerTargets(parent: AnyResource): {
  readonly issues: string[];
  readonly targets: ReadonlyMap<
    string,
    { readonly target: AnyResource; readonly foreignKey: string; readonly inverse: string }
  >;
} {
  const issues: string[] = [];
  const targets = new Map<
    string,
    { readonly target: AnyResource; readonly foreignKey: string; readonly inverse: string }
  >();
  for (const [name, manager] of Object.entries(parent.relationManagers)) {
    const where = `relationManagers.${name}`;
    let target: AnyResource | undefined;
    try {
      target = manager.resource();
    } catch {
      target = undefined;
    }
    if (!target || typeof target !== 'object' || typeof target.name !== 'string') {
      issues.push(`${where}: the resource thunk did not return a resource`);
      continue;
    }
    const inverse = Object.hasOwn(target.relations, manager.inverse)
      ? target.relations[manager.inverse]
      : undefined;
    if (!inverse) {
      issues.push(`${where}: "${manager.inverse}" is not a relation of ${target.name}`);
      continue;
    }
    let inverseTarget: AnyResource | undefined;
    try {
      inverseTarget = inverse.resource();
    } catch {
      inverseTarget = undefined;
    }
    if (inverseTarget !== parent) {
      issues.push(
        `${where}: ${target.name}.${manager.inverse} points to ${inverseTarget ? `${inverseTarget.name} (different instance)` : 'nothing'}, not to ${parent.name}`,
      );
      continue;
    }
    targets.set(name, { target, foreignKey: inverse.foreignKey, inverse: manager.inverse });
  }
  return { issues, targets };
}

/**
 * Path of a relation manager's list, relative to the panel API (`customers/12/relations/orders`).
 * Same query string as the target's list (docs/protocol.md §16).
 */
export function relationManagerPath(
  resource: string,
  id: string | number,
  relation: string,
): string {
  return `${encodeURIComponent(resource)}/${encodeURIComponent(String(id))}/relations/${encodeURIComponent(relation)}`;
}
