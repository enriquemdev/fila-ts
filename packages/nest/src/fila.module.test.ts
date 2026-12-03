import { FILA_VERSION } from '@fila-ts/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { FilaModule } from './fila.module.ts';
import { FILA_MODULE_OPTIONS } from './fila.module-definition.ts';
import { FilaService } from './fila.service.ts';

describe('FilaModule', () => {
  it('forRoot provides FilaService with the given options', async () => {
    const ref = await Test.createTestingModule({
      imports: [FilaModule.forRoot({ path: 'backoffice' })],
    }).compile();

    const service = ref.get(FilaService);
    expect(service.version).toBe(FILA_VERSION);
    expect(service.path).toBe('backoffice');
    expect(ref.get(FILA_MODULE_OPTIONS)).toEqual({ path: 'backoffice' });
    await ref.close();
  });

  it('forRootAsync resolves options from a factory and honours isGlobal', async () => {
    const dynamic = FilaModule.forRootAsync({ isGlobal: true, useFactory: async () => ({}) });
    expect(dynamic.global).toBe(true);

    const ref = await Test.createTestingModule({ imports: [dynamic] }).compile();
    expect(ref.get(FilaService).path).toBe('admin');
    await ref.close();
  });
});
