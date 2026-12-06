/**
 * The generic CRUD behind every generated controller (docs/protocol.md §2, §10, §11). Controllers
 * only bind routes; everything protocol-specific happens here, per resource runtime.
 */
import {
  addFieldError,
  type BulkResponse,
  bulkRequestSchema,
  type FieldErrors,
  filaError,
  type ListResponse,
  type MeResponse,
  type MeUser,
  meUserSchema,
  notFoundError,
  type OptionsResponse,
  parseListQuery,
  parseOptionsQuery,
  type RecordId,
  type ResourceAbilities,
  ResourceDefinitionError,
  validationError,
} from '@fila-ts/core';
import { type ExecutionContext, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  FilaModuleOptions,
  FilaTransaction,
  FilaUser,
  PrismaDelegateLike,
  ResourceContext,
  ResourceHookContext,
  ResourceOperation,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import {
  authorize,
  can,
  dropDeniedFields,
  forbidden,
  type PolicySubject,
  recordAbilities,
  resourceAbilities,
  withAbilities,
} from '../policy/policy.ts';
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
import { FilaValidationPipe, type StandardSchema } from './validation.pipe.ts';

/** What a handler passes for each request. */
export interface FilaCall {
  readonly request: FilaRequest & object;
  readonly execution: ExecutionContext;
}

type Row = Record<string, unknown>;
type LooseHook = (value: unknown, context: unknown) => unknown;

const ID_SELECT = Object.freeze({ id: true });

/**
 * `update`/`remove` read the record, decide the policy and hooks on it, then write: one snapshot,
 * so a concurrent change between the decision and the write is P2034 → 409 instead of a write on a
 * record the policy never saw (WP2.1 review I1; same as `bulkDelete`).
 */
const RECORD_ISOLATION = 'RepeatableRead' as const;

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
    const { strictPolicies, describeUser } = this.moduleOptions;
    if (strictPolicies !== undefined && typeof strictPolicies !== 'boolean') {
      issues.push('strictPolicies must be a boolean');
    }
    if (describeUser !== undefined && typeof describeUser !== 'function') {
      issues.push('describeUser must be a function');
    }
    if (issues.length > 0) throw new ResourceDefinitionError('FilaModule', issues);
  }

  // ── reads ──

  async list(name: string, call: FilaCall): Promise<ListResponse<JsonRecord>> {
    const runtime = this.runtime(name);
    const subject = this.subject(call);
    await authorize(runtime, subject, 'viewAny');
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
    const data = rows.map((row) => runtime.serialize(row));
    // docs/protocol.md §12.4: `$abilities` on every row unless the resource opts out.
    if (runtime.server.listRecordAbilities === false) return { data, total };
    const abilities = await resourceAbilities(runtime, subject);
    return {
      data: await Promise.all(
        data.map(async (record) =>
          withAbilities(
            record,
            await recordAbilities(runtime, subject, record, {
              resourceAbilities: abilities,
              fields: false,
            }),
          ),
        ),
      ),
      total,
    };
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
    const record = runtime.serialize(row);
    // The scope first (404), then the policy (403): the policy never reveals a row (§12.5).
    const subject = this.subject(call);
    await authorize(runtime, subject, 'view', record);
    return this.withRecordAbilities(runtime, subject, record);
  }

  async options(name: string, relationName: string, call: FilaCall): Promise<OptionsResponse> {
    const runtime = this.runtime(name);
    const relation = runtime.whitelist.relations.get(relationName);
    if (!relation) {
      throw filaHttpError(notFoundError(`"${relationName}" is not a relation of ${name}`));
    }
    const target = this.runtime(relation.resource);
    // docs/protocol.md §12.2: the parent (`viewAny || create`; not `update`, a record ability) and
    // the target (`viewAny`): options list target records, so they need the right to list them.
    const subject = this.subject(call);
    const parent =
      (await can(runtime, subject, 'viewAny')) || (await can(runtime, subject, 'create'));
    if (!parent) throw forbidden(runtime, 'viewAny');
    await authorize(target, subject, 'viewAny');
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

  /**
   * `POST /:resource`: 401 (guard) → policy `create` (403) → field policy → validation (422,
   * docs/protocol.md §12.2): a user without permission gets 403 even with an invalid body.
   */
  async create(name: string, body: unknown, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const subject = this.subject(call);
    await authorize(runtime, subject, 'create');
    const data = await this.validateBody(
      runtime.resource.input,
      await dropDeniedFields(runtime, subject, body),
    );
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
      // Inside the transaction: a rule that throws aborts the write too.
      return this.withRecordAbilities(runtime, subject, record);
    });
  }

  /**
   * `PATCH /:resource/:id`: 401 → id/scope (404) → policy `update` on the stored record (403) →
   * field policy → validation (422), all on the transaction's snapshot of the record.
   */
  async update(name: string, rawId: string, body: unknown, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const subject = this.subject(call);
    const scope = await this.scope(runtime, call, 'update');
    return this.transaction(async (tx) => {
      const delegate = delegateOf(tx, runtime);
      const current = await delegate.findFirst({
        where: andWhere(scope, { id }),
        select: runtime.compiler.select,
      });
      if (!current) throw notFound(runtime);
      const stored = runtime.serialize(current);
      await authorize(runtime, subject, 'update', stored);
      const data = await this.validateBody(
        runtime.resource.update,
        await dropDeniedFields(runtime, subject, body, stored),
      );
      const context = this.hookContext(runtime, call, 'update', tx);
      await this.checkForeignKeys(runtime, data, call, tx);
      const toWrite = await this.before(runtime, 'beforeUpdate', data, {
        ...context,
        record: stored,
      });
      // `{ id, AND: [scope] }`: a record that left the scope meanwhile is P2025 → 404 (I1).
      await delegate.update({ where: uniqueWhere(scope, id), data: toWrite, select: ID_SELECT });
      const record = await this.readWritten(runtime, tx, id, scope);
      await this.after(runtime, 'afterSave', record, context);
      return this.withRecordAbilities(runtime, subject, record);
    }, RECORD_ISOLATION);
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
      await authorize(runtime, this.subject(call), 'delete', record);
      const context = this.hookContext(runtime, call, 'delete', tx);
      await this.after(runtime, 'beforeDelete', record, context);
      await delegate.delete({ where: uniqueWhere(scope, id), select: ID_SELECT });
      await this.after(runtime, 'afterDelete', record, context);
      return record;
    }, RECORD_ISOLATION);
  }

  /**
   * `POST /:resource/bulk/delete` (docs/protocol.md §10.3): the ids inside the scope, all or nothing
   * (a P2003 or a vetoing hook → 409 for the whole batch). Ids that do not exist or are out of the
   * scope are not counted. With delete hooks, the records are loaded and the hooks run per record.
   */
  async bulkDelete(name: string, rawBody: unknown, call: FilaCall): Promise<BulkResponse> {
    const runtime = this.runtime(name);
    const subject = this.subject(call);
    // 401 → policy `deleteAny` (403) → body (422) → per record: scope (not counted), then `delete`
    // (denied records are neither deleted nor counted; docs/protocol.md §12.2).
    await authorize(runtime, subject, 'deleteAny');
    const body = (await this.validateBody(bulkRequestSchema(runtime.resource.id), rawBody)) as {
      readonly ids: readonly RecordId[];
    };
    const scope = await this.scope(runtime, call, 'bulkDelete');
    const hooks = runtime.server.hooks;
    const withHooks = Boolean(hooks?.beforeDelete || hooks?.afterDelete);
    const withPolicy = runtime.server.policy !== undefined;
    // With hooks or a policy the records are read, checked or shown to the hooks, and then deleted:
    // one snapshot for all of it, so a concurrent change to a record the hooks (or the policy) saw
    // is P2034 → 409, not a silent mismatch between what was decided and what was deleted (WP1.2
    // review I6).
    return this.transaction(
      async (tx) => {
        const delegate = delegateOf(tx, runtime);
        let ids: readonly unknown[] = body.ids;
        let records: JsonRecord[] = [];
        const context = this.hookContext(runtime, call, 'bulkDelete', tx);
        if (withHooks || withPolicy) {
          const rows = (await delegate.findMany({
            where: andWhere(scope, { id: { in: [...body.ids] } }),
            orderBy: [{ id: 'asc' }],
            select: runtime.compiler.select,
          })) as Row[];
          const allowed: { id: unknown; record: JsonRecord }[] = [];
          for (const row of rows) {
            const record = runtime.serialize(row);
            if (!withPolicy || (await can(runtime, subject, 'delete', record))) {
              allowed.push({ id: idOf(row), record });
            }
          }
          ids = allowed.map((entry) => entry.id);
          if (withHooks) {
            records = allowed.map((entry) => entry.record);
            for (const record of records) {
              await this.after(runtime, 'beforeDelete', record, context);
            }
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
      withHooks || withPolicy ? 'RepeatableRead' : undefined,
    );
  }

  // ── abilities ──

  /**
   * `GET /_me` (docs/protocol.md §12.3): the user as `describeUser` shows it (only its known keys,
   * never the user object) and the resource abilities of every resource with a controller.
   */
  async me(call: FilaCall): Promise<MeResponse> {
    const subject = this.subject(call);
    const describeUser = this.moduleOptions.describeUser;
    const user = describeUser ? toMeUser(await describeUser(subject.user as FilaUser)) : {};
    const resources: Record<string, ResourceAbilities> = {};
    for (const runtime of this.registry.runtimes.values()) {
      if (!runtime.controller) continue;
      Object.defineProperty(resources, runtime.name, {
        value: await resourceAbilities(runtime, subject),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return { user, resources };
  }

  // ── helpers ──

  private subject(call: FilaCall): PolicySubject {
    return {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
  }

  /** The record with `$abilities`, including `fields` (single-record responses, §12.4). */
  private async withRecordAbilities(
    runtime: ResourceRuntime,
    subject: PolicySubject,
    record: JsonRecord,
  ): Promise<JsonRecord> {
    const abilities = await resourceAbilities(runtime, subject);
    return withAbilities(
      record,
      await recordAbilities(runtime, subject, record, {
        resourceAbilities: abilities,
        fields: true,
      }),
    );
  }

  /**
   * The body against its schema, as `FilaValidationPipe` does for a `@Body()` (NUL check, then the
   * schema; 422 with `errors` by path). Runs here, after the policy, so a user without permission
   * gets 403 whatever the body is (docs/protocol.md §12.2). WP2.4 inserts `applyFormRules` before it.
   */
  private async validateBody(schema: unknown, body: unknown): Promise<Row> {
    let pipe = this.pipes.get(schema as object);
    if (!pipe) {
      pipe = new FilaValidationPipe(schema as StandardSchema);
      this.pipes.set(schema as object, pipe);
    }
    return (await pipe.transform(body, { type: 'body' })) as Row;
  }

  private readonly pipes = new WeakMap<object, FilaValidationPipe>();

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

const ME_USER_KEYS = ['id', 'name', 'email', 'avatarUrl'] as const;

/**
 * Only the known keys of what `describeUser` returned (a host returning the whole user leaks
 * nothing else), validated: an invalid value is a host bug → 500, never sent.
 */
function toMeUser(value: unknown): MeUser {
  if (typeof value !== 'object' || value === null) {
    throw new Error('describeUser must return an object ({ id?, name?, email?, avatarUrl? })');
  }
  const picked: Record<string, unknown> = {};
  for (const key of ME_USER_KEYS) {
    const field = (value as Record<string, unknown>)[key];
    if (field !== undefined) picked[key] = field;
  }
  const parsed = meUserSchema.safeParse(picked);
  if (!parsed.success) {
    throw new Error(
      `describeUser returned an invalid user: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  }
  return parsed.data;
}
