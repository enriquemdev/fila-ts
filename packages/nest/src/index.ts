// Server contracts (WP1.0) and FilaModule (WP1.2).

// Actions (WP2.2).
export { checkActionHandlers, FilaActionsService } from './actions/actions.service.ts';
export type {
  ActionHandler,
  ActionHandlerContext,
  ActionHandlers,
  AnyResourceServer,
  Awaitable,
  DefineResourceServer,
  ExtraData,
  FilaModuleExtras,
  FilaModuleOptions,
  FilaRegister,
  FilaTransaction,
  FilaTransactionOptions,
  FilaUser,
  GetUser,
  PrismaClientLike,
  PrismaDelegateLike,
  RelationScopeContext,
  RelationServerOptions,
  ResourceContext,
  ResourceHookContext,
  ResourceHooks,
  ResourceOperation,
  ResourceScope,
  ResourceServer,
  ResourceServerOptions,
  ResourceWriteContext,
} from './contracts.ts';
// CSV export (WP2.10).
export { ExportLimitError, FilaExportService } from './export/export.service.ts';
export type {
  ExportCellValue,
  ExportColumn,
  FilaExportEvent,
  FilaExportOptions,
  FilaExportOutcome,
  ResourceExportOptions,
} from './export/export.types.ts';
export {
  FilaModule,
  type FilaModuleForRootAsyncOptions,
  type FilaModuleForRootOptions,
} from './fila.module.ts';
export { FILA_MODULE_OPTIONS } from './fila.module-definition.ts';
export { FilaService } from './fila.service.ts';
export { FilaAuthMiddleware } from './module/auth.middleware.ts';
export { FILA_REGISTRY, FILA_RESOURCE } from './module/constants.ts';
export { defineResourceServer, isResourceServer } from './module/define-resource-server.ts';
export { FilaExceptionFilter, toFilaErrorBody } from './module/exception.filter.ts';
export { FilaGuard } from './module/fila.guard.ts';
export type { FilaRegistry, ResourceRuntime } from './module/registry.ts';
export { FilaExecution } from './module/request.ts';
export { FilaResourceService } from './module/resource.service.ts';
export { FilaValidationPipe, NUL_MESSAGE } from './module/validation.pipe.ts';
// Prisma metadata generator, error mapping and serialization (WP1.1).
export {
  buildModelMetadata,
  constraintName,
  type DmmfDatamodelLike,
  type DmmfFieldLike,
  type DmmfIndexLike,
  type DmmfModelLike,
  primaryKeyName,
} from './prisma/dmmf-metadata.ts';
export {
  DATA_ERROR_MESSAGES,
  isPrismaError,
  prismaErrorToFilaError,
  UNIQUE_MESSAGE,
  type UniqueScope,
  uniqueFields,
} from './prisma/errors.ts';
export { type RenderMetadataOptions, renderMetadataModule } from './prisma/render-metadata.ts';
export {
  createRecordSerializer,
  type JsonRecord,
  type RecordSerializer,
  toJsonValue,
} from './prisma/serialize.ts';
// Query compiler (WP1.1).
export {
  activeWhere,
  andWhere,
  assertWhere,
  type CompileOptionsQueryOptions,
  compileListQuery,
  compileOptionsQuery,
  compileSearchWhere,
  compileSelect,
  createListQueryCompiler,
  type ListQueryCompiler,
  type ListQueryOptions,
  QueryCompileError,
  softDeleteWhere,
  toOption,
  trashedWhere,
  uniqueWhere,
} from './query/compile.ts';
export type {
  CompiledGlobalSearchQuery,
  CompiledListQuery,
  CompiledOptionsQuery,
  FindManyArgs,
  OrderByInput,
  SelectInput,
  WhereInput,
} from './query/types.ts';
// Relation managers (WP2.5).
export { FilaRelationsService } from './relations/relations.service.ts';
// Global search (WP2.6).
export { FilaSearchService, truncateDetail } from './search/search.service.ts';
// File uploads & storage adapter (WP2.7).
export {
  MULTIPART_OVERHEAD_BYTES,
  matchesMagicBytes,
  type ParsedMultipartFile,
  parseMultipartFile,
  sanitizeFilename,
} from './storage/multipart.ts';
export type {
  FilaStorage,
  FilaStoragePutInput,
  PendingUpload,
} from './storage/storage.types.ts';
export {
  DEFAULT_UPLOAD_TTL_MS,
  FilaUploadService,
  generateStorageKey,
  INVALID_FILE_KEY_MESSAGE,
  isStorageKey,
  STORAGE_KEY_PATTERN,
  type UploadWriteHandle,
} from './storage/upload.service.ts';
