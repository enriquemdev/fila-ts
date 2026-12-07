/**
 * Per-relation options scopes (WP2.9, docs/protocol.md §19.3): which target records may be picked
 * through a `belongsTo` of the parent (`?search=` of `options/:relation` and the foreign keys
 * accepted on write), and which ones `?ids=` may label.
 */
import type { AnyResource } from '@fila-ts/core';
import type { ExecutionContext } from '@nestjs/common';
import type { RelationScopeContext, RelationServerOptions, WhereInput } from '../contracts.ts';
import { andWhere, assertWhere } from '../query/compile.ts';

const TARGET_SCOPES: ReadonlySet<unknown> = new Set(['and', 'replace']);
const OPTION_KEYS: ReadonlySet<string> = new Set(['scope', 'targetScope']);

/** Startup checks of `defineResourceServer(…, { relations })` (collected by `buildRegistry`). */
export function checkRelationServers(resource: AnyResource, relations: unknown): string[] {
  if (relations === undefined) return [];
  if (typeof relations !== 'object' || relations === null || Array.isArray(relations)) {
    return ['relations must be an object of relation options by relation name'];
  }
  const issues: string[] = [];
  for (const [name, options] of Object.entries(relations)) {
    const where = `relations.${name}`;
    if (!Object.hasOwn(resource.relations, name)) {
      issues.push(`${where}: "${name}" is not a relation of the resource`);
      continue;
    }
    if (options === undefined) continue;
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      issues.push(`${where} must be { scope, targetScope? }`);
      continue;
    }
    for (const key of Object.keys(options)) {
      if (!OPTION_KEYS.has(key))
        issues.push(`${where}.${key} is not an option (scope, targetScope)`);
    }
    const { scope, targetScope } = options as Partial<RelationServerOptions<unknown>>;
    if (typeof scope !== 'function') issues.push(`${where}.scope must be a function`);
    if (targetScope !== undefined && !TARGET_SCOPES.has(targetScope)) {
      issues.push(`${where}.targetScope must be "and" or "replace"`);
    }
  }
  return issues;
}

/** The two `where`s of a relation: what may be picked, and what `?ids=` may label. */
export interface RelationScopes {
  /** Pickable records (`?search=`, writes): the target scope (unless replaced) AND the relation's. */
  readonly pickable: WhereInput | undefined;
  /** Labelled by `?ids=`: the target scope OR the pickable records (`undefined` = no restriction). */
  readonly labels: WhereInput | undefined;
}

export interface RelationScopeArgs {
  /** The parent's server options of this relation (`server.relations[name]`), if any. */
  readonly options: RelationServerOptions<unknown> | undefined;
  /** The target resource's own scope for `operation: 'options'` (evaluated only when needed). */
  readonly targetScope: () => Promise<WhereInput | undefined>;
  readonly user: unknown;
  readonly resource: string;
  readonly relation: string;
  readonly operation: RelationScopeContext<unknown>['operation'];
  readonly record?: Readonly<Record<string, unknown>>;
  readonly execution: ExecutionContext;
}

/**
 * Evaluates the scopes of one relation (docs/protocol.md §19.3). Without relation options both are
 * the target's scope (Fase 1 behaviour). The relation scope is checked like a `scope` (fails
 * closed on `undefined` leaves, Promises, class instances…).
 */
export async function relationScopes(args: RelationScopeArgs): Promise<RelationScopes> {
  const target = await args.targetScope();
  const options = args.options;
  if (!options) return { pickable: target, labels: target };
  const context: RelationScopeContext<unknown> = {
    user: args.user,
    resource: args.resource,
    relation: args.relation,
    operation: args.operation,
    ...(args.record === undefined ? {} : { record: args.record }),
    execution: args.execution,
  };
  const own = await options.scope(context);
  if (own !== undefined) assertWhere(own, `relations.${args.relation}.scope of "${args.resource}"`);
  if (options.targetScope === 'replace') {
    const labels = target === undefined || own === undefined ? undefined : { OR: [target, own] };
    return { pickable: own, labels };
  }
  // `and`: target ∪ (target ∩ own) = target, so `?ids=` labels exactly what it did before.
  return {
    pickable: target === undefined && own === undefined ? undefined : andWhere(target, own),
    labels: target,
  };
}
