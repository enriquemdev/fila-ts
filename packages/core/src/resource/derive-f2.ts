/**
 * The Fase 2 part of `deriveWhitelist` (WP2.0), kept apart so Fase 1 code stays as it was:
 * query-builder paths, infolist and global-search relation selects, soft deletes, relation
 * managers and action form fields. Called once, from `deriveWhitelist`, with its helpers.
 */
import type { z } from 'zod';
import type { FieldType } from '../protocol/operators.ts';
import type {
  WhitelistField,
  WhitelistGlobalSearch,
  WhitelistRelationManager,
  WhitelistSoftDeletes,
} from '../protocol/whitelist.ts';
import { describeZodField } from './introspect.ts';
import type { ModelMeta } from './metadata.ts';
import { resolveRelationManagerTargets } from './relation-managers.ts';
import { type FormRootNode, flattenSchema } from './schema.ts';
import type { AnyResource, Column, FormField } from './types.ts';

type MutableField = { -readonly [K in keyof WhitelistField]: WhitelistField[K] };

interface Described {
  readonly type: FieldType | undefined;
  readonly nullable: boolean;
  readonly values?: readonly string[];
}

/** What `deriveWhitelist` lends to this step. */
export interface Fase2Context {
  /** The whitelist entry of a path (created with every flag off), or `undefined` + an issue. */
  readonly entry: (path: string, where: string) => MutableField | undefined;
  /** Type and nullability of a path, or `undefined` + an issue. */
  readonly describe: (path: string, where: string) => Described | undefined;
  /** Validates a column/infolist-entry type and badge keys against the described field (N4). */
  readonly checkColumn: (column: Column, field: Described, where: string) => void;
  /** Embed `relation.attribute` in every record (like a column showing it). */
  readonly addRelationSelect: (relation: string, attribute: string) => void;
  readonly model: ModelMeta | undefined;
  /** Form field type → input types it accepts (the table of `checkInput`). */
  readonly formFieldTypes: Partial<Record<string, readonly FieldType[]>>;
  readonly issues: string[];
}

export interface Fase2Whitelist {
  readonly softDeletes?: WhitelistSoftDeletes;
  readonly globalSearch?: WhitelistGlobalSearch;
  readonly relationManagers?: ReadonlyMap<string, WhitelistRelationManager>;
}

function embed(context: Fase2Context, path: string): void {
  const dot = path.indexOf('.');
  if (dot > 0) context.addRelationSelect(path.slice(0, dot), path.slice(dot + 1));
}

export function deriveFase2(resource: AnyResource, context: Fase2Context): Fase2Whitelist {
  const { issues } = context;

  // Query builder: every listed path is filterable with all operators of its type (§3).
  for (const [index, path] of resource.table.queryBuilder.entries()) {
    const field = context.entry(path, `table.queryBuilder[${index}]`);
    if (field) field.filterable = true;
  }

  // Infolist: entries share the table column renderers, so validate types/badge values and embed
  // relation paths in the record (the view page reads `GET /:id`).
  for (const [index, entry] of resource.infolist.entries.entries()) {
    const where = `infolist entry ${index}`;
    const described = context.describe(entry.field, where);
    if (!described) continue;
    context.checkColumn(entry as Column, described, where);
    embed(context, entry.field);
  }

  // Global search: fields are matched in the database (entries with every flag off, so the list
  // query cannot use them); details are embedded.
  let globalSearch: WhitelistGlobalSearch | undefined;
  if (resource.globalSearch) {
    const { fields, details, limit } = resource.globalSearch;
    if (fields.length === 0) {
      issues.push('globalSearch: no fields to search (set fields, table.search or recordTitle)');
    }
    for (const [index, path] of fields.entries()) {
      const where = `globalSearch.fields[${index}]`;
      const field = context.entry(path, where);
      if (field && field.type !== 'string') {
        issues.push(`${where}: "${path}" is ${field.type}; only string fields are searchable`);
      }
    }
    for (const [index, path] of details.entries()) {
      if (context.describe(path, `globalSearch.details[${index}]`)) embed(context, path);
    }
    if (resource.recordTitle !== undefined) {
      globalSearch = Object.freeze({
        fields: Object.freeze([...fields]),
        details: Object.freeze([...details]),
        limit,
        titleAttribute: resource.recordTitle,
      });
    }
  }

  // Soft deletes: a nullable date-time column (the database decides, with metadata).
  let softDeletes: WhitelistSoftDeletes | undefined;
  if (resource.softDeletes) {
    const { field } = resource.softDeletes;
    const where = 'softDeletes';
    const described = context.describe(field, where);
    if (described && (described.type !== 'datetime' || !described.nullable)) {
      issues.push(`${where}: "${field}" must be a nullable DateTime column`);
    }
    softDeletes = Object.freeze({ field });
  }

  // Relation managers: `inverse` is a belongsTo of the target pointing here; with metadata, this
  // model has the list side of that relation.
  const relationManagers = new Map<string, WhitelistRelationManager>();
  const resolved = resolveRelationManagerTargets(resource);
  issues.push(...resolved.issues);
  for (const [name, { target, foreignKey, inverse }] of resolved.targets) {
    if (context.model) {
      const listSide = Object.values(context.model.fields).some(
        (field) => field.kind === 'object' && field.isList && field.type === target.model,
      );
      if (!listSide) {
        issues.push(
          `relationManagers.${name}: model ${resource.model} has no list relation to ${target.model}`,
        );
      }
    }
    relationManagers.set(name, Object.freeze({ name, resource: target.name, inverse, foreignKey }));
  }

  // Action forms: each field fits the type of its key in the action's form schema.
  for (const [name, action] of Object.entries(resource.actions)) {
    const form = action.form;
    if (!form || !action.fields) continue;
    const fields = flattenSchema(action.fields as readonly FormRootNode<FormField, unknown>[]);
    for (const [index, field] of fields.entries()) {
      if (!Object.hasOwn(form.shape, field.name)) continue;
      const where = `actions.${name}.fields[${index}]`;
      const zod = describeZodField(form.shape[field.name] as z.core.$ZodType);
      const allowed = context.formFieldTypes[field.type];
      if (allowed && zod.type && !allowed.includes(zod.type)) {
        issues.push(
          `${where}: a ${field.type} field needs a ${allowed.join(' or ')} value; "${field.name}" is ${zod.type}`,
        );
      }
      if (field.type === 'select' && field.options === undefined && zod.type !== 'enum') {
        issues.push(`${where}: a select field needs options unless its value is an enum`);
      }
    }
  }

  return {
    ...(softDeletes ? { softDeletes } : {}),
    ...(globalSearch ? { globalSearch } : {}),
    ...(relationManagers.size > 0 ? { relationManagers } : {}),
  };
}
