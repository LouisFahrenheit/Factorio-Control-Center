import { QueryClient } from '@tanstack/react-query';
import { ApiHttpError } from './client';

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 422, 429]);
const NON_RETRYABLE_MESSAGES = new Set([
  'session_expired',
  'invalid_credentials',
  'admin_required',
  'forbidden_tab',
  'forbidden_instance',
  'no_accessible_instances',
  'too_many_attempts',
  'burst_limit_exceeded',
]);

export function shouldRetryQuery(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= 1) return false;

  if (error instanceof ApiHttpError) {
    if (NON_RETRYABLE_STATUSES.has(error.status)) return false;
    if (error.status >= 400 && error.status < 500) return false;
  }

  const msg = error instanceof Error ? error.message.trim() : '';
  if (NON_RETRYABLE_MESSAGES.has(msg)) return false;

  return true;
}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
