/**
 * Independent review of WP2.7 (docs/reviews/wp2.7.md): the byte cap of `limitedWebStream` is the
 * only thing that keeps an oversized body (chunked, or with no/false `Content-Length`) from being
 * buffered whole. The original suite only checked the 413, which the post-buffer `file.size` check
 * also produces, so disabling the cap survived the mutation check. This pins that the parser stops
 * pulling bytes from the request shortly after `maxSize + MULTIPART_OVERHEAD_BYTES`.
 */
import { Readable } from 'node:stream';
import type { FileField } from '@fila-ts/core';
import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { FilaRequest } from '../module/request.ts';
import { MULTIPART_OVERHEAD_BYTES, parseMultipartFile } from './multipart.ts';

const field: FileField = {
  type: 'file',
  name: 'avatar',
  accept: ['image/png'],
  maxSize: 1024,
};

/** A multipart request with no `Content-Length` whose file part never ends (16 MiB of 64 KiB chunks). */
function endlessUpload(): { request: FilaRequest & Readable; pulled: () => number } {
  const boundary = 'rv27boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      'Content-Type: image/png\r\n\r\n\x89PNG\r\n\x1a\n',
    'latin1',
  );
  const chunk = Buffer.alloc(64 * 1024, 0x41);
  const total = 256;
  let sent = 0;
  let bytes = 0;
  const stream = new Readable({
    read() {
      if (sent === 0) {
        bytes += head.byteLength;
        this.push(head);
      }
      if (sent >= total) {
        this.push(Buffer.from(`\r\n--${boundary}--\r\n`));
        this.push(null);
        return;
      }
      sent += 1;
      bytes += chunk.byteLength;
      this.push(chunk);
    },
  }) as Readable & FilaRequest;
  Object.defineProperty(stream, 'headers', {
    value: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
  return { request: stream, pulled: () => bytes };
}

describe('WP2.7 review: streaming size limit', () => {
  it('stops reading an oversized chunked body near the cap and answers 413', async () => {
    const { request, pulled } = endlessUpload();
    const error = await parseMultipartFile(request, field).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(413);
    // Cap = 1 KiB + 64 KiB overhead; allow the chunk that crossed it plus stream read-ahead
    // (highWaterMark), far below the 16 MiB the client would send.
    const cap = field.maxSize + MULTIPART_OVERHEAD_BYTES;
    expect(pulled()).toBeLessThan(cap + 4 * 64 * 1024);
  });
});
