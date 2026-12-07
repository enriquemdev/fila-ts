/** Injection token of the `FilaRegistry` built from the module's static options. */
export const FILA_REGISTRY = Symbol('FILA_REGISTRY');
/** Metadata key set on each generated controller: the resource name (readable with `Reflector`). */
export const FILA_RESOURCE = 'fila:resource';
/** Metadata key set on multipart upload handlers so `FilaGuard` skips the JSON Content-Type check. */
export const FILA_MULTIPART = 'fila:multipart';
