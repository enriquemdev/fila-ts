/**
 * Local filesystem implementation of `FilaStorage` for the example API (WP2.7).
 *
 * Stores files in a git-ignored directory (`FILA_UPLOADS_DIR`, default `.uploads/` inside the API
 * app directory). Keys are validated against `STORAGE_KEY_PATTERN` before every filesystem access.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { type FilaStorage, type FilaStoragePutInput, isStorageKey } from '@fila-ts/nest';
import { Injectable, Optional } from '@nestjs/common';

export interface StoredLocalFile {
  readonly body: Buffer;
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

interface StoredMeta {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

@Injectable()
export class LocalFilaStorage implements FilaStorage {
  readonly dir: string;

  constructor(@Optional() dir?: string) {
    this.dir = resolve(dir ?? process.env.FILA_UPLOADS_DIR ?? join(process.cwd(), '.uploads'));
  }

  async put(input: FilaStoragePutInput): Promise<void> {
    assertKey(input.key);
    await mkdir(this.dir, { recursive: true });
    const meta: StoredMeta = { name: input.name, type: input.type, size: input.size };
    await Promise.all([
      writeFile(this.dataPath(input.key), input.body),
      writeFile(this.metaPath(input.key), JSON.stringify(meta), 'utf8'),
    ]);
  }

  url(key: string): string {
    assertKey(key);
    return `/api/uploads/${encodeURIComponent(key)}`;
  }

  async delete(key: string): Promise<void> {
    assertKey(key);
    await Promise.all([
      rm(this.dataPath(key), { force: true }),
      rm(this.metaPath(key), { force: true }),
    ]);
  }

  async read(key: string): Promise<StoredLocalFile | null> {
    if (!isStorageKey(key)) return null;
    try {
      const [body, rawMeta] = await Promise.all([
        readFile(this.dataPath(key)),
        readFile(this.metaPath(key), 'utf8'),
      ]);
      const meta = JSON.parse(rawMeta) as Partial<StoredMeta>;
      if (
        typeof meta.name !== 'string' ||
        typeof meta.type !== 'string' ||
        typeof meta.size !== 'number'
      ) {
        return null;
      }
      return { body, name: meta.name, type: meta.type, size: meta.size };
    } catch {
      return null;
    }
  }

  private dataPath(key: string): string {
    return join(this.dir, `${key}.bin`);
  }

  private metaPath(key: string): string {
    return join(this.dir, `${key}.meta.json`);
  }
}

function assertKey(key: string): void {
  if (!isStorageKey(key)) {
    throw new Error(`Invalid storage key "${key}"`);
  }
}
