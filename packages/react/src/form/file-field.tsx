'use client';

import {
  type AnyResource,
  type FileField as FileFieldDef,
  matchesMimeType,
  type RecordId,
  uploadPath,
  uploadResponseSchema,
  uploadUrlResponseSchema,
} from '@fila-ts/core';
import { useDataProvider } from '@refinedev/core';
import { FileIcon, Trash2Icon } from 'lucide-react';
import { type ChangeEvent, type Ref, useEffect, useMemo, useRef, useState } from 'react';
import { isFilaHttpError } from '../data/errors.ts';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { Spinner } from '../ui/spinner.tsx';

const SAFE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export interface FileFieldProps {
  resource: AnyResource;
  field: FileFieldDef;
  id: string;
  name: string;
  value: string | readonly string[] | null;
  onChange: (value: string | string[] | null) => void;
  onBlur?: () => void;
  inputRef?: Ref<HTMLInputElement>;
  /** Current record id on `edit` (passed as `?id=` so edit-only policies can authorize uploads). */
  recordId?: RecordId;
  nullable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  describedBy?: string;
}

interface LocalFileInfo {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly objectUrl?: string;
}

/** Formats a byte count cleanly for UI hints and previews (`1.5 KB`, `2 MB`). */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes % 1024 === 0 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

/** Whether `accept` only allows raster images (safe to render in `<img>` for persisted keys). */
function acceptsOnlySafeImages(accept: readonly string[]): boolean {
  return (
    accept.length > 0 &&
    accept.every((pattern) => {
      const lower = pattern.toLowerCase();
      return lower === 'image/*' || SAFE_IMAGE_TYPES.has(lower);
    })
  );
}

/** Resolves a server-returned preview URL safely (`http:`/`https:` only; relative to API origin). */
function resolveSafePreviewUrl(rawUrl: string, apiUrl: string): string | undefined {
  try {
    const fallbackOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    const base = new URL(apiUrl || '/', fallbackOrigin);
    const resolved = new URL(rawUrl, base.origin);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    return resolved.href;
  } catch {
    return undefined;
  }
}

function keysFromValue(
  value: string | readonly string[] | null,
  multiple: boolean,
): readonly string[] {
  if (multiple) {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [];
  }
  return typeof value === 'string' && value.length > 0 ? [value] : [];
}

/**
 * File upload form control (WP2.7): uploads via `POST /:resource/uploads/:field` (multipart),
 * previews uploaded or previously saved files (fetching `GET /:resource/uploads/:field?key=...`),
 * and allows removing attached files. Stores opaque storage keys in react-hook-form.
 */
export function FileFieldControl({
  resource,
  field,
  id,
  name,
  value,
  onChange,
  onBlur,
  inputRef,
  recordId,
  nullable = true,
  disabled = false,
  invalid = false,
  required = false,
  describedBy,
}: FileFieldProps) {
  const multiple = field.multiple === true;
  const getDataProvider = useDataProvider();
  const dataProvider = getDataProvider();
  const keys = useMemo(() => keysFromValue(value, multiple), [value, multiple]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localFiles, setLocalFiles] = useState<Record<string, LocalFileInfo>>({});
  const [remoteUrls, setRemoteUrls] = useState<Record<string, string>>({});
  const objectUrlsRef = useRef<Set<string>>(new Set());

  // Clean up any blob object URLs on unmount.
  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  // Resolve preview URLs from the server for persisted keys that don't have a local object URL.
  useEffect(() => {
    if (!dataProvider.custom) return;
    const missing = keys.filter(
      (key) => !localFiles[key]?.objectUrl && !Object.hasOwn(remoteUrls, key),
    );
    if (missing.length === 0) return;

    const controller = new AbortController();
    const endpoint = uploadPath(resource.name, field.name);
    const apiUrl = dataProvider.getApiUrl?.() ?? '';

    void Promise.all(
      missing.map(async (key) => {
        try {
          const response = await dataProvider.custom?.({
            url: endpoint,
            method: 'get',
            query: { key },
            meta: { signal: controller.signal },
          });
          const parsed = uploadUrlResponseSchema.safeParse(response?.data);
          if (!parsed.success || controller.signal.aborted) return;
          const resolved = resolveSafePreviewUrl(parsed.data.url, apiUrl);
          if (!resolved) return;
          setRemoteUrls((prev) => (Object.hasOwn(prev, key) ? prev : { ...prev, [key]: resolved }));
        } catch {
          // Preview URL is best-effort (e.g. unit tests without a GET mock).
        }
      }),
    );

    return () => controller.abort();
  }, [dataProvider, field.name, keys, localFiles, remoteUrls, resource.name]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    // Reset input so re-selecting the same file after removal fires onChange again.
    event.target.value = '';
    if (selected.length === 0 || disabled) return;

    setUploadError(null);
    const toUpload = multiple ? selected : [selected[0] as File];

    for (const file of toUpload) {
      if (file.size === 0) {
        setUploadError('Selected file is empty');
        return;
      }
      if (file.size > field.maxSize) {
        setUploadError(`File exceeds maximum size of ${formatByteSize(field.maxSize)}`);
        return;
      }
      if (file.type && !matchesMimeType(file.type, field.accept)) {
        setUploadError(`File type "${file.type}" is not allowed`);
        return;
      }
    }

    if (!dataProvider.custom) {
      setUploadError('Uploads require a data provider with custom() support');
      return;
    }

    setUploading(true);
    try {
      const endpoint = uploadPath(resource.name, field.name);
      const uploadedKeys: string[] = [];
      const nextLocal: Record<string, LocalFileInfo> = {};

      for (const file of toUpload) {
        const formData = new FormData();
        formData.append('file', file, file.name);
        const response = await dataProvider.custom({
          url: endpoint,
          method: 'post',
          payload: formData,
          ...(recordId !== undefined ? { query: { id: String(recordId) } } : {}),
        });
        const parsed = uploadResponseSchema.safeParse(response.data);
        if (!parsed.success) {
          throw new Error('The server returned an invalid upload response');
        }
        const meta = parsed.data;
        let objectUrl: string | undefined;
        if (SAFE_IMAGE_TYPES.has(meta.type) && typeof URL.createObjectURL === 'function') {
          objectUrl = URL.createObjectURL(file);
          objectUrlsRef.current.add(objectUrl);
        }
        nextLocal[meta.key] = {
          name: meta.name,
          size: meta.size,
          type: meta.type,
          ...(objectUrl ? { objectUrl } : {}),
        };
        uploadedKeys.push(meta.key);
      }

      setLocalFiles((prev) => ({ ...prev, ...nextLocal }));
      if (multiple) {
        onChange([...keys, ...uploadedKeys]);
      } else {
        const replaced = keys[0];
        if (replaced && localFiles[replaced]?.objectUrl) {
          URL.revokeObjectURL(localFiles[replaced].objectUrl);
          objectUrlsRef.current.delete(localFiles[replaced].objectUrl);
        }
        onChange(uploadedKeys[0] ?? (nullable ? null : ''));
      }
      onBlur?.();
    } catch (error) {
      if (isFilaHttpError(error)) {
        const fieldMsg = error.errors?.[field.name]?.[0];
        setUploadError(fieldMsg ?? error.message);
      } else if (error instanceof Error) {
        setUploadError(error.message);
      } else {
        setUploadError('Upload failed');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleRemove = (keyToRemove: string) => {
    setUploadError(null);
    const local = localFiles[keyToRemove];
    if (local?.objectUrl) {
      URL.revokeObjectURL(local.objectUrl);
      objectUrlsRef.current.delete(local.objectUrl);
    }
    setLocalFiles((prev) => {
      if (!Object.hasOwn(prev, keyToRemove)) return prev;
      const copy = { ...prev };
      delete copy[keyToRemove];
      return copy;
    });
    if (multiple) {
      onChange(keys.filter((key) => key !== keyToRemove));
    } else {
      onChange(nullable ? null : '');
    }
    onBlur?.();
  };

  const imageOnlyField = acceptsOnlySafeImages(field.accept);

  return (
    <div className="flex flex-col gap-2">
      <Input
        id={id}
        name={name}
        ref={inputRef}
        type="file"
        accept={field.accept.join(',')}
        multiple={multiple}
        disabled={disabled || uploading}
        aria-invalid={invalid || Boolean(uploadError) || undefined}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        onChange={handleFileChange}
        onBlur={onBlur}
      />

      {uploading && (
        <div role="status" className="flex items-center gap-2 text-fila-muted-foreground text-sm">
          <Spinner aria-hidden />
          <span>Uploading…</span>
        </div>
      )}

      {uploadError && (
        <p role="alert" className="text-fila-destructive text-sm">
          {uploadError}
        </p>
      )}

      {keys.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Uploaded files">
          {keys.map((key) => {
            const local = localFiles[key];
            const previewUrl = local?.objectUrl ?? remoteUrls[key];
            const isImage = local ? SAFE_IMAGE_TYPES.has(local.type) : imageOnlyField;
            const displayName = local?.name ?? 'Uploaded file';

            return (
              <li
                key={key}
                className="flex items-center justify-between gap-3 rounded-fila-md border bg-fila-muted/30 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {isImage && previewUrl ? (
                    // biome-ignore lint/performance/noImgElement: framework-agnostic preview of blob/API upload URLs.
                    <img
                      src={previewUrl}
                      alt={displayName}
                      className="size-12 shrink-0 rounded-fila-md border object-cover"
                    />
                  ) : (
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-fila-md border bg-fila-background text-fila-muted-foreground">
                      <FileIcon className="size-5" aria-hidden />
                    </div>
                  )}
                  <div className="min-w-0">
                    {previewUrl && !local?.objectUrl ? (
                      <a
                        data-slot="file-field-link"
                        href={previewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block truncate font-medium text-sm underline-offset-4 hover:underline"
                      >
                        {displayName}
                      </a>
                    ) : (
                      <p className="truncate font-medium text-sm">{displayName}</p>
                    )}
                    {local && (
                      <p className="text-fila-muted-foreground text-xs">
                        {formatByteSize(local.size)} · {local.type}
                      </p>
                    )}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled || uploading}
                  onClick={() => handleRemove(key)}
                  aria-label={`Remove ${displayName}`}
                >
                  <Trash2Icon className="size-4" aria-hidden />
                  <span>Remove</span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
