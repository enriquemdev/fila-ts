import type { BaseRecord, DataProvider } from '@refinedev/core';

// Placeholder data provider until WP1.3 ships the real one in @fila-ts/react.
const notImplemented = (method: string): never => {
  throw new Error(`stubDataProvider.${method} is not implemented`);
};

export const stubDataProvider: DataProvider = {
  getApiUrl: () => 'http://localhost:4000/api',
  getList: async <TData extends BaseRecord = BaseRecord>() => ({ data: [] as TData[], total: 0 }),
  getOne: async () => notImplemented('getOne'),
  create: async () => notImplemented('create'),
  update: async () => notImplemented('update'),
  deleteOne: async () => notImplemented('deleteOne'),
};
