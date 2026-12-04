import { keepPreviousData, QueryClient, type QueryClientConfig } from '@tanstack/react-query';
import { shouldRetryRequest } from './errors.ts';

/**
 * React Query config of a panel: Refine's defaults (no refetch on window focus, previous data kept
 * while a list changes page) plus the protocol's retry policy (`shouldRetryRequest`: never a 4xx,
 * F0 gate I6). Mutations are never retried. `config` is merged on top.
 */
export function filaQueryClientConfig(config: QueryClientConfig = {}): QueryClientConfig {
  return {
    ...config,
    defaultOptions: {
      ...config.defaultOptions,
      queries: {
        refetchOnWindowFocus: false,
        placeholderData: keepPreviousData,
        retry: shouldRetryRequest,
        ...config.defaultOptions?.queries,
      },
      mutations: { retry: false, ...config.defaultOptions?.mutations },
    },
  };
}

/** A `QueryClient` with `filaQueryClientConfig` (for hosts that share one client with the panel). */
export function createFilaQueryClient(config: QueryClientConfig = {}): QueryClient {
  return new QueryClient(filaQueryClientConfig(config));
}
