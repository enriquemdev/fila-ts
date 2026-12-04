/**
 * Test-only stand-in for the fila-ts Prisma generator (WP1.1): reads `schema.prisma` and returns the
 * `ModelMetadata` the generator would emit, for the subset of the language the example schema uses
 * (models, enums, `?`/`[]`, `@id`, `@unique`, `@default`, `@updatedAt`, `@db.*`, `@relation(fields,
 * references)`, `@@id`, `@@unique`, `@@map`). It throws on anything it does not understand, so a
 * schema change cannot silently produce wrong metadata. Replace it with the generator's output when
 * WP1.1 lands.
 */
import type {
  ConstraintMeta,
  FieldDefaultMeta,
  FieldMeta,
  ModelMeta,
  ModelMetadata,
} from '@fila-ts/core';

const SCALARS = new Set([
  'String',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'Boolean',
  'DateTime',
  'Json',
  'Bytes',
]);
const BLOCK = /^(model|enum|generator|datasource)\s+(\w+)\s*\{([^}]*)\}/gm;
const FIELD = /^(\w+)\s+(\w+)(\[\]|\?)?((?:\s+@.*)?)$/;
const KNOWN_ATTRIBUTES = /^@(id|unique|updatedAt|default|relation|map|db\.\w+)\b/;

interface ParsedField {
  meta: Omit<FieldMeta, 'kind' | 'isReadOnly'>;
  typeName: string;
}

export function parsePrismaSchema(source: string): ModelMetadata {
  const text = source.replace(/\/\/.*$/gm, '');
  const enums: Record<string, readonly string[]> = {};
  const modelBlocks: [string, string][] = [];
  for (const [, kind, name, body] of text.matchAll(BLOCK)) {
    if (!name || body === undefined) continue;
    if (kind === 'enum') enums[name] = lines(body);
    if (kind === 'model') modelBlocks.push([name, body]);
  }

  const models: Record<string, ModelMeta> = {};
  const constraints: Record<string, ConstraintMeta> = {};
  for (const [model, body] of modelBlocks) {
    const parsed: ParsedField[] = [];
    let primaryKey: string[] | null = null;
    const uniqueFields: string[][] = [];
    let dbName: string | null = null;
    for (const line of lines(body)) {
      if (line.startsWith('@@')) {
        const list = /^@@(id|unique|index)\(\[([^\]]*)\]/.exec(line);
        const map = /^@@map\("([^"]+)"\)$/.exec(line);
        if (list?.[1] === 'id') primaryKey = names(list[2]);
        else if (list?.[1] === 'unique') uniqueFields.push(names(list[2]));
        else if (map?.[1]) dbName = map[1];
        else if (list?.[1] !== 'index') throw new Error(`Unsupported block attribute: ${line}`);
        continue;
      }
      parsed.push(parseField(model, line, enums));
    }
    const foreignKeys = new Set(parsed.flatMap((f) => f.meta.relationFromFields ?? []));
    const fields: Record<string, FieldMeta> = {};
    for (const { meta, typeName } of parsed) {
      const kind = SCALARS.has(typeName) ? 'scalar' : typeName in enums ? 'enum' : 'object';
      fields[meta.name] = { ...meta, kind, isReadOnly: foreignKeys.has(meta.name) };
      if (meta.isId) constraint(constraints, `${model}_pkey`, model, 'primaryKey', [meta.name]);
      if (meta.isUnique) {
        constraint(constraints, `${model}_${meta.name}_key`, model, 'unique', [meta.name]);
      }
      if (meta.relationFromFields?.length) {
        const from = meta.relationFromFields;
        constraint(constraints, `${model}_${from.join('_')}_fkey`, model, 'foreignKey', from);
      }
    }
    if (primaryKey) constraint(constraints, `${model}_pkey`, model, 'primaryKey', primaryKey);
    for (const unique of uniqueFields) {
      constraint(constraints, `${model}_${unique.join('_')}_key`, model, 'unique', unique);
    }
    models[model] = { name: model, dbName, fields, primaryKey, uniqueFields };
  }
  for (const model of Object.values(models)) {
    for (const field of Object.values(model.fields)) {
      if (field.kind === 'object' && !(field.type in models)) {
        throw new Error(`${model.name}.${field.name}: unknown type ${field.type}`);
      }
    }
  }
  return { models, enums, constraints };
}

function parseField(
  model: string,
  line: string,
  enums: Record<string, readonly string[]>,
): ParsedField {
  const match = FIELD.exec(line);
  if (!match?.[1] || !match[2]) throw new Error(`${model}: cannot parse field "${line}"`);
  const [, name, typeName, modifier, rest = ''] = match;
  const attributes = splitAttributes(rest.trim());
  for (const attribute of attributes) {
    if (!KNOWN_ATTRIBUTES.test(attribute)) {
      throw new Error(`${model}.${name}: unsupported attribute ${attribute}`);
    }
  }
  const find = (prefix: string) => attributes.find((a) => a.startsWith(prefix));
  const defaultAttribute = find('@default(');
  const nativeType = find('@db.');
  const relation = find('@relation(');
  const meta: Omit<FieldMeta, 'kind' | 'isReadOnly'> = {
    name,
    type: typeName,
    isList: modifier === '[]',
    isRequired: modifier !== '?',
    isId: attributes.includes('@id'),
    isUnique: attributes.includes('@unique'),
    isUpdatedAt: attributes.includes('@updatedAt'),
    hasDefaultValue: defaultAttribute !== undefined,
    ...(defaultAttribute
      ? { default: parseDefault(inner(defaultAttribute), enums[typeName] !== undefined) }
      : {}),
    ...(nativeType ? { nativeType: parseNativeType(nativeType) } : {}),
    ...(relation ? parseRelation(model, typeName, inner(relation)) : {}),
  };
  if (!SCALARS.has(typeName) && !(typeName in enums) && !relation && !meta.isList) {
    // A to-one back-relation (no `fields:`) is legal Prisma; flag it so the parser stays honest.
    throw new Error(
      `${model}.${name}: to-one relation without @relation(fields: …) is unsupported`,
    );
  }
  if (!SCALARS.has(typeName) && !(typeName in enums)) {
    return {
      meta: { ...meta, relationName: relationName(model, typeName) },
      typeName,
    };
  }
  return { meta, typeName };
}

function parseDefault(value: string, isEnum: boolean): FieldDefaultMeta {
  const call = /^(\w+)\((.*)\)$/.exec(value);
  if (call?.[1]) return { name: call[1], args: [] };
  if (value === 'true' || value === 'false') return value === 'true';
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^"(.*)"$/.test(value)) return value.slice(1, -1);
  if (isEnum && /^\w+$/.test(value)) return value;
  throw new Error(`Unsupported default: ${value}`);
}

function parseNativeType(attribute: string): readonly [string, readonly string[]] {
  const match = /^@db\.(\w+)(?:\(([^)]*)\))?$/.exec(attribute);
  if (!match?.[1]) throw new Error(`Unsupported native type: ${attribute}`);
  return [match[1], match[2] ? names(match[2]) : []];
}

function parseRelation(
  model: string,
  target: string,
  args: string,
): Pick<FieldMeta, 'relationFromFields' | 'relationToFields' | 'relationOnDelete'> {
  const list = (key: string) => {
    const match = new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`).exec(args);
    return match ? names(match[1]) : [];
  };
  const onDelete = /onDelete:\s*(\w+)/.exec(args)?.[1];
  const from = list('fields');
  if (!from.length) throw new Error(`${model} → ${target}: @relation without fields`);
  return {
    relationFromFields: from,
    relationToFields: list('references'),
    ...(onDelete ? { relationOnDelete: onDelete } : {}),
  };
}

/** Prisma's implicit relation name: both model names, sorted, joined with "To". */
function relationName(a: string, b: string): string {
  return [a, b].sort().join('To');
}

function constraint(
  into: Record<string, ConstraintMeta>,
  name: string,
  model: string,
  kind: ConstraintMeta['kind'],
  fields: readonly string[],
): void {
  into[name] = { model, kind, fields };
}

function lines(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function names(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** `@default(now()) @db.Decimal(10, 2)` → ['@default(now())', '@db.Decimal(10, 2)']. */
function splitAttributes(rest: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of rest) {
    if (char === '@' && depth === 0 && current.trim()) {
      result.push(current.trim());
      current = '';
    }
    if (char === '(') depth++;
    if (char === ')') depth--;
    current += char;
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

/** Text between the first `(` and the matching last `)`. */
function inner(attribute: string): string {
  return attribute.slice(attribute.indexOf('(') + 1, attribute.lastIndexOf(')')).trim();
}
