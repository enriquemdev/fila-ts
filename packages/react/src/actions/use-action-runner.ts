'use client';

/**
 * Runs a custom action (WP2.2, docs/protocol.md §13.4–§13.5): `POST {api}/:resource/actions/:action`
 * through the data provider's `custom` (same headers and credentials as every request), validates
 * the response with `actionResponseSchema` (a malformed body is an error, never rendered), and on
 * success refreshes Refine's cache of the resource (lists and the record pages read again), shows
 * the notification as plain text and follows a `redirect` to a panel page. A failure that means the
 * page is stale (403: the action no longer applies; 404: the record is gone; 409: a concurrent
 * change) refreshes the cache too, so the stale row and its buttons go away (WP2.2 review M2).
 */
import {
  type ActionDescriptor,
  type ActionNotification,
  type ActionRedirect,
  type ActionResponse,
  type AnyResource,
  actionPath,
  actionResponseSchema,
  type RecordId,
} from '@fila-ts/core';
import { useDataProvider, useGo, useInvalidate } from '@refinedev/core';
import { useCallback } from 'react';
import { toast } from 'sonner';
import { clientError, type FilaHttpError, isFilaHttpError } from '../data/errors.ts';
import { useFilaPanel } from '../panel/context.ts';

/** What an action runs on. */
export type ActionTarget =
  | { readonly kind: 'header' }
  | { readonly kind: 'row'; readonly id: RecordId; readonly record?: unknown }
  | { readonly kind: 'bulk'; readonly ids: readonly RecordId[] };

export interface RunActionOptions {
  readonly descriptor: ActionDescriptor;
  readonly target: ActionTarget;
  /** The form values (actions with a form). */
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ActionRunResult {
  readonly response: ActionResponse;
  /** Where the panel navigated to, if anywhere (`redirect`, or the list when the record left). */
  readonly navigated: boolean;
}

/** Shows a notification as plain text (sonner renders strings as text, never HTML). */
export function showActionNotification(notification: ActionNotification): void {
  const options = notification.body === undefined ? {} : { description: notification.body };
  switch (notification.status) {
    case 'success':
      toast.success(notification.title, options);
      break;
    case 'info':
      toast.info(notification.title, options);
      break;
    case 'warning':
      toast.warning(notification.title, options);
      break;
    case 'danger':
      toast.error(notification.title, options);
      break;
  }
}

function plural(resource: AnyResource, count: number): string {
  return (count === 1 ? resource.label : resource.pluralLabel).toLowerCase();
}

/**
 * The notification after a successful action (§13.4): the server's, else the definition's
 * `successNotification` (`false`: none), else a default one; with `skipped > 0` it says how many
 * records were skipped.
 */
export function actionSuccessNotification(
  resource: AnyResource,
  descriptor: ActionDescriptor,
  response: ActionResponse,
): ActionNotification | undefined {
  const skipped =
    response.skipped > 0
      ? `${response.skipped} ${plural(resource, response.skipped)} skipped: the action does not apply to ${response.skipped === 1 ? 'it' : 'them'}.`
      : undefined;
  if (descriptor.kind === 'bulk' && response.count === 0) {
    return { status: 'warning', title: `${descriptor.label}: nothing to do`, body: skipped };
  }
  const template = descriptor.definition?.successNotification;
  const base: ActionNotification | undefined =
    response.notification ??
    (template === false
      ? undefined
      : template !== undefined
        ? { status: 'success', title: template.title, body: template.body }
        : { status: 'success', title: `${descriptor.label}: done` });
  if (skipped === undefined) return base;
  if (base === undefined) return { status: 'warning', title: skipped };
  return {
    ...base,
    status: base.status === 'success' ? 'warning' : base.status,
    body: base.body ? `${base.body} ${skipped}` : skipped,
  };
}

/** A panel URL for a redirect, or `undefined` when its resource or id is not valid here. */
export function redirectHref(
  redirect: ActionRedirect,
  panel: Pick<ReturnType<typeof useFilaPanel>, 'resourcesByName' | 'urls'>,
): string | undefined {
  const target = panel.resourcesByName.get(redirect.resource);
  if (!target) return undefined;
  switch (redirect.view) {
    case 'list':
      return panel.urls.list(target);
    case 'create':
      return panel.urls.create(target);
    case 'view':
    case 'edit': {
      if (redirect.id === undefined) return undefined;
      // The target's codec (§13.4): never a segment the panel would not route to that record.
      const parsed = target.id.parse(String(redirect.id));
      if (!parsed.ok) return undefined;
      return redirect.view === 'view'
        ? panel.urls.show(target, parsed.value)
        : panel.urls.edit(target, parsed.value);
    }
  }
}

/** Failures after which what the page shows is stale (a 422 is the user's to fix: no refresh). */
const STALE_STATUSES: ReadonlySet<number> = new Set([403, 404, 409]);

/**
 * `run(options)` → the validated response (and navigation done). Rejects with a `FilaHttpError`
 * (422 `errors` for the modal, `splitActionErrors`); notifications of failures are the caller's.
 */
export function useActionRunner(
  resource: AnyResource,
  options: { listOnRecordGone?: boolean } = {},
) {
  const dataProvider = useDataProvider();
  const invalidate = useInvalidate();
  const go = useGo();
  const panel = useFilaPanel();
  const { listOnRecordGone = false } = options;

  return useCallback(
    async ({ descriptor, target, data }: RunActionOptions): Promise<ActionRunResult> => {
      const provider = dataProvider();
      if (typeof provider.custom !== 'function') {
        throw clientError('invalid_request', 'The data provider has no custom()');
      }
      const payload: Record<string, unknown> = {};
      if (target.kind === 'row') payload.id = target.id;
      if (target.kind === 'bulk') payload.ids = [...target.ids];
      if (descriptor.hasForm) payload.data = data ?? {};
      let body: unknown;
      try {
        ({ data: body } = await provider.custom<ActionResponse & { id?: never }>({
          url: actionPath(resource.name, descriptor.name),
          method: 'post',
          payload,
        }));
      } catch (error) {
        if (isFilaHttpError(error) && STALE_STATUSES.has(error.statusCode)) {
          // Not awaited: the caller shows the error now; the lists and record pages read again.
          void Promise.resolve(
            invalidate({ resource: resource.name, invalidates: ['resourceAll'] }),
          ).catch(() => undefined);
        }
        throw error;
      }
      const parsed = actionResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw clientError('invalid_response', 'The API returned an invalid action response');
      }
      const response = parsed.data;
      // Lists, getMany and the record pages of the resource read again (§13.5). The edit form
      // keeps a dirty draft and tells the user the record changed (ResourceForm).
      await invalidate({ resource: resource.name, invalidates: ['resourceAll'] });
      const notification = actionSuccessNotification(resource, descriptor, response);
      if (notification) showActionNotification(notification);
      let navigated = false;
      const href = response.redirect ? redirectHref(response.redirect, panel) : undefined;
      if (href !== undefined) {
        go({ to: href, type: 'push' });
        navigated = true;
      } else if (listOnRecordGone && target.kind === 'row' && response.record === undefined) {
        // The record was deleted or left the user's scope: its page would only show "not found".
        go({ to: panel.urls.list(resource), type: 'push' });
        navigated = true;
      }
      return { response, navigated };
    },
    [dataProvider, invalidate, go, panel, resource, listOnRecordGone],
  );
}

/** Message of a failed action for a toast (the modal shows 422 field errors itself). */
export function actionErrorMessage(resource: AnyResource, error: unknown): string {
  if (!isFilaHttpError(error)) return 'Unexpected error';
  const failure = error as FilaHttpError;
  if (failure.statusCode === 404) {
    return `This ${resource.label.toLowerCase()} no longer exists, or the action is not available.`;
  }
  if (failure.statusCode === 422 && failure.errors) {
    const details = Object.entries(failure.errors).flatMap(([field, messages]) =>
      messages.map((message) => (field === '_form' ? message : `${field}: ${message}`)),
    );
    if (details.length > 0) return details.join('; ');
  }
  return failure.message;
}
