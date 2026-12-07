/**
 * Serves files stored by `LocalFilaStorage` at `GET /api/uploads/:key` (WP2.7).
 *
 * The 256-bit unguessable key acts as a capability token (analogous to a presigned object-storage
 * URL). Security headers prevent MIME sniffing and script execution.
 */
import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { LocalFilaStorage } from './local-storage.js';

const INLINE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

interface ExpressResponseLike {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

@Controller('uploads')
export class UploadsController {
  constructor(private readonly storage: LocalFilaStorage) {}

  @Get(':key')
  async serve(@Param('key') key: string, @Res() response: ExpressResponseLike): Promise<void> {
    const file = await this.storage.read(key);
    if (!file) throw new NotFoundException('File not found');
    const disposition = INLINE_IMAGE_TYPES.has(file.type)
      ? 'inline'
      : `attachment; filename="${file.name.replace(/["\\]/g, '_')}"`;
    response.setHeader('Content-Type', file.type);
    response.setHeader('Content-Length', String(file.body.byteLength));
    response.setHeader('Content-Disposition', disposition);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    response.setHeader('Cache-Control', 'private, max-age=3600');
    response.send(file.body);
  }
}
