'use client';

/**
 * Action buttons of the page headers (WP2.2, docs/protocol.md §13.1, §13.5): the list header
 * (`resolveActions(resource, 'list')`: "New …" and custom header actions) and the record header of
 * the view and edit pages (`'view'` / `'edit'`: edit or view, delete and custom row actions with
 * `placement.page`). Each one is shown only when its ability allows it (`action-access.ts`).
 */
import {
  type ActionDescriptor,
  type AnyResource,
  type RecordId,
  resolveActions,
} from '@fila-ts/core';
import { useGo } from '@refinedev/core';
import { cn } from 'cn';
import { EyeIcon, PencilIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useAbilities } from '../panel/abilities.tsx';
import { recordTitleOf } from '../panel/breadcrumbs.ts';
import { useFilaUrls } from '../panel/context.ts';
import { PanelLink } from '../panel/panel-link.tsx';
import { SchemaIcon } from '../schema/schema-icon.tsx';
import { DeleteRecordDialog, type DeleteTarget } from '../table/delete-actions.tsx';
import { Button } from '../ui/button.tsx';
import { buttonVariants } from '../ui/button-variants.ts';
import { Spinner } from '../ui/spinner.tsx';
import { isHeaderActionAllowed, isRecordActionAllowed } from './action-access.ts';
import { useActionHost } from './action-dialog.tsx';

type ButtonVariant = 'default' | 'outline' | 'ghost' | 'destructive';

export interface ActionButtonProps {
  readonly descriptor: ActionDescriptor;
  readonly onClick: () => void;
  readonly busy?: boolean;
  readonly variant?: ButtonVariant;
  readonly size?: 'sm' | 'default';
  /** Accessible name when the visible label is not enough (a row: "Mark delivered ORD-001"). */
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** One custom action (or built-in that runs) as a button, with its icon and color. */
export function ActionButton({
  descriptor,
  onClick,
  busy = false,
  variant,
  size = 'sm',
  ariaLabel,
  className,
}: ActionButtonProps) {
  const danger = descriptor.color === 'danger';
  return (
    <Button
      type="button"
      size={size}
      variant={variant ?? 'outline'}
      className={cn(
        danger &&
          variant !== 'destructive' &&
          'text-fila-destructive hover:bg-fila-destructive/10 hover:text-fila-destructive',
        className,
      )}
      aria-label={ariaLabel}
      title={descriptor.definition?.tooltip}
      disabled={busy}
      onClick={onClick}
      data-action={descriptor.name}
    >
      {busy ? (
        <Spinner data-icon="inline-start" aria-hidden />
      ) : descriptor.icon ? (
        <SchemaIcon name={descriptor.icon} />
      ) : descriptor.builtin === 'restore' ? (
        <RotateCcwIcon data-icon="inline-start" aria-hidden />
      ) : descriptor.builtin === 'forceDelete' ? (
        <Trash2Icon data-icon="inline-start" aria-hidden />
      ) : null}
      <span aria-hidden={ariaLabel !== undefined || undefined}>{descriptor.label}</span>
    </Button>
  );
}

/** The list page header: "New …" (with `create`) and the custom header actions. */
export function ResourceListActions({
  resource,
  createHref,
}: {
  readonly resource: AnyResource;
  /** Optional override for the "New …" link (e.g. relation manager prefill `?<fk>=<id>`). */
  readonly createHref?: string;
}) {
  const urls = useFilaUrls();
  const abilities = useAbilities().forResource(resource.name);
  const host = useActionHost(resource);
  const descriptors = useMemo(
    () =>
      resolveActions(resource, 'list').filter((descriptor) =>
        isHeaderActionAllowed(descriptor, abilities),
      ),
    [resource, abilities],
  );
  if (descriptors.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {descriptors.map((descriptor) =>
        descriptor.builtin === 'create' ? (
          <PanelLink
            key="create"
            href={createHref ?? urls.create(resource)}
            className={buttonVariants()}
          >
            <PlusIcon data-icon="inline-start" aria-hidden />
            New {resource.label.toLowerCase()}
          </PanelLink>
        ) : (
          <ActionButton
            key={descriptor.name}
            descriptor={descriptor}
            size="default"
            busy={host.isRunning(descriptor.name, { kind: 'header' })}
            onClick={() => host.request(descriptor, { kind: 'header' })}
          />
        ),
      )}
      {host.dialog}
    </div>
  );
}

/** Whether the list header offers "New …" (the empty state reuses it). */
export function useCanCreate(resource: AnyResource): boolean {
  const abilities = useAbilities().forResource(resource.name);
  return resource.table.headerActions.includes('create') && abilities?.create !== false;
}

export interface RecordPageActionsProps {
  readonly resource: AnyResource;
  readonly id: RecordId;
  /** The record the page loaded (with `$abilities`); nothing renders until it is there. */
  readonly record: Record<string, unknown> | undefined;
  readonly place: 'view' | 'edit';
  /** Size of the buttons (the edit page's top bar uses `sm`). */
  readonly size?: 'sm' | 'default';
}

/**
 * The record header of the view and edit pages: the other page (edit ↔ view), delete (then back to
 * the list) and the custom row actions with `placement.page` (WP2.2; the view page in WP2.3 showed
 * Edit only). After a row action the page's record reads again from Refine's cache invalidation;
 * when the record is gone (deleted, out of scope) the page goes back to the list.
 */
export function RecordPageActions({
  resource,
  id,
  record,
  place,
  size = 'default',
}: RecordPageActionsProps) {
  const urls = useFilaUrls();
  const go = useGo();
  const abilities = useAbilities().forResource(resource.name);
  const host = useActionHost(resource, { listOnRecordGone: true });
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const descriptors = useMemo(
    () =>
      record === undefined
        ? []
        : resolveActions(resource, place).filter((descriptor) =>
            isRecordActionAllowed(descriptor, resource, record, abilities),
          ),
    [resource, place, record, abilities],
  );
  if (descriptors.length === 0) return host.dialog;
  const title = recordTitleOf(resource, record) ?? String(id);
  const linkClass = buttonVariants({ variant: 'outline', size });
  const buttons: ReactNode[] = descriptors.map((descriptor) => {
    switch (descriptor.builtin) {
      case 'edit':
        return (
          <PanelLink key="edit" href={urls.edit(resource, id)} className={linkClass}>
            <PencilIcon aria-hidden data-icon="inline-start" />
            {descriptor.label}
          </PanelLink>
        );
      case 'view':
        return (
          <PanelLink key="view" href={urls.show(resource, id)} className={linkClass}>
            <EyeIcon aria-hidden data-icon="inline-start" />
            {descriptor.label}
          </PanelLink>
        );
      case 'delete':
        return (
          <Button
            key="delete"
            type="button"
            variant="outline"
            size={size}
            className="text-fila-destructive hover:bg-fila-destructive/10 hover:text-fila-destructive"
            onClick={() => setDeleting({ id, title })}
          >
            <Trash2Icon data-icon="inline-start" aria-hidden />
            {descriptor.label}
          </Button>
        );
      case 'restore':
      case 'forceDelete':
      case undefined:
        return (
          <ActionButton
            key={descriptor.name}
            descriptor={descriptor}
            size={size}
            busy={host.isRunning(descriptor.name, { kind: 'row', id })}
            onClick={() => host.request(descriptor, { kind: 'row', id, record })}
          />
        );
      default:
        return null;
    }
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {buttons}
      {host.dialog}
      <DeleteRecordDialog
        resource={resource}
        target={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => go({ to: urls.list(resource), type: 'push' })}
      />
    </div>
  );
}
