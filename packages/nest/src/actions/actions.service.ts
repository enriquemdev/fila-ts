/**
 * `POST /:resource/actions/:action` (WP2.2, docs/protocol.md §13.2–§13.4): runs a custom action of a
 * resource, in this order:
 *
 * 1. the action (404 when the resource has none by that name; built-ins never run here until soft
 *    deletes bring `restore`/`forceDelete`, WP2.6);
 * 2. the envelope (`actionEnvelopeSchema(kind, codec, { hasForm })`, strict) and `findNulPath` → 422;
 * 3. one interactive transaction (`RepeatableRead` when it reads records, as update/remove):
 *    - the record (row: 404 outside the scope) or records (bulk: ids outside the scope do not count);
 *    - the policy (`action.<name>` by kind: header `(user)`, row `(user, record)`, bulk gate `any`
 *      then `record` per record) → 403, or skipped in bulk;
 *    - `visible` (`isActionVisible`, same function as the client, fails closed) → 403, or skipped;
 *    - the form rules (`applyFormRules` with `schema: action.form`) and the form schema → 422 under
 *      `data.<field>`;
 *    - the handler, with the records that passed (bulk: not called when none did), the `scope`
 *      (every kind, header included) and `afterCommit`;
 *    - row: the record read again through the scope, with `$abilities` (or `undefined` when it left
 *      the scope, or the user may not `view` it);
 * 4. after the commit, the effects queued with `afterCommit`.
 */
import {
  type Ability,
  ACTION_DATA_KEY,
  type ActionHandlerResult,
  type ActionKind,
  type ActionResponse,
  type AnyActionDefinition,
  type AnyValues,
  abilityChecker,
  actionEnvelopeSchema,
  actionNotificationSchema,
  actionRedirectSchema,
  applyFormRules,
  BUILTIN_ACTIONS,
  builtinActionKind,
  evaluateRecordAbilities,
  type FieldErrors,
  FORM_ERROR_KEY,
  type FormRuleNodes,
  findNulPath,
  isActionVisible,
  issuesToFieldErrors,
  notFoundError,
  type ParsedActionEnvelope,
  prefixErrors,
  type RecordId,
  type ResourceAbilities,
  type ResourcePolicy,
  validationError,
} from '@fila-ts/core';
import { Inject, Injectable, Logger } from '@nestjs/common';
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
import { FILA_REGISTRY } from '../module/constants.ts';
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import { filaHttpError, requestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { NUL_MESSAGE } from '../module/validation.pipe.ts';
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
import { activeWhere, andWhere, assertWhere, trashedWhere, uniqueWhere } from '../query/compile.ts';

type Row = Record<string, unknown>;
type LooseHandler = (context: unknown) => unknown;
type LooseHook = (record: unknown, context: unknown) => unknown;
type SoftDeleteAction = 'restore' | 'forceDelete';

const BUILTINS: ReadonlySet<string> = new Set(BUILTIN_ACTIONS);
const ID_SELECT = Object.freeze({ id: true });

/** The custom action of a resource by name (own property only), or `undefined`. */
export function customAction(
  runtime: ResourceRuntime,
  name: string,
): AnyActionDefinition | undefined {
  if (BUILTINS.has(name)) return undefined;
  const actions = runtime.resource.actions as Readonly<Record<string, AnyActionDefinition>>;
  return Object.hasOwn(actions, name) ? actions[name] : undefined;
}

@Injectable()
export class FilaActionsService {
  private readonly logger = new Logger('FilaActionsService');

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {}

  async run(
    name: string,
    actionName: string,
    body: unknown,
    call: FilaCall,
  ): Promise<ActionResponse> {
    const runtime = this.runtime(name);
    // Built-in soft-delete actions (§13.2, §18.4): `restore` and `forceDelete`, only when the
    // resource uses soft deletes (otherwise 404). `create`, `view`, `edit`, `delete` are 404.
    if (actionName === 'restore' || actionName === 'forceDelete') {
      if (!runtime.whitelist.softDeletes) {
        throw filaHttpError(
          notFoundError(`"${actionName}" is not an action of ${runtime.resource.label}`),
        );
      }
      return this.runSoftDeleteAction(runtime, actionName, body, call);
    }
    const definition = customAction(runtime, actionName);
    if (!definition) {
      throw filaHttpError(
        notFoundError(`"${actionName}" is not an action of ${runtime.resource.label}`),
      );
    }
    const envelope = this.parseEnvelope(runtime, definition, body);
    const subject: PolicySubject = {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
    // Every kind evaluates the scope (WP2.2 review S1): a scope that throws refuses the request, and
    // the handler gets it to filter whatever it reads or writes besides `record`/`records`.
    const scope = await this.scope(runtime, call, 'action');
    const afterCommit: AfterCommit[] = [];
    const execution: Execution = {
      runtime,
      definition,
      actionName,
      subject,
      call,
      scope,
      afterCommit,
    };
    const response = await this.transaction(
      (tx) => {
        switch (envelope.kind) {
          case 'header':
            return this.header(execution, envelope.data, tx);
          case 'row':
            return this.row(execution, envelope.id, envelope.data, tx);
          case 'bulk':
            return this.bulk(execution, envelope.ids, envelope.data, tx);
        }
      },
      // Header actions read no record: the database default. Row and bulk decide on the records
      // they read, so a concurrent change between the decision and the handler's write is P2034
      // → 409 (as update/remove, WP2.1 review I1).
      envelope.kind === 'header' ? undefined : 'RepeatableRead',
    );
    await this.runAfterCommit(runtime, actionName, afterCommit);
    return response;
  }

  /**
   * The handler's `afterCommit` effects, once the transaction committed (WP2.2 review M5): in
   * order, each awaited; one that throws is logged and the response stays the action's.
   */
  private async runAfterCommit(
    runtime: ResourceRuntime,
    actionName: string,
    effects: readonly AfterCommit[],
  ): Promise<void> {
    for (const effect of effects) {
      try {
        await effect();
      } catch (error) {
        this.logger.error(
          `An afterCommit effect of action "${actionName}" of "${runtime.name}" failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  // ── soft-delete built-ins (`restore`, `forceDelete`, docs/protocol.md §18.4) ──

  private async runSoftDeleteAction(
    runtime: ResourceRuntime,
    actionName: SoftDeleteAction,
    body: unknown,
    call: FilaCall,
  ): Promise<ActionResponse> {
    const envelope = this.parseBuiltinEnvelope(runtime, body);
    const subject: PolicySubject = {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
    const scope = await this.scope(runtime, call, actionName);
    return this.transaction(
      (tx) =>
        envelope.kind === 'row'
          ? this.softDeleteRow(runtime, actionName, envelope.id, subject, call, scope, tx)
          : this.softDeleteBulk(runtime, actionName, envelope.ids, subject, call, scope, tx),
      'RepeatableRead',
    );
  }

  private async softDeleteRow(
    runtime: ResourceRuntime,
    actionName: SoftDeleteAction,
    id: RecordId,
    subject: PolicySubject,
    call: FilaCall,
    scope: WhereInput | undefined,
    tx: unknown,
  ): Promise<ActionResponse> {
    const softDeletes = runtime.whitelist.softDeletes;
    if (!softDeletes) {
      throw filaHttpError(
        notFoundError(`"${actionName}" is not an action of ${runtime.resource.label}`),
      );
    }
    const delegate = delegateOf(tx, runtime);
    const trashedScope = andWhere(scope, trashedWhere(softDeletes));
    const row = await delegate.findFirst({
      where: andWhere(trashedScope, { id }),
      select: runtime.compiler.select,
    });
    // Scope + trashed first (404), then policy (403): active or out-of-scope records are 404.
    if (!row) throw filaHttpError(notFoundError(`${runtime.resource.label} not found`));
    const record = runtime.serialize(row);
    await authorize(runtime, subject, actionName, record);
    const context = this.hookContext(runtime, call, actionName, tx);
    if (actionName === 'restore') {
      await this.runHook(runtime, 'beforeRestore', record, context);
      const updated = await delegate.update({
        where: uniqueWhere(trashedScope, id),
        data: { [softDeletes.field]: null },
        select: runtime.compiler.select,
      });
      const restored = runtime.serialize(updated);
      await this.runHook(runtime, 'afterRestore', restored, context);
      const after = await delegate.findFirst({
        where: andWhere(scope, { id }),
        select: runtime.compiler.select,
      });
      let response: Row | undefined;
      const serialized = after ? runtime.serialize(after) : undefined;
      // As a custom row action: only a record the user may `view` is returned (§13.4).
      if (serialized && (await can(runtime, subject, 'view', serialized))) {
        const abilities = await resourceAbilities(runtime, subject);
        response = withAbilities(
          serialized,
          await recordAbilities(runtime, subject, serialized, {
            resourceAbilities: abilities,
            fields: true,
          }),
        );
      }
      return { count: 1, skipped: 0, ...(response ? { record: response } : {}) };
    }
    await this.runHook(runtime, 'beforeDelete', record, context);
    await delegate.delete({
      where: uniqueWhere(trashedScope, id),
      select: ID_SELECT,
    });
    await this.runHook(runtime, 'afterDelete', record, context);
    return { count: 1, skipped: 0 };
  }

  private async softDeleteBulk(
    runtime: ResourceRuntime,
    actionName: SoftDeleteAction,
    ids: readonly RecordId[],
    subject: PolicySubject,
    call: FilaCall,
    scope: WhereInput | undefined,
    tx: unknown,
  ): Promise<ActionResponse> {
    const softDeletes = runtime.whitelist.softDeletes;
    if (!softDeletes) {
      throw filaHttpError(
        notFoundError(`"${actionName}" is not an action of ${runtime.resource.label}`),
      );
    }
    const anyAbility = actionName === 'restore' ? 'restoreAny' : 'forceDeleteAny';
    await authorize(runtime, subject, anyAbility);
    const delegate = delegateOf(tx, runtime);
    const trashedScope = andWhere(scope, trashedWhere(softDeletes));
    const rows = (await delegate.findMany({
      where: andWhere(trashedScope, { id: { in: [...ids] } }),
      orderBy: [{ id: 'asc' }],
      select: runtime.compiler.select,
    })) as Row[];
    const allowed: { id: RecordId; record: JsonRecord }[] = [];
    for (const row of rows) {
      const record = runtime.serialize(row);
      if (!(await can(runtime, subject, actionName, record))) continue;
      allowed.push({ id: row.id as RecordId, record });
    }
    const skipped = rows.length - allowed.length;
    if (allowed.length === 0) return { count: 0, skipped };
    const context = this.hookContext(runtime, call, actionName, tx);
    const allowedIds = allowed.map((entry) => entry.id);
    if (actionName === 'restore') {
      for (const entry of allowed) {
        await this.runHook(runtime, 'beforeRestore', entry.record, context);
      }
      const { count } = await delegate.updateMany({
        where: andWhere(trashedScope, { id: { in: allowedIds } }),
        data: { [softDeletes.field]: null },
      });
      if (runtime.server.hooks?.afterRestore && count > 0) {
        let restoredRecords = allowed.map((entry) => ({
          ...entry.record,
          [softDeletes.field]: null,
        }));
        if (count < allowed.length) {
          const stillTrashed = (await delegate.findMany({
            where: { id: { in: allowedIds }, [softDeletes.field]: { not: null } },
            select: ID_SELECT,
          })) as Row[];
          const trashedIds = new Set(stillTrashed.map((row) => row.id));
          restoredRecords = restoredRecords.filter((record) => !trashedIds.has(record.id));
        }
        for (const record of restoredRecords) {
          await this.runHook(runtime, 'afterRestore', record, context);
        }
      }
      return { count, skipped };
    }
    for (const entry of allowed) {
      await this.runHook(runtime, 'beforeDelete', entry.record, context);
    }
    const { count } = await delegate.deleteMany({
      where: andWhere(trashedScope, { id: { in: allowedIds } }),
    });
    if (runtime.server.hooks?.afterDelete && count > 0) {
      let deletedRecords = allowed.map((entry) => entry.record);
      if (count < allowed.length) {
        const left = (await delegate.findMany({
          where: { id: { in: allowedIds } },
          select: ID_SELECT,
        })) as Row[];
        const alive = new Set(left.map((row) => row.id));
        deletedRecords = deletedRecords.filter((record) => !alive.has(record.id));
      }
      for (const record of deletedRecords) {
        await this.runHook(runtime, 'afterDelete', record, context);
      }
    }
    return { count, skipped };
  }

  // ── kinds ──

  private async header(execution: Execution, rawData: Row, tx: unknown): Promise<ActionResponse> {
    const { runtime, definition, actionName, subject } = execution;
    if (!(await can(runtime, subject, `action.${actionName}`))) {
      throw forbidden(runtime, `action.${actionName}`);
    }
    const abilities = await resourceAbilities(runtime, subject);
    const checker = abilityChecker(abilities);
    if (!isActionVisible(definition, { record: undefined, can: checker })) {
      throw forbidden(runtime, `action.${actionName}`);
    }
    const data = this.validateData(definition, rawData, undefined, checker);
    const result = await this.handle(execution, tx, { data });
    return { count: 0, skipped: 0, ...result };
  }

  private async row(
    execution: Execution,
    id: RecordId,
    rawData: Row,
    tx: unknown,
  ): Promise<ActionResponse> {
    const { runtime, definition, actionName, subject, scope } = execution;
    const delegate = delegateOf(tx, runtime);
    // Custom actions on a trashed record are 404 (docs/protocol.md §18.5).
    const activeScope = andWhere(scope, activeWhere(runtime.whitelist));
    const row = await delegate.findFirst({
      where: andWhere(activeScope, { id }),
      select: runtime.compiler.select,
    });
    // The scope first (404), then the policy (403): the policy never reveals a row (§12.5).
    if (!row) throw filaHttpError(notFoundError(`${runtime.resource.label} not found`));
    const record = runtime.serialize(row);
    if (!(await can(runtime, subject, `action.${actionName}`, record))) {
      throw forbidden(runtime, `action.${actionName}`);
    }
    const abilities = await resourceAbilities(runtime, subject);
    const checker = await this.recordChecker(runtime, subject, record, abilities);
    if (!isActionVisible(definition, { record: record as AnyValues, can: checker })) {
      throw forbidden(runtime, `action.${actionName}`);
    }
    const data = this.validateData(definition, rawData, record, checker);
    const result = await this.handle(execution, tx, { data, record });
    // Always read again through the active scope (§13.4): the handler may have changed, deleted,
    // trashed, or moved the record out of the scope (then `record: undefined`).
    const after = await delegate.findFirst({
      where: andWhere(activeScope, { id }),
      select: runtime.compiler.select,
    });
    // Only a record the user may `view` is returned (WP2.2 review S2): the policy may allow the
    // action and deny reading the record (then `record` is omitted, as when it left the scope).
    let response: Row | undefined;
    if (after) {
      const serialized = runtime.serialize(after);
      if (await can(runtime, subject, 'view', serialized)) {
        response = withAbilities(
          serialized,
          await recordAbilities(runtime, subject, serialized, {
            resourceAbilities: abilities,
            fields: true,
          }),
        );
      }
    }
    return { count: 1, skipped: 0, ...result, ...(response ? { record: response } : {}) };
  }

  private async bulk(
    execution: Execution,
    ids: readonly RecordId[],
    rawData: Row,
    tx: unknown,
  ): Promise<ActionResponse> {
    const { runtime, definition, actionName, subject, scope } = execution;
    // The gate (`any(user)`, or the user-only rule): 403 before reading anything.
    if (!(await can(runtime, subject, `action.${actionName}`))) {
      throw forbidden(runtime, `action.${actionName}`);
    }
    const activeScope = andWhere(scope, activeWhere(runtime.whitelist));
    const rows = (await delegateOf(tx, runtime).findMany({
      where: andWhere(activeScope, { id: { in: [...ids] } }),
      orderBy: [{ id: 'asc' }],
      select: runtime.compiler.select,
    })) as Row[];
    const abilities = await resourceAbilities(runtime, subject);
    const allowed: JsonRecord[] = [];
    for (const row of rows) {
      const record = runtime.serialize(row);
      // Denied by the policy or not visible for this record: skipped, not an error.
      if (!(await can(runtime, subject, `action.${actionName}`, record))) continue;
      const checker = await this.recordChecker(runtime, subject, record, abilities);
      if (!isActionVisible(definition, { record: record as AnyValues, can: checker })) continue;
      allowed.push(record);
    }
    const skipped = rows.length - allowed.length;
    // The form is about the request, not a record: resource abilities only.
    const data = this.validateData(definition, rawData, undefined, abilityChecker(abilities));
    if (allowed.length === 0) return { count: 0, skipped };
    const result = await this.handle(execution, tx, { data, records: allowed });
    return { count: allowed.length, skipped, ...result };
  }

  // ── steps ──

  /** Envelope of `restore` / `forceDelete`: `{ id }` (row) or `{ ids }` (bulk), no form (§13.2). */
  private parseBuiltinEnvelope(
    runtime: ResourceRuntime,
    body: unknown,
  ): Extract<ParsedActionEnvelope, { readonly kind: 'row' | 'bulk' }> {
    const nul = findNulPath(body);
    if (nul) {
      throw filaHttpError(validationError({ [nul.join('.') || FORM_ERROR_KEY]: [NUL_MESSAGE] }));
    }
    const kind = builtinActionKind(body);
    if (!kind) {
      throw filaHttpError(validationError({ [FORM_ERROR_KEY]: ['Expected either "id" or "ids"'] }));
    }
    const schema = actionEnvelopeSchema(kind, runtime.resource.id, { hasForm: false });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw filaHttpError(validationError(issuesToFieldErrors(parsed.error.issues)));
    }
    return parsed.data as Extract<ParsedActionEnvelope, { readonly kind: 'row' | 'bulk' }>;
  }

  /** Envelope (§13.2) and NUL check (§2) → 422 with `errors` in `id`, `ids`, `data` or `_form`. */
  private parseEnvelope(
    runtime: ResourceRuntime,
    definition: AnyActionDefinition,
    body: unknown,
  ): ParsedActionEnvelope {
    const nul = findNulPath(body);
    if (nul) {
      throw filaHttpError(validationError({ [nul.join('.') || FORM_ERROR_KEY]: [NUL_MESSAGE] }));
    }
    const schema = actionEnvelopeSchema(definition.kind as ActionKind, runtime.resource.id, {
      hasForm: definition.form !== undefined,
    });
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) {
      throw filaHttpError(validationError(issuesToFieldErrors(parsed.error.issues)));
    }
    return parsed.data;
  }

  /**
   * The form rules (§14.2, `operation: 'action'`, the form's defaults included) and then the form
   * schema; both sets of errors in one 422 under `data.<field>`. Without a form, `data` was already
   * checked to be empty by the envelope and the handler gets `undefined`.
   */
  private validateData(
    definition: AnyActionDefinition,
    rawData: Row,
    record: JsonRecord | undefined,
    checker: (ability: Ability) => boolean,
  ): unknown {
    const form = definition.form;
    if (form === undefined) return undefined;
    const rules = applyFormRules((definition.fields ?? []) as FormRuleNodes, rawData, {
      operation: 'action',
      values: rawData,
      record: record as AnyValues | undefined,
      schema: form,
      can: checker,
    });
    const errors: FieldErrors = { ...rules.errors };
    const parsed = form.safeParse(rules.data);
    if (!parsed.success) {
      for (const [key, messages] of Object.entries(issuesToFieldErrors(parsed.error.issues))) {
        // A field already `Required` by the rules does not need the schema's message too.
        if (!Object.hasOwn(errors, key)) errors[key] = [...messages];
      }
    }
    if (Object.keys(errors).length > 0) {
      throw filaHttpError(validationError(prefixErrors(errors, ACTION_DATA_KEY)));
    }
    return parsed.success ? parsed.data : undefined;
  }

  /** Runs the handler inside the transaction and checks what it returned (a bad value is a 500). */
  private async handle(
    execution: Execution,
    tx: unknown,
    extra: {
      readonly data: unknown;
      readonly record?: JsonRecord;
      readonly records?: JsonRecord[];
    },
  ): Promise<ActionHandlerResult> {
    const { runtime, actionName, call, scope, afterCommit } = execution;
    const handlers = runtime.server.actions as Readonly<Record<string, unknown>> | undefined;
    const handler =
      handlers && Object.hasOwn(handlers, actionName) ? handlers[actionName] : undefined;
    // Checked at startup (`checkActionHandlers`); kept as a guard, never a silent success.
    if (typeof handler !== 'function') {
      throw new Error(`No handler for action "${actionName}" of "${runtime.name}"`);
    }
    const context: ResourceHookContext<unknown> & Row = {
      user: requestUser(call.request),
      resource: runtime.name,
      operation: 'action',
      execution: call.execution,
      tx: tx as FilaTransaction,
      action: actionName,
      scope,
      afterCommit: (effect: AfterCommit) => {
        if (typeof effect !== 'function') {
          throw new TypeError(`afterCommit of action "${actionName}" expects a function`);
        }
        afterCommit.push(effect);
      },
      ...extra,
    };
    const result = await (handler as LooseHandler).call(handlers, context);
    return this.checkResult(runtime, actionName, result);
  }

  private checkResult(
    runtime: ResourceRuntime,
    actionName: string,
    result: unknown,
  ): ActionHandlerResult {
    if (result === undefined || result === null) return {};
    const where = `The handler of action "${actionName}" of "${runtime.name}"`;
    if (typeof result !== 'object' || Array.isArray(result)) {
      throw new Error(`${where} must return { notification?, redirect? } or nothing`);
    }
    const { notification, redirect, ...rest } = result as Row;
    const extra = Object.keys(rest);
    if (extra.length > 0) {
      throw new Error(`${where} returned unknown keys: ${extra.join(', ')}`);
    }
    const out: { notification?: unknown; redirect?: unknown } = {};
    if (notification !== undefined) {
      const parsed = actionNotificationSchema.safeParse(notification);
      if (!parsed.success) throw new Error(`${where} returned an invalid notification`);
      out.notification = parsed.data;
    }
    if (redirect !== undefined) {
      const parsed = actionRedirectSchema.safeParse(redirect);
      if (!parsed.success) throw new Error(`${where} returned an invalid redirect`);
      const target = this.registry.runtimes.get(parsed.data.resource);
      if (!target?.controller) {
        throw new Error(`${where} redirects to "${parsed.data.resource}", not a panel resource`);
      }
      if (
        parsed.data.id !== undefined &&
        !target.whitelist.id.codec.parse(String(parsed.data.id)).ok
      ) {
        throw new Error(`${where} returned a redirect id that is not a ${target.name} id`);
      }
      out.redirect = parsed.data;
    }
    return out as ActionHandlerResult;
  }

  /** `can` of a record: built-in record abilities first, then the resource ones (§13.3). */
  private async recordChecker(
    runtime: ResourceRuntime,
    subject: PolicySubject,
    record: JsonRecord,
    abilities: ResourceAbilities,
  ) {
    const recordAbilities = await evaluateRecordAbilities(
      runtime.server.policy as ResourcePolicy | undefined,
      subject.user,
      record as never,
      { strict: subject.strict, softDeletes: runtime.resource.softDeletes !== undefined },
    );
    return abilityChecker(abilities, recordAbilities);
  }

  // ── helpers (as `FilaResourceService`'s) ──

  private runtime(name: string): ResourceRuntime {
    const runtime = this.registry.runtimes.get(name);
    if (!runtime) throw new Error(`Unknown fila resource "${name}"`);
    return runtime;
  }

  private hookContext(
    runtime: ResourceRuntime,
    call: FilaCall,
    operation: ResourceOperation,
    tx: unknown,
  ): ResourceHookContext<unknown> {
    return {
      user: requestUser(call.request),
      resource: runtime.name,
      operation,
      execution: call.execution,
      tx: tx as FilaTransaction,
    };
  }

  private async runHook(
    runtime: ResourceRuntime,
    name: 'beforeRestore' | 'afterRestore' | 'beforeDelete' | 'afterDelete',
    record: JsonRecord,
    context: ResourceHookContext<unknown>,
  ): Promise<void> {
    const hook = runtime.server.hooks?.[name] as LooseHook | undefined;
    if (hook) await hook.call(runtime.server.hooks, record, context);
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
    const where = await scope({
      user: requestUser(call.request),
      resource: runtime.name,
      operation,
      execution: call.execution,
    });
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
}

interface Execution {
  readonly runtime: ResourceRuntime;
  readonly definition: AnyActionDefinition;
  readonly actionName: string;
  readonly subject: PolicySubject;
  readonly call: FilaCall;
  readonly scope: WhereInput | undefined;
  /** Effects the handler queued with `afterCommit`, run after the commit. */
  readonly afterCommit: AfterCommit[];
}

type AfterCommit = () => unknown;

function delegateOf(client: unknown, runtime: ResourceRuntime): PrismaDelegateLike {
  const delegate =
    typeof client === 'object' && client !== null
      ? (client as Record<string, unknown>)[runtime.delegate]
      : undefined;
  if (
    typeof delegate !== 'object' ||
    delegate === null ||
    typeof (delegate as { findMany?: unknown }).findMany !== 'function'
  ) {
    throw new Error(`No Prisma delegate "${runtime.delegate}"`);
  }
  return delegate as PrismaDelegateLike;
}

/**
 * Startup checks of a resource's action handlers (collected into the module's
 * `ResourceDefinitionError`): one function per custom action, none for an action that does not
 * exist (§13.4).
 */
export function checkActionHandlers(
  runtimeResource: ResourceRuntime['resource'],
  handlers: unknown,
): string[] {
  const actions = runtimeResource.actions as Readonly<Record<string, AnyActionDefinition>>;
  const names = Object.keys(actions);
  if (handlers === undefined) {
    return names.map((name) => `actions.${name}: missing handler (defineResourceServer actions)`);
  }
  if (typeof handlers !== 'object' || handlers === null || Array.isArray(handlers)) {
    return ['actions must be an object of handlers'];
  }
  const issues: string[] = [];
  const record = handlers as Readonly<Record<string, unknown>>;
  for (const name of names) {
    if (!Object.hasOwn(record, name)) {
      issues.push(`actions.${name}: missing handler (defineResourceServer actions)`);
    } else if (typeof record[name] !== 'function') {
      issues.push(`actions.${name}: the handler must be a function`);
    }
  }
  for (const name of Object.keys(record)) {
    if (!Object.hasOwn(actions, name)) {
      issues.push(`actions.${name}: the resource has no custom action "${name}"`);
    }
  }
  return issues;
}
