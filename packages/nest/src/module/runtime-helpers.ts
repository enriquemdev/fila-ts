/**
 * Helpers shared by the services that serve a resource runtime (`FilaResourceService`,
 * `FilaActionsService`, `FilaRelationsService`; WP2.2 review M6): one implementation of the
 * request context, the scope, the transaction, the Prisma delegate, ids and the 404, so the
 * services cannot drift apart.
 */
import { notFoundError, type RecordId } from '@fila-ts/core';
import type {
  FilaModuleOptions,
  FilaTransaction,
  PrismaDelegateLike,
  ResourceContext,
  ResourceHookContext,
  ResourceOperation,
  WhereInput,
} from '../contracts.ts';
import type { PolicySubject } from '../policy/policy.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import { assertWhere } from '../query/compile.ts';
import type { FilaRegistry, ResourceRuntime } from './registry.ts';
import { filaHttpError, requestUser } from './request.ts';
import type { FilaCall } from './resource.service.ts';

type LooseHook = (record: unknown, context: unknown) => unknown;

/** The runtime of a registered resource (a controller only routes registered names). */
export function runtimeOf(registry: FilaRegistry, name: string): ResourceRuntime {
  const runtime = registry.runtimes.get(name);
  if (!runtime) throw new Error(`Unknown fila resource "${name}"`);
  return runtime;
}

/** Who the policy evaluates (`strictPolicies` from the module options). */
export function policySubject(call: FilaCall, options: FilaModuleOptions): PolicySubject {
  return {
    user: requestUser(call.request),
    strict: options.strictPolicies === true,
  };
}

/** The context of a scope or a hook, without `tx`. */
export function resourceContext(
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

/** The context of a hook: the request context plus the transaction client. */
export function hookContext(
  runtime: ResourceRuntime,
  call: FilaCall,
  operation: ResourceOperation,
  tx: unknown,
): ResourceHookContext<unknown> {
  // The client Prisma passes to `$transaction`; its type is the one the host registered.
  return { ...resourceContext(runtime, call, operation), tx: tx as FilaTransaction };
}

/** The resource's scope for this request, checked to fail closed (`assertWhere`). */
export async function resolveScope(
  runtime: ResourceRuntime,
  call: FilaCall,
  operation: ResourceOperation,
): Promise<WhereInput | undefined> {
  const scope = runtime.server.scope as
    | ((context: ResourceContext<unknown>) => unknown)
    | undefined;
  if (!scope) return undefined;
  const where = await scope(resourceContext(runtime, call, operation));
  if (where === undefined) return undefined;
  assertWhere(where, `scope of "${runtime.name}"`);
  return where;
}

/** One interactive transaction with the module's options (and an isolation level, if given). */
export function runTransaction<T>(
  options: FilaModuleOptions,
  run: (tx: unknown) => Promise<T>,
  isolationLevel?: 'RepeatableRead',
): Promise<T> {
  return Promise.resolve(
    options.prisma.$transaction(run, {
      ...options.transaction,
      ...(isolationLevel ? { isolationLevel } : {}),
    }),
  );
}

/** Runs a record hook (`afterSave`, `beforeDelete`, `afterRestore`…) if the resource has it. */
export async function runRecordHook(
  runtime: ResourceRuntime,
  name: string,
  record: JsonRecord,
  context: unknown,
): Promise<void> {
  const hooks = runtime.server.hooks as Readonly<Record<string, unknown>> | undefined;
  const hook = hooks?.[name] as LooseHook | undefined;
  if (hook) await hook.call(hooks, record, context);
}

/** The Prisma delegate of the resource's model on a client (or `tx`). */
export function delegateOf(client: unknown, runtime: ResourceRuntime): PrismaDelegateLike;
export function delegateOf(
  client: unknown,
  runtime: ResourceRuntime,
  required: false,
): PrismaDelegateLike | undefined;
export function delegateOf(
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
export function parseId(runtime: ResourceRuntime, raw: string): RecordId {
  const parsed = runtime.whitelist.id.codec.parse(raw);
  if (!parsed.ok) throw notFound(runtime);
  return parsed.value;
}

/** The 404 of a record that is not there (or not in the scope). */
export function notFound(runtime: ResourceRuntime) {
  return filaHttpError(notFoundError(`${runtime.resource.label} not found`));
}
