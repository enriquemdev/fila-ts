/**
 * Everything `FilaModule` derives from its static options, once, when the module is defined:
 * whitelists, compilers, serializers and the controllers to generate. Every problem that can be
 * found before the first request is collected and thrown as one `ResourceDefinitionError` (WP1.1
 * review I7), so a bad resource never reaches runtime as a 500.
 */
import {
  type AnyResource,
  deriveWhitelist,
  getModelMeta,
  type ModelMetadata,
  ResourceDefinitionError,
  type ResourceWhitelist,
} from '@fila-ts/core';
import { checkActionHandlers } from '../actions/actions.service.ts';
import type { AnyResourceServer, FilaModuleExtras } from '../contracts.ts';
import { checkPolicy } from '../policy/policy.ts';
import { createRecordSerializer, type RecordSerializer } from '../prisma/serialize.ts';
import { createListQueryCompiler, type ListQueryCompiler } from '../query/compile.ts';
import { isResourceServer } from './define-resource-server.ts';

const HOOK_NAMES: ReadonlySet<string> = new Set([
  'beforeCreate',
  'beforeUpdate',
  'afterSave',
  'beforeDelete',
  'afterDelete',
]);

export interface ResourceRuntime {
  readonly name: string;
  readonly resource: AnyResource;
  readonly server: AnyResourceServer;
  readonly whitelist: ResourceWhitelist;
  readonly compiler: ListQueryCompiler;
  readonly serialize: RecordSerializer;
  /** Key of the model's delegate on the Prisma client (`Order` → `order`). */
  readonly delegate: string;
  /** Whether `FilaModule` generates the resource's controller. */
  readonly controller: boolean;
}

export interface FilaRegistry {
  /** Route prefix under the global prefix (`admin`, or `''`). */
  readonly path: string;
  readonly metadata: ModelMetadata;
  /** By resource name, in registration order. */
  readonly runtimes: ReadonlyMap<string, ResourceRuntime>;
}

export const DEFAULT_PATH = 'admin';
const PATH = /^(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/;
const MODULE = 'FilaModule';

/** Prisma's delegate key for a model: the name with a lower-case first letter. */
export function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

export function buildRegistry(extras: Partial<FilaModuleExtras>): FilaRegistry {
  const problems = new Map<string, string[]>();
  const report = (owner: string, issue: string) => {
    const list = problems.get(owner) ?? [];
    list.push(issue);
    problems.set(owner, list);
  };

  const path = normalizePath(extras.path ?? DEFAULT_PATH);
  if (!PATH.test(path)) {
    report(MODULE, `path ${JSON.stringify(extras.path)} must be URL segments separated by "/"`);
  }
  const metadata = extras.metadata;
  if (!isMetadata(metadata)) {
    report(MODULE, 'metadata is required: the output of fila-prisma-generator (filaMetadata)');
  }
  if (!Array.isArray(extras.resources) || extras.resources.length === 0) {
    report(MODULE, 'resources must list at least one resource');
  }

  // ── entries ──
  const entries = new Map<string, { resource: AnyResource; server: AnyResourceServer }>();
  for (const [index, entry] of (Array.isArray(extras.resources)
    ? extras.resources
    : []
  ).entries()) {
    const server: AnyResourceServer | undefined = isResourceServer(entry)
      ? entry
      : isResource(entry)
        ? { kind: 'resourceServer', resource: entry }
        : undefined;
    if (!server || !isResource(server.resource)) {
      report(
        MODULE,
        `resources[${index}] is neither a resource nor a defineResourceServer() result`,
      );
      continue;
    }
    const { name } = server.resource;
    if (entries.has(name)) {
      report(MODULE, `resource "${name}" is registered twice`);
      continue;
    }
    if (server.scope !== undefined && typeof server.scope !== 'function') {
      report(name, 'scope must be a function');
    }
    for (const [hook, fn] of Object.entries(server.hooks ?? {})) {
      if (!HOOK_NAMES.has(hook)) {
        report(name, `hooks.${hook} is not a hook (expected ${[...HOOK_NAMES].join(', ')})`);
      } else if (fn !== undefined && typeof fn !== 'function') {
        // `undefined` is a hook that is off (`beforeCreate: enabled ? fn : undefined`).
        report(name, `hooks.${hook} must be a function`);
      }
    }
    for (const issue of checkPolicy(server.resource, server.policy)) report(name, issue);
    // One handler per custom action (WP2.2, docs/protocol.md §13.4), also with `controller: false`
    // (a handler without its route would be dead code the host believes is wired).
    for (const issue of checkActionHandlers(server.resource, server.actions)) report(name, issue);
    if (
      server.listRecordAbilities !== undefined &&
      typeof server.listRecordAbilities !== 'boolean'
    ) {
      report(name, 'listRecordAbilities must be a boolean');
    }
    if (server.controller !== undefined && typeof server.controller !== 'boolean') {
      report(name, 'controller must be a boolean');
    }
    // WP2.0 review I5: reject softDeletes until WP2.6 implements soft-delete handling, otherwise
    // DELETE would permanently delete records in silence.
    if (server.resource.softDeletes !== undefined) {
      report(
        name,
        'softDeletes is not implemented yet (WP2.6); DELETE would permanently delete records',
      );
    }
    entries.set(name, { resource: server.resource, server });
  }

  // ── per resource: whitelist, compiler, serializer (each throws ResourceDefinitionError) ──
  const runtimes = new Map<string, ResourceRuntime>();
  if (isMetadata(metadata)) {
    for (const [name, { resource, server }] of entries) {
      try {
        const whitelist = deriveWhitelist(resource, metadata);
        const compiler = createListQueryCompiler(whitelist, metadata);
        const serialize = createRecordSerializer(whitelist, metadata);
        runtimes.set(name, {
          name,
          resource,
          server,
          whitelist,
          compiler,
          serialize,
          delegate: delegateName(resource.model),
          controller: server.controller ?? true,
        });
      } catch (error) {
        if (!(error instanceof ResourceDefinitionError)) throw error;
        for (const issue of error.issues) report(name, issue);
      }
    }
  }

  // ── relations: every belongsTo target is registered (its scope filters options and FKs) ──
  for (const runtime of runtimes.values()) {
    for (const [relationName, relation] of runtime.whitelist.relations) {
      const target = entries.get(relation.resource);
      const declared = runtime.resource.relations[relationName]?.resource();
      if (!target) {
        report(
          runtime.name,
          `relation "${relationName}": resource "${relation.resource}" is not registered in FilaModule (register it, with controller: false if it has no endpoints)`,
        );
      } else if (target.resource !== declared) {
        report(
          runtime.name,
          `relation "${relationName}": the registered "${relation.resource}" is not the resource the relation points to`,
        );
      } else if (metadata && !getModelMeta(metadata, target.resource.model)) {
        report(
          runtime.name,
          `relation "${relationName}": model ${target.resource.model} is missing`,
        );
      }
    }
    // ── relationManagers (WP2.0 review I8): every hasMany target must be registered by identity ──
    for (const [managerName, manager] of runtime.whitelist.relationManagers ?? []) {
      const target = entries.get(manager.resource);
      const declared = runtime.resource.relationManagers[managerName]?.resource();
      if (!target) {
        report(
          runtime.name,
          `relationManagers.${managerName}: resource "${manager.resource}" is not registered in FilaModule (register it, with controller: false if it has no endpoints)`,
        );
      } else if (target.resource !== declared) {
        report(
          runtime.name,
          `relationManagers.${managerName}: the registered "${manager.resource}" is not the resource the relation manager points to`,
        );
      } else if (metadata && !getModelMeta(metadata, target.resource.model)) {
        report(
          runtime.name,
          `relationManagers.${managerName}: model ${target.resource.model} is missing`,
        );
      }
    }
  }

  if (problems.size > 0) {
    const owners = [...problems.keys()];
    const issues = owners.flatMap((owner) =>
      (problems.get(owner) ?? []).map((issue) =>
        owners.length > 1 ? `${owner}: ${issue}` : issue,
      ),
    );
    throw new ResourceDefinitionError(owners.join(', '), [...new Set(issues)]);
  }
  return Object.freeze({
    path,
    metadata: metadata as ModelMetadata,
    runtimes,
  });
}

function normalizePath(path: string): string {
  return typeof path === 'string' ? path.replace(/^\/+|\/+$/g, '') : path;
}

function isMetadata(value: unknown): value is ModelMetadata {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ModelMetadata).models === 'object' &&
    typeof (value as ModelMetadata).enums === 'object' &&
    typeof (value as ModelMetadata).constraints === 'object'
  );
}

function isResource(value: unknown): value is AnyResource {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<AnyResource>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.model === 'string' &&
    typeof candidate.schema === 'object' &&
    typeof candidate.table === 'object'
  );
}
