import { keepPreviousData, QueryClient, type QueryClientConfig } from '@tanstack/react-query';
import { shouldRetryRequest } from './errors.ts';

/**
 * The panel's `QueryClient`: Refine's defaults (no refetch on window focus, previous data kept
 * while a list changes page) plus the protocol's retry policy (`shouldRetryRequest`: never a 4xx,
 * F0 gate I6). Mutations are never retried. `config` is merged on top.
 */
export function createFilaQueryClient(config: QueryClientConfig = {}): QueryClient {
  return new QueryClient({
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
  });
}
