/**
 * The generic CRUD behind every generated controller (docs/protocol.md §2, §10, §11). Controllers
 * only bind routes; everything protocol-specific happens here, per resource runtime.
 */
import {
  addFieldError,
  type BulkResponse,
  type FieldErrors,
  filaError,
  type ListResponse,
  notFoundError,
  type OptionsResponse,
  parseListQuery,
  parseOptionsQuery,
  type RecordId,
  ResourceDefinitionError,
  validationError,
} from '@fila-ts/core';
import { type ExecutionContext, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  FilaModuleOptions,
  FilaTransaction,
  PrismaDelegateLike,
  ResourceContext,
  ResourceHookContext,
  ResourceOperation,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import {
  andWhere,
  assertWhere,
  compileOptionsQuery,
  toOption,
  uniqueWhere,
} from '../query/compile.ts';
import { FILA_REGISTRY } from './constants.ts';
import type { FilaRegistry, ResourceRuntime } from './registry.ts';
import { type FilaRequest, filaHttpError, rawQuery, requestUser } from './request.ts';

/** What a handler passes for each request. */
export interface FilaCall {
  readonly request: FilaRequest & object;
  readonly execution: ExecutionContext;
}

type Row = Record<string, unknown>;
type LooseHook = (value: unknown, context: unknown) => unknown;

const ID_SELECT = Object.freeze({ id: true });

@Injectable()
export class FilaResourceService implements OnModuleInit {
  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {}

  /** The Prisma client must have a delegate for every registered model (checked at startup). */
  onModuleInit(): void {
    const issues: string[] = [];
    const client = this.moduleOptions.prisma as unknown;
    if (typeof (client as { $transaction?: unknown })?.$transaction !== 'function') {
      issues.push('prisma must be a PrismaClient (no $transaction method found)');
    } else {
      for (const runtime of this.registry.runtimes.values()) {
        if (!delegateOf(client, runtime, false)) {
          issues.push(
            `${runtime.name}: the Prisma client has no delegate "${runtime.delegate}" for model ${runtime.resource.model}`,
          );
        }
      }
    }
    if (typeof this.moduleOptions.getUser !== 'function') issues.push('getUser is required');
    // WP2.0 review I5: fail loudly until WP2.1 implements policy enforcement.
    if (this.moduleOptions.strictPolicies === true) {
      issues.push(
        'strictPolicies: true is not implemented yet (WP2.1); policies would not be enforced',
      );
    }
    if (issues.length > 0) throw new ResourceDefinitionError('FilaModule', issues);
  }

  // ── reads ──

  async list(name: string, call: FilaCall): Promise<ListResponse<JsonRecord>> {
    const runtime = this.runtime(name);
    const parsed = parseListQuery(rawQuery(call.request), runtime.whitelist);
    if (!parsed.ok) throw filaHttpError(parsed.error);
    const scope = await this.scope(runtime, call, 'list');
    const { findMany, count } = runtime.compiler.list(parsed.value, { scope });
    // One snapshot for both statements, so `total` matches `data` (WP1.1 review N1).
    const [rows, total] = await this.moduleOptions.prisma.$transaction(
      async (tx) => {
        const delegate = delegateOf(tx, runtime);
        const data = await delegate.findMany(findMany);
        return [data, await delegate.count(count)] as const;
      },
      { ...this.moduleOptions.transaction, isolationLevel: 'RepeatableRead' },
    );
    return { data: rows.map((row) => runtime.serialize(row)), total };
  }

  async get(name: string, rawId: string, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const scope = await this.scope(runtime, call, 'get');
    const row = await delegateOf(this.moduleOptions.prisma, runtime).findFirst({
      where: andWhere(scope, { id }),
      select: runtime.compiler.select,
    });
    if (!row) throw notFound(runtime);
    return runtime.serialize(row);
  }

  async options(name: string, relationName: string, call: FilaCall): Promise<OptionsResponse> {
    const runtime = this.runtime(name);
    const relation = runtime.whitelist.relations.get(relationName);
    if (!relation) {
      throw filaHttpError(notFoundError(`"${relationName}" is not a relation of ${name}`));
    }
    const target = this.runtime(relation.resource);
    const parsed = parseOptionsQuery(rawQuery(call.request), relation.idCodec, {
      splitTerms: target.whitelist.search.splitTerms,
    });
    if (!parsed.ok) throw filaHttpError(parsed.error);
    // The target's scope (docs/protocol.md §11.2): options never list records the user cannot use.
    const scope = await this.scope(target, call, 'options');
    const args = compileOptionsQuery(relation, parsed.value, scope);
    const rows = await delegateOf(this.moduleOptions.prisma, target).findMany(args);
    return { data: rows.map((row) => toOption(relation, row)) };
  }

  // ── writes: one interactive transaction each, hooks inside it ──

  async create(name: string, data: Row, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const scope = await this.scope(runtime, call, 'create');
    return this.transaction(async (tx) => {
      const context = this.hookContext(runtime, call, 'create', tx);
      await this.checkForeignKeys(runtime, data, call, tx);
      const toWrite = await this.before(runtime, 'beforeCreate', data, context);
      const created = (await delegateOf(tx, runtime).create({
        data: toWrite,
        select: ID_SELECT,
      })) as Row;
      const record = await this.readWritten(runtime, tx, idOf(created), scope);
      await this.after(runtime, 'afterSave', record, context);
      return record;
    });
  }

  async update(name: string, rawId: string, data: Row, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const scope = await this.scope(runtime, call, 'update');
    return this.transaction(async (tx) => {
      const delegate = delegateOf(tx, runtime);
      const current = await delegate.findFirst({
        where: andWhere(scope, { id }),
        select: runtime.compiler.select,
      });
      if (!current) throw notFound(runtime);
      const context = this.hookContext(runtime, call, 'update', tx);
      await this.checkForeignKeys(runtime, data, call, tx);
      const toWrite = await this.before(runtime, 'beforeUpdate', data, {
        ...context,
        record: runtime.serialize(current),
      });
      // `{ id, AND: [scope] }`: a record that left the scope meanwhile is P2025 → 404 (I1).
      await delegate.update({ where: uniqueWhere(scope, id), data: toWrite, select: ID_SELECT });
      const record = await this.readWritten(runtime, tx, id, scope);
      await this.after(runtime, 'afterSave', record, context);
      return record;
    });
  }

  async remove(name: string, rawId: string, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const scope = await this.scope(runtime, call, 'delete');
    return this.transaction(async (tx) => {
      const delegate = delegateOf(tx, runtime);
      const current = await delegate.findFirst({
        where: andWhere(scope, { id }),
        select: runtime.compiler.select,
      });
      if (!current) throw notFound(runtime);
      const record = runtime.serialize(current);
      const context = this.hookContext(runtime, call, 'delete', tx);
      await this.after(runtime, 'beforeDelete', record, context);
      await delegate.delete({ where: uniqueWhere(scope, id), select: ID_SELECT });
      await this.after(runtime, 'afterDelete', record, context);
      return record;
    });
  }

  /**
   * `POST /:resource/bulk/delete` (docs/protocol.md §10.3): the ids inside the scope, all or nothing
   * (a P2003 or a vetoing hook → 409 for the whole batch). Ids that do not exist or are out of the
   * scope are not counted. With delete hooks, the records are loaded and the hooks run per record.
   */
  async bulkDelete(
    name: string,
    body: { readonly ids: readonly RecordId[] },
    call: FilaCall,
  ): Promise<BulkResponse> {
    const runtime = this.runtime(name);
    const scope = await this.scope(runtime, call, 'bulkDelete');
    const hooks = runtime.server.hooks;
    const withHooks = Boolean(hooks?.beforeDelete || hooks?.afterDelete);
    // With hooks the records are read, shown to the hooks and then deleted: one snapshot for all of
    // it, so a concurrent change to a record the hooks saw is P2034 → 409, not a silent mismatch
    // between what the hooks were told and what was deleted (WP1.2 review I6).
    return this.transaction(
      async (tx) => {
        const delegate = delegateOf(tx, runtime);
        let ids: readonly unknown[] = body.ids;
        let records: JsonRecord[] = [];
        const context = this.hookContext(runtime, call, 'bulkDelete', tx);
        if (withHooks) {
          const rows = (await delegate.findMany({
            where: andWhere(scope, { id: { in: [...body.ids] } }),
            orderBy: [{ id: 'asc' }],
            select: runtime.compiler.select,
          })) as Row[];
          ids = rows.map(idOf);
          records = rows.map((row) => runtime.serialize(row));
          for (const record of records) {
            await this.after(runtime, 'beforeDelete', record, context);
          }
          if (ids.length === 0) return { count: 0 };
        }
        const { count } = await delegate.deleteMany({
          where: andWhere(scope, { id: { in: [...ids] } }),
        });
        if (records.length > 0 && count < records.length) {
          // A `beforeDelete` moved a record out of the scope (or removed it): `afterDelete` only
          // hears about what was really deleted.
          const left = (await delegate.findMany({
            where: { id: { in: [...ids] } },
            select: ID_SELECT,
          })) as Row[];
          const alive = new Set(left.map(idOf));
          records = records.filter((record) => !alive.has(record.id));
        }
        for (const record of records) await this.after(runtime, 'afterDelete', record, context);
        return { count };
      },
      withHooks ? 'RepeatableRead' : undefined,
    );
  }

  // ── helpers ──

  private runtime(name: string): ResourceRuntime {
    const runtime = this.registry.runtimes.get(name);
    if (!runtime) throw new Error(`Unknown fila resource "${name}"`);
    return runtime;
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

  private hookContext(
    runtime: ResourceRuntime,
    call: FilaCall,
    operation: ResourceOperation,
    tx: unknown,
  ): ResourceHookContext<unknown> {
    // The client Prisma passes to `$transaction`; its type is the one the host registered.
    return { ...this.context(runtime, call, operation), tx: tx as FilaTransaction };
  }

  /** The resource's scope for this request, checked to fail closed (`assertWhere`). */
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

  private transaction<T>(
    run: (tx: unknown) => Promise<T>,
    isolationLevel?: 'RepeatableRead',
  ): Promise<T> {
    return Promise.resolve(
      this.moduleOptions.prisma.$transaction(run, {
        ...this.moduleOptions.transaction,
        ...(isolationLevel ? { isolationLevel } : {}),
      }),
    );
  }

  /** Runs `beforeCreate`/`beforeUpdate` if the resource has it: it returns the data to write. */
  private async before(
    runtime: ResourceRuntime,
    name: 'beforeCreate' | 'beforeUpdate',
    data: Row,
    context: unknown,
  ): Promise<Row> {
    const hook = runtime.server.hooks?.[name] as LooseHook | undefined;
    if (!hook) return data;
    const result = await hook.call(runtime.server.hooks, data, context);
    if (typeof result !== 'object' || result === null || Array.isArray(result)) {
      throw new Error(`hooks.${name} of "${runtime.name}" must return the data to write`);
    }
    return result as Row;
  }

  /** Runs `afterSave`/`beforeDelete`/`afterDelete` if the resource has it. */
  private async after(
    runtime: ResourceRuntime,
    name: 'afterSave' | 'beforeDelete' | 'afterDelete',
    record: JsonRecord,
    context: unknown,
  ): Promise<void> {
    const hook = runtime.server.hooks?.[name] as LooseHook | undefined;
    if (hook) await hook.call(runtime.server.hooks, record, context);
  }

  /**
   * Every `belongsTo` foreign key in the body must name a record inside the *target's* scope for
   * the `options` operation (docs/protocol.md §11.2) → otherwise 422 on that field. So a P2003 on a write only happens in
   * a race.
   */
  private async checkForeignKeys(
    runtime: ResourceRuntime,
    data: Row,
    call: FilaCall,
    tx: unknown,
  ): Promise<void> {
    const errors: FieldErrors = {};
    for (const relation of runtime.whitelist.relations.values()) {
      if (!Object.hasOwn(data, relation.foreignKey)) continue;
      const value = data[relation.foreignKey];
      if (value === null || value === undefined) continue;
      const target = this.runtime(relation.resource);
      const parsed = relation.idCodec.schema.safeParse(value);
      if (!parsed.success) {
        addFieldError(
          errors,
          relation.foreignKey,
          `Invalid ${target.resource.label.toLowerCase()} id`,
        );
        continue;
      }
      // `options` is the operation that lists the records one may pick as a foreign key, so the
      // target's scope sees the same operation here as in `options/:relation`, not `create`/`update`
      // of the *parent* (WP1.2 review I1). The id is the codec's (normalized) value (N4).
      const scope = await this.scope(target, call, 'options');
      const found = await delegateOf(tx, target).count({
        where: andWhere(scope, { id: parsed.data as RecordId }),
      });
      if (found === 0) {
        addFieldError(
          errors,
          relation.foreignKey,
          `The selected ${target.resource.label.toLowerCase()} does not exist`,
        );
      }
    }
    if (Object.keys(errors).length > 0) throw filaHttpError(validationError(errors));
  }

  /**
   * The record as written, read back inside the transaction and inside the scope: a write that
   * leaves the scope is rolled back with 403 `forbidden` (docs/protocol.md §11.2).
   */
  private async readWritten(
    runtime: ResourceRuntime,
    tx: unknown,
    id: unknown,
    scope: WhereInput | undefined,
  ): Promise<JsonRecord> {
    const row = await delegateOf(tx, runtime).findFirst({
      where: andWhere(scope, { id: id as RecordId }),
      select: runtime.compiler.select,
    });
    if (!row) {
      throw filaHttpError(
        filaError(
          'forbidden',
          `The ${runtime.resource.label.toLowerCase()} would be outside your access`,
        ),
      );
    }
    return runtime.serialize(row);
  }
}

function delegateOf(client: unknown, runtime: ResourceRuntime): PrismaDelegateLike;
function delegateOf(
  client: unknown,
  runtime: ResourceRuntime,
  required: false,
): PrismaDelegateLike | undefined;
function delegateOf(
  client: unknown,
  runtime: ResourceRuntime,
  required = true,
): PrismaDelegateLike | undefined {
  const delegate =
    typeof client === 'object' && client !== null
      ? (client as Record<string, unknown>)[runtime.delegate]
      : undefined;
  const ok =
    typeof delegate === 'object' &&
    delegate !== null &&
    typeof (delegate as { findMany?: unknown }).findMany === 'function';
  if (!ok && required) throw new Error(`No Prisma delegate "${runtime.delegate}"`);
  return ok ? (delegate as PrismaDelegateLike) : undefined;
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

function idOf(row: Row): unknown {
  return row.id;
}
