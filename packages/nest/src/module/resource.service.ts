/**
 * The generic CRUD behind every generated controller (docs/protocol.md §2, §10, §11). Controllers
 * only bind routes; everything protocol-specific happens here, per resource runtime.
 */
import {
  type Ability,
  abilityChecker,
  addFieldError,
  applyFormRules,
  type BulkResponse,
  bulkRequestSchema,
  checkPasswordConfirmations,
  type FieldErrors,
  type FormRuleNodes,
  filaError,
  type ListResponse,
  type MeResponse,
  type MeUser,
  meUserSchema,
  notFoundError,
  type OptionsResponse,
  omitKeys,
  parseListQuery,
  parseOptionsQuery,
  passwordConfirmations,
  type RecordId,
  type ResourceAbilities,
  ResourceDefinitionError,
  splitVirtual,
  validationError,
  walkSchema,
} from '@fila-ts/core';
import {
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import type {
  FilaModuleOptions,
  FilaTransaction,
  FilaUser,
  PrismaDelegateLike,
  RelationServerOptions,
  ResourceContext,
  ResourceHookContext,
  ResourceOperation,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import {
  authorize,
  can,
  forbidden,
  type PolicySubject,
  recordAbilities,
  resourceAbilities,
  withAbilities,
} from '../policy/policy.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import {
  activeWhere,
  andWhere,
  assertWhere,
  compileOptionsQuery,
  toOption,
  uniqueWhere,
} from '../query/compile.ts';
import { relationScopes } from '../relations/relation-scope.ts';
import { FilaUploadService, type UploadWriteHandle } from '../storage/upload.service.ts';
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
    @Optional() private readonly uploads?: FilaUploadService,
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
    // The target's scope (docs/protocol.md §11.2, §18.2): options never list records the user
    // cannot use; for soft-delete targets `?search=` excludes trash while `?ids=` includes it.
    // A relation options scope (§19.3) narrows (or replaces) what may be picked; `?ids=` labels
    // the target's scope or the pickable records.
    const scopes = await this.relationScopes(runtime, relationName, call, 'options');
    const scope = parsed.value.ids === undefined ? scopes.pickable : scopes.labels;
    const args = compileOptionsQuery(relation, parsed.value, scope, {
      softDeletes: target.whitelist.softDeletes,
    });
    const rows = await delegateOf(this.moduleOptions.prisma, target).findMany(args);
    return { data: rows.map((row) => toOption(relation, row)) };
  }

  // ── writes: one interactive transaction each, hooks inside it ──

  /**
   * `POST /:resource`: 401 (guard) → policy `create` (403) → form rules and validation (422,
   * docs/protocol.md §12.2, §14.2): a user without permission gets 403 even with an invalid body.
   */
  async create(name: string, body: unknown, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const subject = this.subject(call);
    await authorize(runtime, subject, 'create');
    // Columns for Prisma; virtual keys (docs/protocol.md §19.1) only for the hooks.
    const { columns: data, virtual } = splitVirtual(
      runtime.resource.virtual ?? [],
      await this.validateWrite(runtime, subject, body),
    );
    const scope = await this.scope(runtime, call, 'create');
    const uploadHandle = this.uploads?.reserveForWrite(runtime, data, subject.user);
    let result: JsonRecord;
    try {
      result = await this.transaction(async (tx) => {
        const context = { ...this.hookContext(runtime, call, 'create', tx), virtual };
        await this.checkForeignKeys(runtime, data, call, tx, 'create');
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
    } catch (error) {
      uploadHandle?.rollback();
      throw error;
    }
    await uploadHandle?.commit();
    return result;
  }

  /**
   * `PATCH /:resource/:id`: 401 → id/scope (404) → policy `update` on the stored record (403) →
   * form rules and validation (422), all on the transaction's snapshot of the record.
   */
  async update(name: string, rawId: string, body: unknown, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const subject = this.subject(call);
    const scope = await this.scope(runtime, call, 'update');
    // Writes to a trashed record are 404 (docs/protocol.md §18.5).
    const activeScope = andWhere(scope, activeWhere(runtime.whitelist));
    let uploadHandle: UploadWriteHandle | undefined;
    let result: JsonRecord;
    try {
      result = await this.transaction(async (tx) => {
        const delegate = delegateOf(tx, runtime);
        const current = await delegate.findFirst({
          where: andWhere(activeScope, { id }),
          select: runtime.compiler.select,
        });
        if (!current) throw notFound(runtime);
        const stored = runtime.serialize(current);
        await authorize(runtime, subject, 'update', stored);
        const { columns: data, virtual } = splitVirtual(
          runtime.resource.virtual ?? [],
          await this.validateWrite(runtime, subject, body, stored),
        );
        uploadHandle = this.uploads?.reserveForWrite(runtime, data, subject.user, stored);
        const context = { ...this.hookContext(runtime, call, 'update', tx), virtual };
        await this.checkForeignKeys(runtime, data, call, tx, 'update', stored);
        const toWrite = await this.before(runtime, 'beforeUpdate', data, {
          ...context,
          record: stored,
        });
        // `{ id, AND: [activeScope] }`: a record that left the scope or was trashed is P2025 → 404 (I1).
        await delegate.update({
          where: uniqueWhere(activeScope, id),
          data: toWrite,
          select: ID_SELECT,
        });
        const record = await this.readWritten(runtime, tx, id, scope);
        await this.after(runtime, 'afterSave', record, context);
        return this.withRecordAbilities(runtime, subject, record);
      }, RECORD_ISOLATION);
    } catch (error) {
      uploadHandle?.rollback();
      throw error;
    }
    await uploadHandle?.commit();
    return result;
  }

  async remove(name: string, rawId: string, call: FilaCall): Promise<JsonRecord> {
    const runtime = this.runtime(name);
    const id = parseId(runtime, rawId);
    const scope = await this.scope(runtime, call, 'delete');
    // Soft-delete resources only delete active rows; a trashed row is 404 (docs/protocol.md §18.3).
    const softDeleteField = runtime.whitelist.softDeletes?.field;
    const activeScope = andWhere(scope, activeWhere(runtime.whitelist));
    const removed = await this.transaction(async (tx) => {
      const delegate = delegateOf(tx, runtime);
      const current = await delegate.findFirst({
        where: andWhere(activeScope, { id }),
        select: runtime.compiler.select,
      });
      if (!current) throw notFound(runtime);
      const record = runtime.serialize(current);
      await authorize(runtime, this.subject(call), 'delete', record);
      const context = this.hookContext(runtime, call, 'delete', tx);
      await this.after(runtime, 'beforeDelete', record, context);
      if (softDeleteField !== undefined) {
        const updated = await delegate.update({
          where: uniqueWhere(activeScope, id),
          data: { [softDeleteField]: new Date() },
          select: runtime.compiler.select,
        });
        const deletedRecord = runtime.serialize(updated);
        await this.after(runtime, 'afterDelete', deletedRecord, context);
        return deletedRecord;
      }
      await delegate.delete({ where: uniqueWhere(scope, id), select: ID_SELECT });
      await this.after(runtime, 'afterDelete', record, context);
      return record;
    }, RECORD_ISOLATION);
    if (softDeleteField === undefined) {
      await this.uploads?.deleteKeysForRecord(runtime, removed);
    }
    return removed;
  }

  /**
   * `POST /:resource/bulk/delete` (docs/protocol.md §10.3, §18.3): the ids inside the scope, all or
   * nothing (a P2003 or a vetoing hook → 409 for the whole batch). Ids that do not exist, are out
   * of the scope, or (with soft deletes) are already trashed are not counted. With delete hooks,
   * the records are loaded and the hooks run per record.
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
    const softDeleteField = runtime.whitelist.softDeletes?.field;
    const activeScope = andWhere(scope, activeWhere(runtime.whitelist));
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
            where: andWhere(activeScope, { id: { in: [...body.ids] } }),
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
        if (softDeleteField !== undefined) {
          const deletedAt = new Date();
          const { count } = await delegate.updateMany({
            where: andWhere(activeScope, { id: { in: [...ids] } }),
            data: { [softDeleteField]: deletedAt },
          });
          if (records.length > 0) {
            const stamp = deletedAt.toISOString();
            if (count === 0) {
              records = [];
            } else if (count < records.length) {
              // A `beforeDelete` moved a record out of the scope or trashed it: `afterDelete` only
              // hears about what this update really soft-deleted.
              const matched = (await delegate.findMany({
                where: andWhere(scope, { id: { in: [...ids] }, [softDeleteField]: deletedAt }),
                select: ID_SELECT,
              })) as Row[];
              const deletedIds = new Set(matched.map(idOf));
              records = records
                .filter((record) => deletedIds.has(record.id))
                .map((record) => ({ ...record, [softDeleteField]: stamp }));
            } else {
              records = records.map((record) => ({ ...record, [softDeleteField]: stamp }));
            }
          }
          for (const record of records) await this.after(runtime, 'afterDelete', record, context);
          return { count };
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
   * The body of a `POST` (no `stored`) or `PATCH` (the record read in the transaction), after the
   * policy (docs/protocol.md §14.2):
   * 1. the field policy (`policy.fields`, with the record on update);
   * 2. `applyFormRules` over the form: a hidden, disabled or denied field is not writable (its key is
   *    dropped, and its value reverted for the rules that depend on it, at the fixed point);
   *    `required` and select `options` are checked on the resulting values (`{ ...stored, ...body }`
   *    on update, so omitting a key skips nothing; the input schema's defaults on create);
   * 3. the remaining keys against `input`/`update`.
   * The errors of steps 2 and 3 are one 422. A denied key that is not a form field is dropped too
   * (the field policy covers every key of `input`, WP2.1 review N4).
   */
  private async validateWrite(
    runtime: ResourceRuntime,
    subject: PolicySubject,
    body: unknown,
    stored?: JsonRecord,
  ): Promise<Row> {
    const schema = stored ? runtime.resource.update : runtime.resource.input;
    // Not an object: nothing for the rules to read; the schema rejects it (422 `_form`).
    if (!isPlainObject(body)) return this.validateBody(schema, body);
    const denied = await this.deniedFields(runtime, subject, stored);
    // Strip denied keys before evaluating rules too: a forged denied key that is not a form field
    // must not influence dependent closures through `get(...)` either (WP2.1 review N4, §14.2).
    const sanitizedBody: Row = { ...body };
    for (const field of denied) delete sanitizedBody[field];
    const nodes = runtime.resource.form.schema as FormRuleNodes;
    const rules = applyFormRules(nodes, sanitizedBody, {
      operation: stored ? 'edit' : 'create',
      values: stored ? { ...stored, ...sanitizedBody } : sanitizedBody,
      record: stored,
      schema: stored ? undefined : runtime.resource.input,
      can: hasClosures(nodes) ? await this.formAbilities(runtime, subject, stored) : undefined,
      canWriteField: (field) => !denied.has(field),
    });
    // Password confirmations whose key is in the schema (docs/protocol.md §19.2): checked on what
    // the rules left, reported with the other errors, then dropped (never reach hooks or Prisma).
    const confirmations = checkPasswordConfirmations(
      passwordConfirmations(nodes, schema),
      rules.data,
    );
    const validated = await this.validateBody(
      schema,
      rules.data,
      mergeErrors(rules.errors, confirmations.errors),
    );
    return confirmations.drop.length > 0 ? omitKeys(validated, confirmations.drop) : validated;
  }

  /** Fields the field policy denies to this user (on this record, on update). */
  private async deniedFields(
    runtime: ResourceRuntime,
    subject: PolicySubject,
    record: JsonRecord | undefined,
  ): Promise<ReadonlySet<string>> {
    const denied = new Set<string>();
    const fields = (runtime.server.policy as { readonly fields?: unknown } | undefined)?.fields;
    if (!isPlainObject(fields)) return denied;
    for (const field of Object.keys(fields)) {
      if (typeof fields[field] !== 'function') continue;
      if (!(await can(runtime, subject, `field.${field}`, record))) denied.add(field);
    }
    return denied;
  }

  /**
   * `can` of the form closures on the server: the policy, already evaluated (docs/protocol.md
   * §14.3). Only computed for forms with closures (a policy rule may be expensive).
   */
  private async formAbilities(
    runtime: ResourceRuntime,
    subject: PolicySubject,
    record: JsonRecord | undefined,
  ): Promise<(ability: Ability) => boolean> {
    const abilities = await resourceAbilities(runtime, subject);
    if (!record) return abilityChecker(abilities);
    return abilityChecker(
      abilities,
      await recordAbilities(runtime, subject, record, {
        resourceAbilities: abilities,
        fields: false,
      }),
    );
  }

  /**
   * The body against its schema, as `FilaValidationPipe` does for a `@Body()` (NUL check, then the
   * schema; 422 with `errors` by path), with the form-rule errors (`ruleErrors`) in the same 422.
   * Runs after the policy, so a user without permission gets 403 whatever the body is
   * (docs/protocol.md §12.2).
   */
  private async validateBody(
    schema: unknown,
    body: unknown,
    ruleErrors: FieldErrors = {},
  ): Promise<Row> {
    let pipe = this.pipes.get(schema as object);
    if (!pipe) {
      pipe = new FilaValidationPipe(schema as StandardSchema);
      this.pipes.set(schema as object, pipe);
    }
    const failed = Object.keys(ruleErrors).length > 0;
    let data: Row;
    try {
      data = (await pipe.transform(body, { type: 'body' })) as Row;
    } catch (error) {
      throw failed ? withRuleErrors(error, ruleErrors) : error;
    }
    if (failed) throw filaHttpError(validationError(ruleErrors));
    return data;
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
    // A virtual key never reaches Prisma, even if the hook hands it back (docs/protocol.md §19.1).
    const virtual = runtime.resource.virtual ?? [];
    return virtual.length > 0 ? omitKeys(result as Row, virtual) : (result as Row);
  }

  /** The scopes of a `belongsTo` (docs/protocol.md §11.2, §19.3): pickable and labelled records. */
  private relationScopes(
    runtime: ResourceRuntime,
    relationName: string,
    call: FilaCall,
    operation: 'options' | 'create' | 'update',
    record?: JsonRecord,
  ) {
    const relation = runtime.whitelist.relations.get(relationName);
    if (!relation) throw new Error(`Unknown relation "${relationName}" of "${runtime.name}"`);
    const target = this.runtime(relation.resource);
    const servers = runtime.server.relations as
      | Readonly<Record<string, RelationServerOptions<unknown> | undefined>>
      | undefined;
    return relationScopes({
      options: servers && Object.hasOwn(servers, relationName) ? servers[relationName] : undefined,
      // `options` is the operation that lists the records one may pick as a foreign key, so the
      // target's scope sees the same operation for options and for the foreign key of a write
      // (WP1.2 review I1).
      targetScope: () => this.scope(target, call, 'options'),
      user: requestUser(call.request),
      resource: runtime.name,
      relation: relationName,
      operation,
      record,
      execution: call.execution,
    });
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
    operation: 'create' | 'update',
    record?: JsonRecord,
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
      // The records that may be picked through this relation (docs/protocol.md §19.3): the
      // target's scope for `options` (WP1.2 review I1) and/or the relation's options scope.
      // Soft-deleted targets are rejected with 422 (§18.2). Outside or missing: the same 422.
      const { pickable } = await this.relationScopes(
        runtime,
        relation.name,
        call,
        operation,
        record,
      );
      const found = await delegateOf(tx, target).count({
        where: andWhere(pickable, activeWhere(target.whitelist), { id: parsed.data as RecordId }),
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

function isPlainObject(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const closuresByForm = new WeakMap<FormRuleNodes, boolean>();

/** Whether any field or layout node of a form computes a rule with a closure (may call `can`). */
function hasClosures(nodes: FormRuleNodes): boolean {
  let result = closuresByForm.get(nodes);
  if (result === undefined) {
    const dynamic = (node: object, keys: readonly string[]) =>
      keys.some((key) => typeof (node as Record<string, unknown>)[key] === 'function');
    result = walkSchema(nodes).some(
      ({ leaf, containers }) =>
        dynamic(leaf, ['visible', 'disabled', 'required', 'options']) ||
        containers.some((container) => dynamic(container, ['visible'])),
    );
    closuresByForm.set(nodes, result);
  }
  return result;
}

/** Both sets of field errors in one (the first set's messages first). */
function mergeErrors(first: FieldErrors, second: FieldErrors): FieldErrors {
  if (Object.keys(second).length === 0) return first;
  const merged: FieldErrors = {};
  for (const errors of [first, second]) {
    for (const [path, messages] of Object.entries(errors)) {
      for (const message of messages) addFieldError(merged, path, message);
    }
  }
  return merged;
}

/** A schema 422 with the form-rule errors added (rule messages first); other errors unchanged. */
function withRuleErrors(error: unknown, ruleErrors: FieldErrors): unknown {
  if (!(error instanceof HttpException)) return error;
  const response = error.getResponse() as { code?: unknown; errors?: unknown };
  if (response?.code !== 'validation' || !isPlainObject(response.errors)) return error;
  const merged: FieldErrors = {};
  for (const [path, messages] of Object.entries(ruleErrors)) {
    for (const message of messages) addFieldError(merged, path, message);
  }
  for (const [path, messages] of Object.entries(response.errors)) {
    if (!Array.isArray(messages)) continue;
    for (const message of messages) addFieldError(merged, path, String(message));
  }
  return filaHttpError(validationError(merged));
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
