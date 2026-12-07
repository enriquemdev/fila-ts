/**
 * `GET /:resource/:id/relations/:relation` (WP2.5, docs/protocol.md §16): lists the target
 * resource's records that belong to a parent record (`hasMany`), in this order:
 *
 * 1. the relation manager exists on the parent (`whitelist.relationManagers`) and `:id` parses
 *    with the parent's codec → 404 otherwise;
 * 2. the parent record is loaded through the parent's `scope` (`operation: 'get'`) → 404 when
 *    absent or out of scope;
 * 3. policy `view` on the parent record → 403;
 * 4. policy `viewAny` on the target resource → 403;
 * 5. the query string (§4) is validated against the **target** whitelist → 400;
 * 6. the target's `scope` (`operation: 'relation'`) is ANDed with `{ [foreignKey]: parentId }`
 *    (non-removable by any client filter) and compiled with the target's query compiler;
 * 7. `findMany` + `count` run in one `RepeatableRead` snapshot; each record carries `$abilities`
 *    for the target (unless `listRecordAbilities: false`), or all-false read-only abilities when
 *    the target is registered with `controller: false` (it exposes no routes of its own).
 */
import {
  type ListResponse,
  notFoundError,
  parseListQuery,
  type RecordAbilities,
  type RecordId,
} from '@fila-ts/core';
import { Inject, Injectable } from '@nestjs/common';
import type {
  FilaModuleOptions,
  PrismaDelegateLike,
  ResourceContext,
  ResourceOperation,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_REGISTRY } from '../module/constants.ts';
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import { filaHttpError, rawQuery, requestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import {
  authorize,
  customActionNames,
  type PolicySubject,
  recordAbilities,
  resourceAbilities,
  withAbilities,
} from '../policy/policy.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import { andWhere, assertWhere } from '../query/compile.ts';

@Injectable()
export class FilaRelationsService {
  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {}

  async list(
    name: string,
    rawId: string,
    relationName: string,
    call: FilaCall,
  ): Promise<ListResponse<JsonRecord>> {
    const runtime = this.runtime(name);
    const manager = runtime.whitelist.relationManagers?.get(relationName);
    if (!manager) {
      throw filaHttpError(notFoundError(`"${relationName}" is not a relation manager of ${name}`));
    }
    const id = parseId(runtime, rawId);
    const target = this.runtime(manager.resource);

    // Parent scope first (404), then parent `view` (403): the policy never reveals an out-of-scope
    // parent (docs/protocol.md §12.5, §16). Trashed parents are accepted (§18.5), like `GET /:id`.
    const parentScope = await this.scope(runtime, call, 'get');
    const parentRow = await delegateOf(this.moduleOptions.prisma, runtime).findFirst({
      where: andWhere(parentScope, { id }),
      select: runtime.compiler.select,
    });
    if (!parentRow) throw notFound(runtime);
    const parentRecord = runtime.serialize(parentRow);

    const subject = this.subject(call);
    await authorize(runtime, subject, 'view', parentRecord);
    await authorize(target, subject, 'viewAny');

    const parsed = parseListQuery(rawQuery(call.request), target.whitelist);
    if (!parsed.ok) throw filaHttpError(parsed.error);

    // Non-removable parent FK constraint ANDed with the target's scope (`operation: 'relation'`).
    const targetScope = await this.scope(target, call, 'relation');
    const fkCondition: WhereInput = { [manager.foreignKey]: id };
    const { findMany, count } = target.compiler.list(parsed.value, {
      scope: andWhere(targetScope, fkCondition),
    });

    // One snapshot for both statements, so `total` matches `data` (same as `FilaResourceService.list`).
    const [rows, total] = await this.moduleOptions.prisma.$transaction(
      async (tx) => {
        const delegate = delegateOf(tx, target);
        const data = await delegate.findMany(findMany);
        return [data, await delegate.count(count)] as const;
      },
      { ...this.moduleOptions.transaction, isolationLevel: 'RepeatableRead' },
    );

    const data = rows.map((row) => target.serialize(row));
    // docs/protocol.md §12.4, §16: `$abilities` of the target unless `listRecordAbilities: false`.
    if (target.server.listRecordAbilities === false) return { data, total };
    // A `controller: false` target exposes no routes of its own, so every record is read-only (§16).
    if (!target.controller) {
      const readOnly = readOnlyRecordAbilities(target);
      return { data: data.map((record) => withAbilities(record, readOnly)), total };
    }
    const abilities = await resourceAbilities(target, subject);
    return {
      data: await Promise.all(
        data.map(async (record) =>
          withAbilities(
            record,
            await recordAbilities(target, subject, record, {
              resourceAbilities: abilities,
              fields: false,
            }),
          ),
        ),
      ),
      total,
    };
  }

  private runtime(name: string): ResourceRuntime {
    const runtime = this.registry.runtimes.get(name);
    if (!runtime) throw new Error(`Unknown fila resource "${name}"`);
    return runtime;
  }

  private subject(call: FilaCall): PolicySubject {
    return {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
  }

  private context(
    runtime: ResourceRuntime,
    call: FilaCall,
    operation: ResourceOperation,
  ): ResourceContext<unknown> {
    return {
      user: requestUser(call.request),
      resource: runtime.name,
      operation,
      execution: call.execution,
    };
  }

  private async scope(
    runtime: ResourceRuntime,
    call: FilaCall,
    operation: ResourceOperation,
  ): Promise<WhereInput | undefined> {
    const scope = runtime.server.scope as
      | ((context: ResourceContext<unknown>) => unknown)
      | undefined;
    if (!scope) return undefined;
    const where = await scope(this.context(runtime, call, operation));
    if (where === undefined) return undefined;
    assertWhere(where, `scope of "${runtime.name}"`);
    return where;
  }
}

function delegateOf(client: unknown, runtime: ResourceRuntime): PrismaDelegateLike {
  const delegate =
    typeof client === 'object' && client !== null
      ? (client as Record<string, unknown>)[runtime.delegate]
      : undefined;
  const ok =
    typeof delegate === 'object' &&
    delegate !== null &&
    typeof (delegate as { findMany?: unknown }).findMany === 'function';
  if (!ok) throw new Error(`No Prisma delegate "${runtime.delegate}"`);
  return delegate as PrismaDelegateLike;
}

/** A route id in the resource's codec; malformed → 404 (it cannot name a record, §8). */
function parseId(runtime: ResourceRuntime, raw: string): RecordId {
  const parsed = runtime.whitelist.id.codec.parse(raw);
  if (!parsed.ok) throw notFound(runtime);
  return parsed.value;
}

function notFound(runtime: ResourceRuntime) {
  return filaHttpError(notFoundError(`${runtime.resource.label} not found`));
}

/** All-false record abilities for a `controller: false` target (docs/protocol.md §16). */
function readOnlyRecordAbilities(runtime: ResourceRuntime): RecordAbilities {
  const actions: Record<string, boolean> = {};
  for (const name of customActionNames(runtime.resource, 'row')) {
    Object.defineProperty(actions, name, {
      value: false,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return Object.freeze({
    view: false,
    update: false,
    delete: false,
    ...(runtime.resource.softDeletes ? { restore: false, forceDelete: false } : {}),
    actions: Object.freeze(actions),
  });
}
