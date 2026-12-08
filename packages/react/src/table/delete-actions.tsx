'use client';

import type { AnyResource, RecordId } from '@fila-ts/core';
import { useDelete, useDeleteMany } from '@refinedev/core';
import { Trash2Icon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { FilaDeleteManyResponse } from '../data/data-provider.ts';
import { type FilaHttpError, isFilaHttpError } from '../data/errors.ts';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog.tsx';
import { Button } from '../ui/button.tsx';
import { Spinner } from '../ui/spinner.tsx';

function lower(text: string): string {
  return text.toLowerCase();
}

function plural(resource: AnyResource, count: number): string {
  return count === 1 ? lower(resource.label) : lower(resource.pluralLabel);
}

/** Message of a failed delete: a 409 means "in use" and nothing was deleted (protocol §9.1). */
function deleteErrorMessage(resource: AnyResource, error: unknown, bulk: boolean): string {
  if (isFilaHttpError(error) && error.statusCode === 409) {
    return bulk
      ? `Nothing was deleted: at least one of the selected ${lower(resource.pluralLabel)} is in use.`
      : `This ${lower(resource.label)} is in use and cannot be deleted.`;
  }
  if (isFilaHttpError(error) && error.statusCode === 404) {
    return `This ${lower(resource.label)} no longer exists.`;
  }
  return isFilaHttpError(error) ? error.message : 'Unexpected error';
}

/** The record a row's delete button asked to delete. */
export interface DeleteTarget {
  id: RecordId;
  /** Shown in the confirmation. */
  title: string;
}

export interface DeleteRowButtonProps {
  /** The record's title: part of the button's accessible name. */
  title: string;
  onRequest: () => void;
}

/** Row action. A plain button: the confirmation is the table's single `DeleteRecordDialog`. */
export function DeleteRowButton({ title, onRequest }: DeleteRowButtonProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-fila-destructive hover:bg-fila-destructive/10 hover:text-fila-destructive"
      aria-label={`Delete ${title}`}
      onClick={onRequest}
    >
      <Trash2Icon data-icon="inline-start" aria-hidden />
      <span aria-hidden>Delete</span>
    </Button>
  );
}

export interface DeleteRecordDialogProps {
  resource: AnyResource;
  /** The record to confirm; `null` closes the dialog. */
  target: DeleteTarget | null;
  onClose: () => void;
  onDeleted?: () => void;
}

/**
 * Confirms, then `DELETE /:resource/:id`. One per table, shared by every row (a dialog and a
 * mutation hook per row would mount hundreds of them at `perPage` 100, review WP1.5 I7).
 */
export function DeleteRecordDialog({
  resource,
  target,
  onClose,
  onDeleted,
}: DeleteRecordDialogProps) {
  const { mutate, mutation } = useDelete<Record<string, unknown>, FilaHttpError>();
  const pending = mutation.isPending;
  // Keeps the text while the dialog animates out (`target` is already null then).
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  const confirm = () => {
    if (!target) return;
    const { id, title } = target;
    mutate(
      {
        resource: resource.name,
        id,
        successNotification: () => ({
          type: 'success',
          message: `${resource.label} deleted`,
          description: title,
        }),
        errorNotification: (error) => ({
          type: 'error',
          message: `Could not delete ${title}`,
          description: deleteErrorMessage(resource, error, false),
        }),
      },
      {
        onSuccess: () => onDeleted?.(),
        onSettled: () => onClose(),
      },
    );
  };
  return (
    <AlertDialog open={target !== null} onOpenChange={(next) => !next && !pending && onClose()}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {shown?.title}?</AlertDialogTitle>
          <AlertDialogDescription>
            {resource.softDeletes
              ? `This ${lower(resource.label)} will be moved to the trash. You can restore it later.`
              : `This ${lower(resource.label)} will be permanently deleted.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={confirm}>
            {pending && <Spinner data-icon="inline-start" aria-hidden />}
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface BulkActionsBarProps {
  resource: AnyResource;
  ids: readonly RecordId[];
  onClear: () => void;
  onDeleted: () => void;
  /** Offer "Delete selected" (the `delete` bulk built-in, allowed by `deleteAny`). Default `true`. */
  canDelete?: boolean;
  /** Custom bulk action buttons (WP2.2), before "Delete selected". */
  children?: ReactNode;
}

/**
 * Shown while rows are selected: the count, "Clear selection", the custom bulk actions and "Delete
 * selected" (`POST /:resource/bulk/delete`). The server answers with how many it deleted, which may be fewer
 * than selected (already gone, out of scope); a 409 means one is in use and none was deleted.
 */
export function BulkActionsBar({
  resource,
  ids,
  onClear,
  onDeleted,
  canDelete = true,
  children,
}: BulkActionsBarProps) {
  const [open, setOpen] = useState(false);
  const { mutate, mutation } = useDeleteMany<Record<string, unknown>, FilaHttpError>();
  const pending = mutation.isPending;
  const count = ids.length;
  const what = `${count} ${plural(resource, count)}`;
  const confirm = () => {
    mutate(
      {
        resource: resource.name,
        ids: [...ids],
        successNotification: (data) => {
          const deleted = (data as FilaDeleteManyResponse | undefined)?.count ?? count;
          return {
            type: 'success',
            message: `Deleted ${deleted} ${plural(resource, deleted)}`,
            ...(deleted < count
              ? {
                  description: `${count - deleted} of the selected ${lower(resource.pluralLabel)} no longer existed or could not be deleted.`,
                }
              : {}),
          };
        },
        errorNotification: (error) => ({
          type: 'error',
          message: `Could not delete the selected ${lower(resource.pluralLabel)}`,
          description: deleteErrorMessage(resource, error, true),
        }),
      },
      {
        onSuccess: () => onDeleted(),
        onSettled: () => setOpen(false),
      },
    );
  };

  return (
    <section
      aria-label="Bulk actions"
      // WP2.11: stays in view under the sticky header while the list scrolls (touch: the actions
      // are always reachable), so the background is opaque.
      className="sticky top-[calc(var(--fila-header-height,calc(3.5rem+env(safe-area-inset-top)))+0.5rem)] z-[2] flex flex-wrap items-center gap-2 rounded-fila-lg border border-fila-border bg-[color-mix(in_oklab,var(--fila-muted)_50%,var(--fila-background))] px-3 py-2 text-sm shadow-xs"
    >
      <span className="font-medium" aria-live="polite">
        {count} selected
      </span>
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear selection
      </Button>
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        {children}
        {canDelete && (
          <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
            <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
              <Trash2Icon data-icon="inline-start" aria-hidden />
              Delete selected
            </Button>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {what}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {resource.softDeletes
                    ? `The selected ${plural(resource, count)} will be moved to the trash. You can restore them later.`
                    : `The selected ${plural(resource, count)} will be permanently deleted. If any of them is in use, none will be deleted.`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
                <Button variant="destructive" disabled={pending} onClick={confirm}>
                  {pending && <Spinner data-icon="inline-start" aria-hidden />}
                  Delete {what}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
    </section>
  );
}
