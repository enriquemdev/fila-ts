import { Readable } from 'node:stream';
import type { FileField } from '@fila-ts/core';
import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { FilaRequest } from '../module/request.ts';
import {
  MULTIPART_OVERHEAD_BYTES,
  matchesMagicBytes,
  parseMultipartFile,
  sanitizeFilename,
} from './multipart.ts';

/** Valid 1x1 transparent PNG (67 bytes). */
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const avatarField: FileField = {
  type: 'file',
  name: 'avatar',
  accept: ['image/png', 'image/jpeg'],
  maxSize: 1024,
};

function buildMultipartRequest(
  parts: readonly { name: string; filename?: string; type?: string; data: Buffer | string }[],
  options: { boundary?: string; contentType?: string; contentLength?: number } = {},
): FilaRequest & Readable {
  const boundary = options.boundary ?? '----FilaTestBoundary12345';
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const body = typeof part.data === 'string' ? Buffer.from(part.data) : part.data;
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename !== undefined) header += `; filename="${part.filename}"`;
    header += '\r\n';
    if (part.type !== undefined) header += `Content-Type: ${part.type}\r\n`;
    header += '\r\n';
    chunks.push(Buffer.from(header), body, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const full = Buffer.concat(chunks);
  const stream = Readable.from([full]) as Readable & FilaRequest;
  Object.defineProperty(stream, 'headers', {
    value: {
      'content-type': options.contentType ?? `multipart/form-data; boundary=${boundary}`,
      ...(options.contentLength !== undefined
        ? { 'content-length': String(options.contentLength) }
        : {}),
    },
  });
  return stream;
}

async function expectHttpError(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
    expect.unreachable(`Expected HttpException ${status} (${code})`);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(status);
    expect(http.getResponse()).toMatchObject({ statusCode: status, code });
    return http.getResponse() as { errors?: Record<string, string[]> };
  }
}

describe('multipart parser (WP2.7)', () => {
  it('parses a valid PNG file part and sanitizes filename', async () => {
    const req = buildMultipartRequest([
      { name: 'file', filename: '../../dir/my\x00photo.png', type: 'image/png', data: VALID_PNG },
    ]);
    const parsed = await parseMultipartFile(req, avatarField);
    expect(parsed.name).toBe('myphoto.png');
    expect(parsed.type).toBe('image/png');
    expect(parsed.size).toBe(VALID_PNG.byteLength);
    expect(parsed.body.equals(VALID_PNG)).toBe(true);
  });

  it('rejects non-multipart content-type with 415', async () => {
    const req = buildMultipartRequest([], { contentType: 'application/json' });
    await expectHttpError(parseMultipartFile(req, avatarField), 415, 'unsupported_media_type');
  });

  it('rejects oversized files via content-length (413), streaming cap (413), and exact file.size (413)', async () => {
    const byHeader = buildMultipartRequest(
      [{ name: 'file', filename: 'a.png', type: 'image/png', data: VALID_PNG }],
      { contentLength: avatarField.maxSize + MULTIPART_OVERHEAD_BYTES + 1 },
    );
    await expectHttpError(parseMultipartFile(byHeader, avatarField), 413, 'payload_too_large');

    const slightlyOver = Buffer.concat([VALID_PNG, Buffer.alloc(avatarField.maxSize)]);
    const byPartSize = buildMultipartRequest([
      { name: 'file', filename: 'big.png', type: 'image/png', data: slightlyOver },
    ]);
    await expectHttpError(parseMultipartFile(byPartSize, avatarField), 413, 'payload_too_large');

    const huge = Buffer.alloc(avatarField.maxSize + MULTIPART_OVERHEAD_BYTES + 128, 0x41);
    const byStream = buildMultipartRequest([
      { name: 'file', filename: 'huge.png', type: 'image/png', data: huge },
    ]);
    await expectHttpError(parseMultipartFile(byStream, avatarField), 413, 'payload_too_large');
  });

  it('rejects disallowed MIME types and spoofed magic bytes with 422', async () => {
    const wrongType = buildMultipartRequest([
      { name: 'file', filename: 'doc.txt', type: 'text/plain', data: 'hello' },
    ]);
    const err1 = await expectHttpError(
      parseMultipartFile(wrongType, avatarField),
      422,
      'validation',
    );
    expect(err1.errors?.avatar?.[0]).toMatch(/not allowed/i);

    const spoofed = buildMultipartRequest([
      { name: 'file', filename: 'xss.png', type: 'image/png', data: '<script>alert(1)</script>' },
    ]);
    const err2 = await expectHttpError(parseMultipartFile(spoofed, avatarField), 422, 'validation');
    expect(err2.errors?.avatar?.[0]).toMatch(/does not match/i);
  });

  it('rejects missing, empty, or multiple file parts with 422', async () => {
    const empty = buildMultipartRequest([{ name: 'other', data: 'text-only' }]);
    await expectHttpError(parseMultipartFile(empty, avatarField), 422, 'validation');

    const zeroBytes = buildMultipartRequest([
      { name: 'file', filename: 'empty.png', type: 'image/png', data: Buffer.alloc(0) },
    ]);
    await expectHttpError(parseMultipartFile(zeroBytes, avatarField), 422, 'validation');

    const twoFiles = buildMultipartRequest([
      { name: 'file', filename: 'a.png', type: 'image/png', data: VALID_PNG },
      { name: 'file', filename: 'b.png', type: 'image/png', data: VALID_PNG },
    ]);
    await expectHttpError(parseMultipartFile(twoFiles, avatarField), 422, 'validation');
  });

  it('sanitizes filenames and checks binary magic bytes', () => {
    expect(sanitizeFilename('..\\..\\evil.png')).toBe('evil.png');
    expect(sanitizeFilename('   ')).toBe('file');
    expect(sanitizeFilename('..')).toBe('file');
    expect(matchesMagicBytes('image/png', VALID_PNG)).toBe(true);
    expect(matchesMagicBytes('image/png', Buffer.from('not-png'))).toBe(false);
    expect(matchesMagicBytes('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(matchesMagicBytes('application/pdf', Buffer.from('%PDF-1.7'))).toBe(true);
    expect(matchesMagicBytes('text/plain', Buffer.from('anything'))).toBe(true);
  });
});
