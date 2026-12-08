/**
 * `GET /{path}/_search?q=…` (WP2.6, docs/protocol.md §17): searches every participating resource
 * (`controller !== false` and `globalSearch` declared) that the user may list (`viewAny`), in
 * navigation order, omitting empty groups.
 *
 * Each resource applies its own `scope` (`operation: 'search'`), excludes trashed records (when
 * soft deletes are enabled), drops the records whose `view` the policy denies, splits `q` with
 * its own `table.splitSearchTerms`, orders by
 * `recordTitle` asc then `id` asc, limits to `globalSearch.limit`, and truncates `title` and every
 * `details` value to `MAX_GLOBAL_SEARCH_DETAIL_LENGTH` so responses always pass
 * `globalSearchResponseSchema`.
 */
import {
  type AnyResource,
  fieldLabel,
  type GlobalSearchGroup,
  type GlobalSearchResponse,
  type GlobalSearchResult,
  MAX_GLOBAL_SEARCH_DETAIL_LENGTH,
  parseGlobalSearchQuery,
  type RecordId,
  splitSearchTerms,
} from '@fila-ts/core';
import { Inject, Injectable } from '@nestjs/common';
import type {
  FilaModuleOptions,
  PrismaDelegateLike,
  ResourceContext,
  WhereInput,
} from '../contracts.ts';
import { FILA_MODULE_OPTIONS } from '../fila.module-definition.ts';
import { FILA_REGISTRY } from '../module/constants.ts';
import type { FilaRegistry, ResourceRuntime } from '../module/registry.ts';
import { filaHttpError, rawQuery, requestUser } from '../module/request.ts';
import type { FilaCall } from '../module/resource.service.ts';
import { can, type PolicySubject } from '../policy/policy.ts';
import type { JsonRecord } from '../prisma/serialize.ts';
import { assertWhere } from '../query/compile.ts';

@Injectable()
export class FilaSearchService {
  private readonly orderedRuntimes: readonly ResourceRuntime[];

  constructor(
    @Inject(FILA_REGISTRY) private readonly registry: FilaRegistry,
    @Inject(FILA_MODULE_OPTIONS) private readonly moduleOptions: FilaModuleOptions,
  ) {
    this.orderedRuntimes = orderForGlobalSearch(
      [...this.registry.runtimes.values()].filter(
        (runtime) => runtime.controller && runtime.whitelist.globalSearch !== undefined,
      ),
    );
  }

  async search(call: FilaCall): Promise<GlobalSearchResponse> {
    const parsed = parseGlobalSearchQuery(rawQuery(call.request));
    if (!parsed.ok) throw filaHttpError(parsed.error);
    const subject: PolicySubject = {
      user: requestUser(call.request),
      strict: this.moduleOptions.strictPolicies === true,
    };
    const groups: GlobalSearchGroup[] = [];
    for (const runtime of this.orderedRuntimes) {
      const searchSpec = runtime.whitelist.globalSearch;
      if (!searchSpec) continue;
      if (!(await can(runtime, subject, 'viewAny'))) continue;
      const terms = splitSearchTerms(parsed.value.q, runtime.whitelist.search.splitTerms);
      if (terms.length === 0) continue;
      const scope = await this.scope(runtime, call);
      const args = runtime.compiler.globalSearch(terms, { scope });
      const rows = await delegateOf(this.moduleOptions.prisma, runtime).findMany(args);
      const results: GlobalSearchResult[] = [];
      for (const row of rows) {
        const record = runtime.serialize(row);
        // A result never links to a page the user may not open (review WP2.6 M6): the rows whose
        // `view` the policy denies are left out (the group may then hold fewer than `limit`).
        if (!(await can(runtime, subject, 'view', record))) continue;
        results.push(toSearchResult(runtime, record));
      }
      if (results.length === 0) continue;
      groups.push({
        resource: runtime.name,
        label: runtime.resource.pluralLabel,
        results,
      });
    }
    return { data: groups };
  }

  private async scope(runtime: ResourceRuntime, call: FilaCall): Promise<WhereInput | undefined> {
    const scope = runtime.server.scope as
      | ((context: ResourceContext<unknown>) => unknown)
      | undefined;
    if (!scope) return undefined;
    const where = await scope({
      user: requestUser(call.request),
      resource: runtime.name,
      operation: 'search',
      execution: call.execution,
    });
    if (where === undefined) return undefined;
    assertWhere(where, `scope of "${runtime.name}"`);
    return where;
  }
}

/**
 * Truncates to at most `max` UTF-16 code units (matching `z.string().max(max)`) without splitting
 * a surrogate pair.
 */
export function truncateDetail(value: string, max = MAX_GLOBAL_SEARCH_DETAIL_LENGTH): string {
  if (value.length <= max) return value;
  let length = 0;
  for (const char of value) {
    if (length + char.length > max) break;
    length += char.length;
  }
  return value.slice(0, length);
}

function toSearchResult(runtime: ResourceRuntime, record: JsonRecord): GlobalSearchResult {
  const searchSpec = runtime.whitelist.globalSearch;
  if (!searchSpec) throw new Error(`"${runtime.name}" has no globalSearch`);
  const id = record.id as RecordId;
  const rawTitle = Object.hasOwn(record, searchSpec.titleAttribute)
    ? record[searchSpec.titleAttribute]
    : undefined;
  const titleText = rawTitle === null || rawTitle === undefined ? '' : String(rawTitle);
  const title = truncateDetail(titleText === '' ? `#${String(id)}` : titleText);
  const details: Record<string, string> = {};
  for (const path of searchSpec.details) {
    const value = readPath(record, path);
    if (value === null || value === undefined) continue;
    const label = detailLabel(runtime.resource, path);
    Object.defineProperty(details, label, {
      value: truncateDetail(String(value)),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { id, title, details };
}

function readPath(record: JsonRecord, path: string): unknown {
  const dot = path.indexOf('.');
  if (dot < 0) return Object.hasOwn(record, path) ? record[path] : undefined;
  const relation = path.slice(0, dot);
  const attribute = path.slice(dot + 1);
  const nested = Object.hasOwn(record, relation) ? record[relation] : undefined;
  if (typeof nested !== 'object' || nested === null) return undefined;
  return Object.hasOwn(nested, attribute)
    ? (nested as Record<string, unknown>)[attribute]
    : undefined;
}

function detailLabel(resource: AnyResource, path: string): string {
  const column = resource.table.columns.find((col) => col.field === path && col.label);
  if (column?.label) return column.label;
  return fieldLabel(path);
}

/**
 * Matches `navigationFromResources` ordering (packages/react/src/layout/resource-navigation.tsx):
 * ungrouped resources first, then labeled groups in order of their first sorted item; within each
 * bucket sorted by finite `navigation.sort` ascending, then deterministic `'en'` label/name.
 */
function orderForGlobalSearch(runtimes: readonly ResourceRuntime[]): ResourceRuntime[] {
  const entries = runtimes
    .map((runtime) => {
      const rawSort = runtime.resource.navigation.sort;
      const rawGroup = runtime.resource.navigation.group?.trim();
      return {
        runtime,
        label: runtime.resource.pluralLabel,
        sort: typeof rawSort === 'number' && Number.isFinite(rawSort) ? rawSort : undefined,
        group: rawGroup === '' ? undefined : rawGroup,
      };
    })
    .sort((a, b) => {
      if (a.sort !== b.sort) {
        if (a.sort === undefined) return 1;
        if (b.sort === undefined) return -1;
        return a.sort - b.sort;
      }
      const byBase = a.label.localeCompare(b.label, 'en', { sensitivity: 'base' });
      if (byBase !== 0) return byBase;
      const byExact = a.label.localeCompare(b.label, 'en');
      if (byExact !== 0) return byExact;
      if (a.runtime.name < b.runtime.name) return -1;
      if (a.runtime.name > b.runtime.name) return 1;
      return 0;
    });

  const ungrouped: ResourceRuntime[] = [];
  const grouped = new Map<string, ResourceRuntime[]>();
  for (const entry of entries) {
    if (entry.group === undefined) {
      ungrouped.push(entry.runtime);
    } else {
      const list = grouped.get(entry.group);
      if (list) list.push(entry.runtime);
      else grouped.set(entry.group, [entry.runtime]);
    }
  }
  return [...ungrouped, ...[...grouped.values()].flat()];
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
