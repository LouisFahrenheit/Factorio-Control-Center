import { describe, it, expect } from 'vitest';
import { ApiHttpError } from './client';
import { shouldRetryQuery } from './queryClient';

describe('shouldRetryQuery', () => {
  it('does not retry client HTTP errors (401, 403, 404, 429)', () => {
    expect(shouldRetryQuery(0, new ApiHttpError('session_expired', 401))).toBe(
      false,
    );
    expect(shouldRetryQuery(0, new ApiHttpError('admin_required', 403))).toBe(
      false,
    );
    expect(shouldRetryQuery(0, new ApiHttpError('not_found', 404))).toBe(false);
    expect(
      shouldRetryQuery(0, new ApiHttpError('too_many_attempts', 429)),
    ).toBe(false);
  });

  it('retries transient 5xx or network failures at most once', () => {
    expect(shouldRetryQuery(0, new ApiHttpError('bad_gateway', 502))).toBe(
      true,
    );
    expect(shouldRetryQuery(1, new ApiHttpError('bad_gateway', 502))).toBe(
      false,
    );
    expect(shouldRetryQuery(0, new Error('web_error_failed_fetch'))).toBe(true);
    expect(shouldRetryQuery(1, new Error('web_error_failed_fetch'))).toBe(
      false,
    );
  });
});
