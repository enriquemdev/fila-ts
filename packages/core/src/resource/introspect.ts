/**
 * Reads the protocol type of a field from its zod schema (zod 4 core definitions: `_zod.def`). Used
 * when no Prisma metadata is available (the browser) and as the starting point when it is (the
 * metadata then corrects nullability, numbers and enums).
 */
import type { z } from 'zod';
import type { FieldType, NumberKind } from '../protocol/operators.ts';
import { fieldTypeHints } from '../protocol/values.ts';

export interface ZodFieldInfo {
  /** `undefined` when the schema has no protocol type (objects, arrays, unions, …). */
  readonly type: FieldType | undefined;
  readonly numberKind?: NumberKind;
  readonly values?: readonly string[];
  /** `.nullable()`, `.nullish()` or `.optional()`: the value may be missing. */
  readonly nullable: boolean;
}

interface CoreDef {
  readonly type: string;
  readonly innerType?: z.core.$ZodType;
  readonly in?: z.core.$ZodType;
  readonly out?: z.core.$ZodType;
  readonly format?: unknown;
  readonly checks?: readonly { readonly _zod: { readonly def: { readonly format?: unknown } } }[];
}

const INTEGER_FORMATS = new Set(['safeint', 'int32', 'uint32']);

function defOf(schema: z.core.$ZodType): CoreDef {
  return schema._zod.def as unknown as CoreDef;
}

function formatOf(def: CoreDef): string | undefined {
  if (typeof def.format === 'string') return def.format;
  for (const check of def.checks ?? []) {
    const format = check._zod.def.format;
    if (typeof format === 'string') return format;
  }
  return undefined;
}

/**
 * Unwraps optional/nullable/default/readonly/catch/pipe wrappers and maps the inner schema:
 * `z.string()` → string (`z.iso.datetime()` → datetime, `z.iso.date()` → date), `z.number()` →
 * number (`int` when `.int()`, else `float`), `z.boolean()` → boolean, `z.enum([...])` / string
 * literals → enum, `z.date()` → datetime, `decimalString()` → number (decimal).
 */
export function describeZodField(schema: z.core.$ZodType): ZodFieldInfo {
  let current: z.core.$ZodType = schema;
  let nullable = false;
  for (let guard = 0; guard < 32; guard++) {
    const hint = fieldTypeHints.get(current);
    if (hint) return { type: hint.type, numberKind: hint.numberKind, nullable };
    const def = defOf(current);
    switch (def.type) {
      case 'optional':
      case 'nullable':
        nullable = true;
        if (!def.innerType) return { type: undefined, nullable };
        current = def.innerType;
        continue;
      case 'default':
      case 'prefault':
      case 'readonly':
      case 'catch':
      case 'nonoptional':
        if (!def.innerType) return { type: undefined, nullable };
        current = def.innerType;
        continue;
      case 'pipe': {
        // `z.preprocess()` is pipe(transform, out): the type is on the output side.
        const side = def.in && defOf(def.in).type !== 'transform' ? def.in : def.out;
        if (!side) return { type: undefined, nullable };
        current = side;
        continue;
      }
      case 'string': {
        const format = formatOf(def);
        if (format === 'datetime') return { type: 'datetime', nullable };
        if (format === 'date') return { type: 'date', nullable };
        return { type: 'string', nullable };
      }
      case 'number': {
        const format = formatOf(def);
        const numberKind: NumberKind = format && INTEGER_FORMATS.has(format) ? 'int' : 'float';
        return { type: 'number', numberKind, nullable };
      }
      case 'boolean':
        return { type: 'boolean', nullable };
      case 'date':
        return { type: 'datetime', nullable };
      case 'enum':
      case 'literal': {
        const values = [...(current._zod.values ?? [])];
        if (
          values.length > 0 &&
          values.every((value): value is string => typeof value === 'string')
        ) {
          return { type: 'enum', values, nullable };
        }
        return { type: undefined, nullable };
      }
      default:
        return { type: undefined, nullable };
    }
  }
  return { type: undefined, nullable };
}
