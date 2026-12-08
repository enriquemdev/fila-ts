/**
 * Actions (WP2.0, docs/protocol.md §13), after Filament's actions: a button that may open a modal
 * (confirmation and/or a form), runs a handler **on the server** and shows a notification.
 *
 * - The shared resource declares *what* an action is (`kind`, label, modal, form schema, fields,
 *   `visible`), through `actions: ({ action }) => ({ … })` so closures see the record type.
 * - The server declares *who* may run it (`policy.actions`) and *what it does* (the handler in
 *   `defineResourceServer`); both are server-only.
 * - Built-in operations (create, view, edit, delete, restore, force delete) are described with the
 *   same `ActionDescriptor` (`resolveActions`), so the UI renders one kind of button; their
 *   transport stays the CRUD endpoints (`DELETE /:id`, `POST /bulk/delete`) or the action endpoint
 *   (`restore`, `forceDelete`).
 */

import type { z } from 'zod';
import type { Ability, PolicyCheck } from '../policy/abilities.ts';
import type { RecordId } from '../protocol/ids.ts';
import { fieldLabel } from '../strings.ts';
import {
  type Bivariant,
  checkSchemaLayout,
  type Dynamic,
  type FormContext,
  type FormRootNode,
  flattenSchema,
} from './schema.ts';
import type {
  AnyResource,
  AnyValues,
  BadgeColor,
  BelongsToField,
  FileField,
  FormField,
  KeysOf,
  ObjectSchema,
} from './types.ts';
import { checkPasswordFields } from './virtual.ts';

export const ACTION_KINDS = ['header', 'row', 'bulk'] as const;
/**
 * Where an action applies: `header` to the resource (no record, list page header), `row` to one
 * record (table row and view/edit page header), `bulk` to the selected records.
 */
export type ActionKind = (typeof ACTION_KINDS)[number];

/** Built-in action names; a custom action may not use them. */
export const BUILTIN_ACTIONS = [
  'create',
  'view',
  'edit',
  'delete',
  'restore',
  'forceDelete',
] as const;
export type BuiltinActionName = (typeof BUILTIN_ACTIONS)[number];
export type BuiltinHeaderAction = 'create';
export type BuiltinRowAction = 'view' | 'edit' | 'delete' | 'restore' | 'forceDelete';
export type BuiltinBulkAction = 'delete' | 'restore' | 'forceDelete';

export const BUILTIN_HEADER_ACTIONS: readonly BuiltinHeaderAction[] = ['create'];
export const BUILTIN_ROW_ACTIONS: readonly BuiltinRowAction[] = [
  'view',
  'edit',
  'delete',
  'restore',
  'forceDelete',
];
export const BUILTIN_BULK_ACTIONS: readonly BuiltinBulkAction[] = [
  'delete',
  'restore',
  'forceDelete',
];

/** Semantic color of an action button (same tokens as badges). */
export type ActionColor = BadgeColor;

/** Text of a confirmation dialog. `true` uses the defaults ("Are you sure?"). */
export interface ActionConfirmation {
  readonly title?: string;
  readonly description?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
}

/** Modal around an action form. */
export interface ActionModal {
  readonly heading?: string;
  readonly description?: string;
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  readonly width?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
}

/** A notification the client shows when the server returns none (plain text, never HTML). */
export interface ActionNotificationTemplate {
  readonly title: string;
  readonly body?: string;
}

/**
 * Context of an action's `visible` and `fillForm`: the record (row actions; for bulk actions, each
 * selected record on the server) and the user's abilities on it.
 */
export interface ActionContext<Rec> {
  readonly record: Rec | undefined;
  can(ability: Ability): boolean;
}

/** Values of an action form (`z.input` of its schema); no form → no values. */
export type ActionFormValues<F> = F extends ObjectSchema ? z.input<F> : Record<never, never>;
/** Validated data of an action (`z.output` of its form schema), as the handler receives it. */
export type ActionFormData<F> = [F] extends [never]
  ? undefined
  : F extends ObjectSchema
    ? z.output<F>
    : undefined;

/** What the handler of an action definition receives as `data` (`undefined` without a form). */
export type ActionData<D> = D extends { readonly form?: infer F }
  ? ActionFormData<Exclude<F, undefined>>
  : undefined;

/**
 * A field of an action form: any form field except `belongsTo` and `file` (actions have no
 * relation options or upload endpoints in Fase 2).
 */
export type ActionField<N extends string, V, Rec> = Exclude<
  FormField<N, string, V, Rec>,
  BelongsToField<string, string, V, Rec> | FileField<string, V, Rec>
>;

export interface ActionDefinition<
  K extends ActionKind = ActionKind,
  F extends ObjectSchema | undefined = ObjectSchema | undefined,
  Rec = AnyValues,
> {
  readonly kind: K;
  /** Default: the name as words (`markPaid` → "Mark paid"). */
  readonly label?: string;
  readonly icon?: string;
  readonly color?: ActionColor;
  readonly tooltip?: string;
  /**
   * Row actions only: show it in the table row (`table`) and/or the view/edit page header
   * (`page`). Default both.
   */
  readonly placement?: { readonly table?: boolean; readonly page?: boolean };
  /** Ask before running. With a `form`, the confirmation texts head the form modal. */
  readonly confirmation?: boolean | ActionConfirmation;
  readonly modal?: ActionModal;
  /**
   * Data the action needs from the user, validated on both sides (422 under `data.<field>`). The
   * handler receives `z.output` of it. Requires `fields`.
   */
  readonly form?: F;
  /** Layout of the form in the modal (same nodes and reactive rules as a resource form). */
  readonly fields?: readonly FormRootNode<
    ActionField<NoInfer<KeysOf<ActionFormValues<F>>>, NoInfer<ActionFormValues<F>>, Rec>,
    FormContext<NoInfer<ActionFormValues<F>>, Rec>
  >[];
  /** Initial form values from the record (UI only; the server validates whatever is sent). */
  readonly fillForm?: Bivariant<ActionContext<Rec>, Partial<NoInfer<ActionFormValues<F>>>>;
  /**
   * Whether the action applies (e.g. only to pending orders). **Enforced** (WP2.2): the server evaluates it
   * with the record before the handler; `false` → 403 for a row or header action, and the record is
   * skipped in a bulk action (docs/protocol.md §13.3). Default `true`.
   */
  readonly visible?: Dynamic<boolean, ActionContext<Rec>>;
  /** Client notification when the server returns none; `false` shows nothing. */
  readonly successNotification?: ActionNotificationTemplate | false;
}

/** Input shape of `action()` when declaring an action **with** a form (`fields` required, non-empty). */
export interface ActionWithFormDefinition<
  K extends ActionKind,
  F extends ObjectSchema,
  Rec = AnyValues,
> extends Omit<ActionDefinition<K, F, Rec>, 'form' | 'fields' | 'fillForm'> {
  readonly form: F;
  readonly fields: readonly [
    FormRootNode<
      ActionField<NoInfer<KeysOf<z.input<F>>>, NoInfer<z.input<F>>, Rec>,
      FormContext<NoInfer<z.input<F>>, Rec>
    >,
    ...FormRootNode<
      ActionField<NoInfer<KeysOf<z.input<F>>>, NoInfer<z.input<F>>, Rec>,
      FormContext<NoInfer<z.input<F>>, Rec>
    >[],
  ];
  readonly fillForm?: Bivariant<ActionContext<Rec>, Partial<NoInfer<z.input<F>>>>;
}

/** Input shape of `action()` when declaring an action **without** a form (`fields`/`fillForm` forbidden). */
export interface ActionWithoutFormDefinition<K extends ActionKind, Rec = AnyValues>
  extends Omit<ActionDefinition<K, undefined, Rec>, 'form' | 'fields' | 'fillForm'> {
  readonly form?: undefined;
  readonly fields?: never;
  readonly fillForm?: never;
}

/** Any action definition (the element type of `ActionMap`). */
export type AnyActionDefinition = ActionDefinition<ActionKind, ObjectSchema | undefined, AnyValues>;
/** Custom actions of a resource, by name. */
export type ActionMap = Readonly<Record<string, AnyActionDefinition>>;
export type EmptyActions = Readonly<Record<never, never>>;

/** What `actions: (helpers) => …` receives: `action` types each definition with the record. */
export interface ActionHelpers<Rec> {
  // Single signature (no overloads) so TypeScript's multi-pass intra-expression inference gives
  // `fillForm` and `fields` the contextual type from `form` (WP2.0 review I4, N8).
  action<const K extends ActionKind, F extends ObjectSchema | undefined = undefined>(
    definition: [F] extends [ObjectSchema]
      ? ActionWithFormDefinition<K, F, Rec>
      : ActionWithoutFormDefinition<K, Rec>,
  ): ActionDefinition<NoInfer<K>, NoInfer<F>, Rec>;
}

/** The helpers `defineResource` passes to `actions`. */
export const actionHelpers: ActionHelpers<never> = Object.freeze({
  action: <D>(definition: D): D => definition,
}) as ActionHelpers<never>;

/** Custom action names of a resource with the given kind. */
export type ActionNamesOfKind<R extends AnyResource, K extends ActionKind> = {
  [N in KeysOf<R['actions']>]: R['actions'][N]['kind'] extends K ? N : never;
}[KeysOf<R['actions']>];

// ── descriptors ─────────────────────────────────────────────────────────────────────────────────

/** How the client runs an action. */
export type ActionTransport =
  /** Navigate to a panel page (create, view, edit): nothing runs until that page submits. */
  | { readonly type: 'navigate'; readonly view: 'create' | 'view' | 'edit' }
  /** `DELETE /:resource/:id` (row delete). */
  | { readonly type: 'delete' }
  /** `POST /:resource/bulk/delete` (bulk delete). */
  | { readonly type: 'bulkDelete' }
  /** `POST /:resource/actions/:action` (custom actions, `restore`, `forceDelete`). */
  | { readonly type: 'action' };

/** Which records a row/bulk action is offered for, on a resource with soft deletes. */
export type ActionAppliesTo = 'active' | 'trashed' | 'any';

/**
 * One button, built-in or custom, with every default applied: what the UI renders and the ability
 * that gates it (`_me` / `$abilities`; the server re-checks it).
 */
export interface ActionDescriptor {
  readonly name: string;
  readonly kind: ActionKind;
  readonly builtin: BuiltinActionName | undefined;
  readonly label: string;
  readonly icon: string | undefined;
  readonly color: ActionColor;
  readonly confirmation: ActionConfirmation | undefined;
  /** The action has a form (a modal with fields). */
  readonly hasForm: boolean;
  /** Ability to check: a built-in (`update`, `deleteAny`) or `action.<name>`. */
  readonly ability: PolicyCheck;
  readonly transport: ActionTransport;
  readonly appliesTo: ActionAppliesTo;
  /** The custom definition (`undefined` for built-ins). */
  readonly definition: AnyActionDefinition | undefined;
}

const DELETE_CONFIRMATION: ActionConfirmation = Object.freeze({
  title: 'Delete record?',
  description: 'This cannot be undone.',
  confirmLabel: 'Delete',
});
const FORCE_DELETE_CONFIRMATION: ActionConfirmation = Object.freeze({
  title: 'Delete permanently?',
  description: 'The record will be removed for good. This cannot be undone.',
  confirmLabel: 'Delete permanently',
});
const RESTORE_CONFIRMATION: ActionConfirmation = Object.freeze({
  title: 'Restore record?',
  confirmLabel: 'Restore',
});

function builtin(
  name: BuiltinActionName,
  kind: ActionKind,
  softDeletes: boolean,
): ActionDescriptor {
  const base = {
    name,
    kind,
    builtin: name,
    icon: undefined,
    hasForm: false,
    definition: undefined,
  };
  const active: ActionAppliesTo = softDeletes ? 'active' : 'any';
  switch (name) {
    case 'create':
      return {
        ...base,
        label: 'New',
        color: 'primary',
        confirmation: undefined,
        ability: 'create',
        transport: { type: 'navigate', view: 'create' },
        appliesTo: 'any',
      };
    case 'view':
      return {
        ...base,
        label: 'View',
        color: 'gray',
        confirmation: undefined,
        ability: 'view',
        transport: { type: 'navigate', view: 'view' },
        appliesTo: 'any',
      };
    case 'edit':
      return {
        ...base,
        label: 'Edit',
        color: 'gray',
        confirmation: undefined,
        ability: 'update',
        transport: { type: 'navigate', view: 'edit' },
        appliesTo: active,
      };
    case 'delete':
      return {
        ...base,
        label: 'Delete',
        color: 'danger',
        confirmation: DELETE_CONFIRMATION,
        ability: kind === 'bulk' ? 'deleteAny' : 'delete',
        transport: kind === 'bulk' ? { type: 'bulkDelete' } : { type: 'delete' },
        appliesTo: active,
      };
    case 'restore':
      return {
        ...base,
        label: 'Restore',
        color: 'gray',
        confirmation: RESTORE_CONFIRMATION,
        ability: kind === 'bulk' ? 'restoreAny' : 'restore',
        transport: { type: 'action' },
        appliesTo: 'trashed',
      };
    case 'forceDelete':
      return {
        ...base,
        label: 'Force delete',
        color: 'danger',
        confirmation: FORCE_DELETE_CONFIRMATION,
        ability: kind === 'bulk' ? 'forceDeleteAny' : 'forceDelete',
        transport: { type: 'action' },
        appliesTo: 'trashed',
      };
  }
}

function custom(
  name: string,
  definition: AnyActionDefinition,
  softDeletes: boolean,
): ActionDescriptor {
  const confirmation =
    definition.confirmation === true
      ? {}
      : definition.confirmation === false || definition.confirmation === undefined
        ? undefined
        : definition.confirmation;
  return {
    name,
    kind: definition.kind,
    builtin: undefined,
    label: definition.label ?? fieldLabel(name),
    icon: definition.icon,
    color: definition.color ?? 'gray',
    confirmation,
    hasForm: definition.form !== undefined,
    ability: `action.${name}`,
    transport: { type: 'action' },
    // Mutations of trashed records are 404 (docs/protocol.md §18): custom actions skip them.
    appliesTo: definition.kind === 'header' ? 'any' : softDeletes ? 'active' : 'any',
    definition,
  };
}

/** Where the buttons are rendered. */
export type ActionPlace = 'list' | 'table' | 'bulk' | 'view' | 'edit';

/**
 * The buttons of one place, in order: built-ins first (from the table lists, or the fixed page
 * sets), then custom actions in declaration order.
 * - `list`: list page header (`table.headerActions` + custom `header`);
 * - `table`: row actions (`table.actions` + custom `row` with `placement.table !== false`);
 * - `bulk`: bulk bar (`table.bulkActions` + custom `bulk`);
 * - `view` / `edit`: record page header (`edit`/`view`, `delete`, and `restore`/`forceDelete` with
 *   soft deletes, + custom `row` with `placement.page !== false`).
 * Soft-delete built-ins are dropped when the resource has no soft deletes.
 */
export function resolveActions(resource: AnyResource, place: ActionPlace): ActionDescriptor[] {
  const softDeletes = resource.softDeletes !== undefined;
  const keep = (name: BuiltinActionName) =>
    softDeletes || (name !== 'restore' && name !== 'forceDelete');
  const customs = (kind: ActionKind, filter: (definition: AnyActionDefinition) => boolean) =>
    Object.entries(resource.actions)
      .filter(([, definition]) => definition.kind === kind && filter(definition))
      .map(([name, definition]) => custom(name, definition, softDeletes));
  switch (place) {
    case 'list':
      return [
        ...resource.table.headerActions.filter(keep).map((n) => builtin(n, 'header', softDeletes)),
        ...customs('header', () => true),
      ];
    case 'table':
      return [
        ...resource.table.actions.filter(keep).map((n) => builtin(n, 'row', softDeletes)),
        ...customs('row', (d) => d.placement?.table !== false),
      ];
    case 'bulk':
      return [
        ...resource.table.bulkActions.filter(keep).map((n) => builtin(n, 'bulk', softDeletes)),
        ...customs('bulk', () => true),
      ];
    case 'view':
    case 'edit': {
      const names: BuiltinRowAction[] = [
        place === 'view' ? 'edit' : 'view',
        'delete',
        'restore',
        'forceDelete',
      ];
      return [
        ...names.filter(keep).map((n) => builtin(n, 'row', softDeletes)),
        ...customs('row', (d) => d.placement?.page !== false),
      ];
    }
  }
}

/** The descriptor of one action by name and kind (`undefined` if the resource has none). */
export function findAction(
  resource: AnyResource,
  name: string,
  kind: ActionKind,
): ActionDescriptor | undefined {
  const softDeletes = resource.softDeletes !== undefined;
  if ((BUILTIN_ACTIONS as readonly string[]).includes(name)) {
    const builtinName = name as BuiltinActionName;
    if (!softDeletes && (builtinName === 'restore' || builtinName === 'forceDelete'))
      return undefined;
    const allowed: readonly string[] =
      kind === 'header'
        ? BUILTIN_HEADER_ACTIONS
        : kind === 'row'
          ? BUILTIN_ROW_ACTIONS
          : BUILTIN_BULK_ACTIONS;
    return allowed.includes(name) ? builtin(builtinName, kind, softDeletes) : undefined;
  }
  if (!Object.hasOwn(resource.actions, name)) return undefined;
  const definition = resource.actions[name];
  return definition && definition.kind === kind ? custom(name, definition, softDeletes) : undefined;
}

/**
 * Evaluates an action's `visible` for a record (or none), failing closed: a closure that throws
 * makes the action unavailable. Same function on both ends (docs/protocol.md §13.3).
 */
export function isActionVisible(
  definition: AnyActionDefinition | undefined,
  context: ActionContext<AnyValues>,
): boolean {
  const visible = definition?.visible;
  if (visible === undefined) return true;
  if (typeof visible !== 'function') return visible === true;
  try {
    return visible(context) === true;
  } catch {
    return false;
  }
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const RESERVED_FORM_FIELDS = new Set(['_form']);
const KINDS: ReadonlySet<string> = new Set(ACTION_KINDS);
const BUILTINS: ReadonlySet<string> = new Set(BUILTIN_ACTIONS);

function catchallType(schema: ObjectSchema): string | undefined {
  return (schema._zod.def as unknown as { readonly catchall?: z.core.$ZodType }).catchall?._zod.def
    .type;
}

/** Structural problems of the custom actions and of the built-in lists of the table. */
export function checkActions(
  actions: Readonly<Record<string, AnyActionDefinition>>,
  table: {
    readonly headerActions?: readonly string[];
    readonly actions?: readonly string[];
    readonly bulkActions?: readonly string[];
  },
  softDeletes: boolean,
): string[] {
  const issues: string[] = [];
  for (const [name, definition] of Object.entries(actions)) {
    const where = `actions.${name}`;
    if (!IDENTIFIER.test(name)) issues.push(`${where}: the name must be an identifier`);
    if (BUILTINS.has(name)) issues.push(`${where}: "${name}" is a built-in action name`);
    if (typeof definition !== 'object' || definition === null) {
      issues.push(`${where}: must be created with action()`);
      continue;
    }
    if (!KINDS.has(definition.kind)) {
      issues.push(`${where}: kind must be one of ${ACTION_KINDS.join(', ')}`);
    }
    if (definition.placement !== undefined && definition.kind !== 'row') {
      issues.push(`${where}: placement only applies to row actions`);
    }
    const form = definition.form;
    const fields = definition.fields ?? [];
    if (form === undefined) {
      if (fields.length > 0) issues.push(`${where}: fields need a form schema`);
      continue;
    }
    if (typeof form !== 'object' || form === null || !('shape' in form)) {
      issues.push(`${where}: form must be a zod object schema`);
      continue;
    }
    const catchall = catchallType(form);
    if (catchall !== undefined && catchall !== 'never') {
      issues.push(
        `${where}.form: must not pass unknown keys through (use z.object or z.strictObject)`,
      );
    }
    const keys = new Set(Object.keys(form.shape));
    for (const key of keys) {
      if (!IDENTIFIER.test(key) || RESERVED_FORM_FIELDS.has(key)) {
        issues.push(`${where}.form: key ${JSON.stringify(key)} is not a valid field name`);
      }
    }
    if (fields.length === 0) issues.push(`${where}: a form needs fields (its modal layout)`);
    issues.push(
      ...checkSchemaLayout(
        `${where}.fields`,
        fields as readonly FormRootNode<{ readonly type: string }, unknown>[],
        {
          allowWizard: true,
        },
      ),
    );
    const seen = new Set<string>();
    for (const field of flattenSchema(fields) as readonly { type: string; name: string }[]) {
      if (field.type === 'belongsTo') {
        issues.push(
          `${where}.fields: "${field.name}": belongsTo fields are not supported in actions`,
        );
      }
      if (field.type === 'file') {
        issues.push(`${where}.fields: "${field.name}": file fields are not supported in actions`);
      }
      if (!keys.has(field.name)) {
        issues.push(`${where}.fields: "${field.name}" is not a key of the action form`);
      }
      if (seen.has(field.name)) issues.push(`${where}.fields: "${field.name}" appears twice`);
      seen.add(field.name);
    }
    // Password fields (WP2.9, docs/protocol.md §19.2): `confirm` options and its key.
    const leaves = flattenSchema(fields) as readonly { type: string; name: string }[];
    issues.push(
      ...checkPasswordFields(leaves, (index) => `${where}.fields: "${leaves[index]?.name}"`),
    );
  }
  const lists: [string, readonly string[] | undefined, readonly string[]][] = [
    ['table.headerActions', table.headerActions, BUILTIN_HEADER_ACTIONS],
    ['table.actions', table.actions, BUILTIN_ROW_ACTIONS],
    ['table.bulkActions', table.bulkActions, BUILTIN_BULK_ACTIONS],
  ];
  for (const [where, list, allowed] of lists) {
    const seen = new Set<string>();
    for (const name of list ?? []) {
      if (!allowed.includes(name)) {
        issues.push(`${where}: "${name}" is not a built-in action here (${allowed.join(', ')})`);
      } else if (!softDeletes && (name === 'restore' || name === 'forceDelete')) {
        issues.push(`${where}: "${name}" needs softDeletes`);
      }
      if (seen.has(name)) issues.push(`${where}: "${name}" appears twice`);
      seen.add(name);
    }
  }
  return issues;
}

/** Default built-in lists of a table (docs/protocol.md §13.1). */
export function defaultTableActions(softDeletes: boolean): {
  readonly headerActions: readonly BuiltinHeaderAction[];
  readonly actions: readonly BuiltinRowAction[];
  readonly bulkActions: readonly BuiltinBulkAction[];
} {
  return {
    headerActions: ['create'],
    actions: softDeletes ? ['edit', 'delete', 'restore', 'forceDelete'] : ['edit', 'delete'],
    bulkActions: softDeletes ? ['delete', 'restore', 'forceDelete'] : ['delete'],
  };
}

/** A redirect a handler may ask for: a panel page, never a URL (no open redirects). */
export interface ActionRedirect {
  readonly resource: string;
  readonly view: 'list' | 'create' | 'view' | 'edit';
  /** Required for `view` and `edit`. */
  readonly id?: RecordId;
}
