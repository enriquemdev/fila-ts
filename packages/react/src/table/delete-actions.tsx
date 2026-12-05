'use client';

import type { AnyResource, RecordId } from '@fila-ts/core';
import { useDelete, useDeleteMany } from '@refinedev/core';
import { Trash2Icon } from 'lucide-react';
import { useState } from 'react';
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

export interface DeleteRecordButtonProps {
  resource: AnyResource;
  id: RecordId;
  /** Shown in the confirmation and the button's accessible name. */
  title: string;
  onDeleted?: () => void;
}

/** Row action: confirms, then `DELETE /:resource/:id`. */
export function DeleteRecordButton({ resource, id, title, onDeleted }: DeleteRecordButtonProps) {
  const [open, setOpen] = useState(false);
  const { mutate, mutation } = useDelete<Record<string, unknown>, FilaHttpError>();
  const pending = mutation.isPending;
  const confirm = () => {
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
        onSettled: () => setOpen(false),
      },
    );
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <Button
        variant="ghost"
        size="sm"
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        aria-label={`Delete ${title}`}
        onClick={() => setOpen(true)}
      >
        <Trash2Icon data-icon="inline-start" aria-hidden />
        <span aria-hidden>Delete</span>
      </Button>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {title}?</AlertDialogTitle>
          <AlertDialogDescription>
            This {lower(resource.label)} will be permanently deleted.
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
}

/**
 * Shown while rows are selected: the count, "Clear selection" and "Delete selected"
 * (`POST /:resource/bulk/delete`). The server answers with how many it deleted, which may be fewer
 * than selected (already gone, out of scope); a 409 means one is in use and none was deleted.
 */
export function BulkActionsBar({ resource, ids, onClear, onDeleted }: BulkActionsBarProps) {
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
                  description: `${count - deleted} of the selected ${plural(resource, count - deleted)} no longer existed.`,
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
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"
    >
      <span className="font-medium" aria-live="polite">
        {count} selected
      </span>
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear selection
      </Button>
      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <Button
          variant="destructive"
          size="sm"
          className="sm:ml-auto"
          onClick={() => setOpen(true)}
        >
          <Trash2Icon data-icon="inline-start" aria-hidden />
          Delete selected
        </Button>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {what}?</AlertDialogTitle>
            <AlertDialogDescription>
              The selected {plural(resource, count)} will be permanently deleted. If any of them is
              in use, none will be deleted.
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
    </section>
  );
}
