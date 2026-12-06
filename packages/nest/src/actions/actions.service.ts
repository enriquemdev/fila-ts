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
 *    - the handler, with the records that passed (bulk: not called when none did);
 *    - row: the record read again through the scope, with `$abilities` (or `undefined` when it left
 *      the scope).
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
import { Inject, Injectable } from '@nestjs/common';
import type {
  FilaModuleOptions,
  FilaTransaction,
  PrismaDelegateLike,
  ResourceContext,
  ResourceHookContext,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_REGISTRY } from '../module/constants.ts';
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import { filaHttpError, requestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { NUL_MESSAGE } from '../module/validation.pipe.ts';
import {
  can,
  forbidden,
  type PolicySubject,
  recordAbilities,
  resourceAbilities,
  withAbilities,
} from '../policy/policy.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import { andWhere, assertWhere } from '../query/compile.ts';

type Row = Record<string, unknown>;
type LooseHandler = (context: unknown) => unknown;

const BUILTINS: ReadonlySet<string> = new Set(BUILTIN_ACTIONS);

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
    // `restore`/`forceDelete` come with soft deletes (WP2.6); `create`, `view`, `edit` and `delete`
    // never run here (§13.2): every built-in is 404 for now.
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
    const scope = envelope.kind === 'header' ? undefined : await this.scope(runtime, call);
    const execution: Execution = { runtime, definition, actionName, subject, call, scope };
    return this.transaction(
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
    const row = await delegate.findFirst({
      where: andWhere(scope, { id }),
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
    // Always read again through the scope (§13.4): the handler may have changed, deleted or moved
    // the record out of the scope (then `record: undefined`).
    const after = await delegate.findFirst({
      where: andWhere(scope, { id }),
      select: runtime.compiler.select,
    });
    let response: Row | undefined;
    if (after) {
      const serialized = runtime.serialize(after);
      response = withAbilities(
        serialized,
        await recordAbilities(runtime, subject, serialized, {
          resourceAbilities: abilities,
          fields: true,
        }),
      );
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
    const rows = (await delegateOf(tx, runtime).findMany({
      where: andWhere(scope, { id: { in: [...ids] } }),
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
    const { runtime, actionName, call } = execution;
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

  private async scope(runtime: ResourceRuntime, call: FilaCall): Promise<WhereInput | undefined> {
    const scope = runtime.server.scope as
      | ((context: ResourceContext<unknown>) => unknown)
      | undefined;
    if (!scope) return undefined;
    const where = await scope({
      user: requestUser(call.request),
      resource: runtime.name,
      operation: 'action',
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
}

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
