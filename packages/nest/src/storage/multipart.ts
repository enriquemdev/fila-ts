/**
 * Streaming `multipart/form-data` parser with strict per-field byte limits, MIME validation, and
 * binary magic-byte checks (WP2.7). Zero external dependencies: wraps the Node HTTP request stream
 * in a byte-capped `ReadableStream` before handing it to Node's built-in `Response.formData()`.
 *
 * Called directly by `FilaUploadService` *after* `getUser` (401), route/field lookup (404), and
 * policy (403), so unauthorized requests never parse or buffer a single byte of the upload body.
 */
import type { Readable } from 'node:stream';
import {
  type FileField,
  filaError,
  MAX_UPLOAD_FILENAME_LENGTH,
  matchesMimeType,
  normalizeMimeType,
  validationError,
} from '@fila-ts/core';
import { type FilaRequest, filaHttpError, header } from '../module/request.ts';

/** Upper bound on multipart boundaries and part headers around the uploaded file. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export interface ParsedMultipartFile {
  readonly body: Buffer;
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

class StreamLimitExceededError extends Error {
  constructor() {
    super('Upload stream exceeded size limit');
  }
}

interface RawStreamCarrier {
  readonly raw?: Readable;
}

function requestStream(request: FilaRequest & object): Readable {
  const carrier = request as RawStreamCarrier;
  if (carrier.raw && typeof carrier.raw.on === 'function') return carrier.raw;
  if (typeof (request as unknown as Readable).on === 'function') {
    return request as unknown as Readable;
  }
  throw new Error('Request object does not expose a readable stream');
}

function isMultipartContentType(value: string | undefined): value is string {
  if (!value) return false;
  const lower = value.toLowerCase();
  return lower.startsWith('multipart/form-data') && /;\s*boundary=/i.test(value);
}

/**
 * Wraps a Node `Readable` into a Web `ReadableStream` that aborts as soon as cumulative bytes
 * exceed `maxBytes`, preventing unbounded memory buffering on oversized uploads.
 */
function limitedWebStream(source: Readable, maxBytes: number): ReadableStream<Uint8Array> {
  let received = 0;
  let onData: ((chunk: Buffer | string) => void) | undefined;
  let onEnd: (() => void) | undefined;
  let onError: ((error: Error) => void) | undefined;

  const cleanup = () => {
    if (onData) source.off('data', onData);
    if (onEnd) source.off('end', onEnd);
    if (onError) source.off('error', onError);
    onData = undefined;
    onEnd = undefined;
    onError = undefined;
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      onData = (chunk: Buffer | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        received += bytes.byteLength;
        if (received > maxBytes) {
          cleanup();
          source.pause();
          controller.error(new StreamLimitExceededError());
          return;
        }
        controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      };
      onEnd = () => {
        cleanup();
        controller.close();
      };
      onError = (error: Error) => {
        cleanup();
        controller.error(error);
      };
      source.on('data', onData);
      source.once('end', onEnd);
      source.once('error', onError);
    },
    cancel() {
      cleanup();
      source.pause();
    },
  });
}

/** Strips path separators and control characters from a client-supplied filename. */
export function sanitizeFilename(raw: string): string {
  const leaf = raw.split(/[/\\]/).pop() ?? '';
  let cleaned = '';
  for (const ch of leaf) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    cleaned += ch;
  }
  const trimmed = cleaned.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return 'file';
  if (trimmed.length <= MAX_UPLOAD_FILENAME_LENGTH) return trimmed;
  return trimmed.slice(0, MAX_UPLOAD_FILENAME_LENGTH);
}

/**
 * Verifies magic bytes for common binary formats so a spoofed `Content-Type` header (e.g. HTML
 * labelled `image/png`) is rejected with 422. Returns `true` for formats without fixed signatures.
 */
export function matchesMagicBytes(type: string, body: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return (
        body.byteLength >= 8 &&
        body[0] === 0x89 &&
        body[1] === 0x50 &&
        body[2] === 0x4e &&
        body[3] === 0x47 &&
        body[4] === 0x0d &&
        body[5] === 0x0a &&
        body[6] === 0x1a &&
        body[7] === 0x0a
      );
    case 'image/jpeg':
      return body.byteLength >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    case 'image/gif': {
      if (body.byteLength < 6) return false;
      const sig = body.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    case 'image/webp':
      return (
        body.byteLength >= 12 &&
        body.subarray(0, 4).toString('ascii') === 'RIFF' &&
        body.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'image/avif':
      return body.byteLength >= 12 && body.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'application/pdf':
      return body.byteLength >= 5 && body.subarray(0, 5).toString('ascii') === '%PDF-';
    default:
      return true;
  }
}

function payloadTooLarge(field: FileField) {
  const message = `File exceeds maximum size of ${field.maxSize} bytes`;
  return filaHttpError(filaError('payload_too_large', message, { [field.name]: [message] }));
}

/**
 * Parses a single uploaded file from a `multipart/form-data` HTTP request, enforcing:
 * - `Content-Type: multipart/form-data` with boundary → 415
 * - per-field `maxSize` (checked via `Content-Length`, while streaming, and on the file part) → 413
 * - single non-empty file part (`file` or `<field.name>`) → 422
 * - per-field `accept` MIME list and magic-byte verification → 422
 */
export async function parseMultipartFile(
  request: FilaRequest & object,
  field: FileField,
): Promise<ParsedMultipartFile> {
  const contentType = header(request, 'content-type');
  if (!isMultipartContentType(contentType)) {
    throw filaHttpError(filaError('unsupported_media_type', 'Upload requires multipart/form-data'));
  }

  const maxTotalBytes = field.maxSize + MULTIPART_OVERHEAD_BYTES;
  const rawLength = header(request, 'content-length');
  if (rawLength !== undefined && /^\d+$/.test(rawLength.trim())) {
    const declaredLength = Number(rawLength.trim());
    if (declaredLength > maxTotalBytes) {
      throw payloadTooLarge(field);
    }
  }

  const stream = requestStream(request);
  let formData: FormData;
  try {
    const response = new Response(limitedWebStream(stream, maxTotalBytes), {
      headers: { 'content-type': contentType },
    });
    formData = await response.formData();
  } catch (error) {
    if (
      error instanceof StreamLimitExceededError ||
      (error instanceof Error && error.cause instanceof StreamLimitExceededError)
    ) {
      throw payloadTooLarge(field);
    }
    throw filaHttpError(filaError('bad_request', 'Malformed multipart body'));
  }

  const files: { partName: string; file: File }[] = [];
  for (const [partName, value] of formData.entries()) {
    if (value instanceof File) {
      files.push({ partName, file: value });
    }
  }

  if (files.length === 0) {
    throw filaHttpError(validationError({ [field.name]: ['No file uploaded'] }));
  }
  if (files.length > 1) {
    throw filaHttpError(
      validationError({ [field.name]: ['Only one file may be uploaded per request'] }),
    );
  }
  const uploaded = files[0] as { partName: string; file: File };
  if (uploaded.partName !== 'file' && uploaded.partName !== field.name) {
    throw filaHttpError(
      validationError({ [field.name]: [`Unexpected upload part "${uploaded.partName}"`] }),
    );
  }
  if (uploaded.file.size === 0) {
    throw filaHttpError(validationError({ [field.name]: ['File is empty'] }));
  }
  if (uploaded.file.size > field.maxSize) {
    throw payloadTooLarge(field);
  }

  const body = Buffer.from(await uploaded.file.arrayBuffer());
  if (body.byteLength === 0) {
    throw filaHttpError(validationError({ [field.name]: ['File is empty'] }));
  }
  if (body.byteLength > field.maxSize) {
    throw payloadTooLarge(field);
  }

  const type = normalizeMimeType(uploaded.file.type);
  if (!type || !matchesMimeType(type, field.accept)) {
    throw filaHttpError(
      validationError({
        [field.name]: [`File type is not allowed (accepted: ${field.accept.join(', ')})`],
      }),
    );
  }
  if (!matchesMagicBytes(type, body)) {
    throw filaHttpError(
      validationError({ [field.name]: ['File content does not match its declared type'] }),
    );
  }

  return {
    body,
    name: sanitizeFilename(uploaded.file.name || 'file'),
    size: body.byteLength,
    type,
  };
}
