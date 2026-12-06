/**
 * Which action buttons the UI offers (WP2.2, docs/protocol.md §13.5): every button comes from
 * `resolveActions` and shows only if its ability allows it — `GET /_me` for header and bulk
 * actions, the record's `$abilities` for row actions, with the optimistic fallback of §12.4 when a
 * list row carries no `$abilities` (`listRecordAbilities: false`) or `_me` is not known yet. The
 * server re-checks everything (403); this only hides buttons.
 */
import {
  type Ability,
  type ActionDescriptor,
  type AnyResource,
  type AnyValues,
  abilityChecker,
  getRecordAbilities,
  isActionVisible,
  isRecordAbility,
  type RecordAbilities,
  type ResourceAbilities,
} from '@fila-ts/core';

function own(map: Readonly<Record<string, boolean>> | undefined, key: string): boolean | undefined {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

/** A header (`list`) action: `_me` decides; unknown → allowed. */
export function isHeaderActionAllowed(
  descriptor: ActionDescriptor,
  abilities: ResourceAbilities | undefined,
): boolean {
  if (descriptor.builtin === 'create') return abilities?.create !== false;
  if (descriptor.builtin !== undefined) return false;
  return own(abilities?.actions, descriptor.name) !== false;
}

/** A bulk action: `_me` decides (custom bulk actions only have a policy gate there). */
export function isBulkActionAllowed(
  descriptor: ActionDescriptor,
  abilities: ResourceAbilities | undefined,
): boolean {
  switch (descriptor.builtin) {
    case 'delete':
      return abilities?.deleteAny !== false;
    case 'restore':
      return abilities?.restoreAny !== false;
    case 'forceDelete':
      return abilities?.forceDeleteAny !== false;
    case undefined:
      return own(abilities?.actions, descriptor.name) !== false;
    default:
      return false;
  }
}

/** Whether a record is in the trash (only resources with soft deletes have one). */
export function isTrashed(resource: AnyResource, record: unknown): boolean {
  const field = resource.softDeletes?.field;
  if (field === undefined || typeof record !== 'object' || record === null) return false;
  const value = (record as Record<string, unknown>)[field];
  return value !== null && value !== undefined;
}

function appliesTo(descriptor: ActionDescriptor, resource: AnyResource, record: unknown): boolean {
  if (descriptor.appliesTo === 'any') return true;
  return isTrashed(resource, record) === (descriptor.appliesTo === 'trashed');
}

const RECORD_ABILITY: Partial<Record<string, keyof RecordAbilities>> = {
  view: 'view',
  edit: 'update',
  delete: 'delete',
  restore: 'restore',
  forceDelete: 'forceDelete',
};

/**
 * `can` for an action's `visible` on the client without `$abilities` (optimistic, §12.4): record
 * abilities are allowed, resource abilities come from `_me` (allowed while unknown).
 */
export function optimisticChecker(
  abilities: ResourceAbilities | undefined,
  record?: RecordAbilities,
): (ability: Ability) => boolean {
  const checker = abilityChecker(abilities, record, {
    fallbackRecordAbilities: record === undefined,
  });
  return (ability) =>
    !isRecordAbility(ability) && abilities === undefined ? true : checker(ability);
}

/**
 * A row action (table row, view/edit header) for one record: the record's `$abilities` when it has
 * them (`actions.<name>` already folds the policy and `visible`), else optimistic: built-ins shown,
 * custom actions filtered by their `visible` with `optimisticChecker`. Soft-delete `appliesTo`
 * always applies.
 */
export function isRecordActionAllowed(
  descriptor: ActionDescriptor,
  resource: AnyResource,
  record: unknown,
  abilities: ResourceAbilities | undefined,
): boolean {
  if (!appliesTo(descriptor, resource, record)) return false;
  const recordAbilities = getRecordAbilities(record);
  if (descriptor.builtin !== undefined) {
    const key = RECORD_ABILITY[descriptor.builtin];
    if (key === undefined) return false;
    return recordAbilities === undefined ? true : recordAbilities[key] !== false;
  }
  const known = own(recordAbilities?.actions, descriptor.name);
  if (known !== undefined) return known;
  return isActionVisible(descriptor.definition, {
    record: record as AnyValues,
    can: optimisticChecker(abilities, recordAbilities),
  });
}
