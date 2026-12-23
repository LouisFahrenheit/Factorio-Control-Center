import { describe, it, expect } from 'vitest';
import { isChunkLoadFailure } from './AppErrorBoundary';

describe('isChunkLoadFailure', () => {
  it('detects dynamic chunk import errors across browsers', () => {
    expect(
      isChunkLoadFailure(
        new TypeError(
          'Failed to fetch dynamically imported module: /vite-assets/ModsTab.js',
        ),
      ),
    ).toBe(true);
    expect(
      isChunkLoadFailure(new Error('Importing a module script failed.')),
    ).toBe(true);
    const chunkErr = new Error('Loading chunk 7 failed');
    chunkErr.name = 'ChunkLoadError';
    expect(isChunkLoadFailure(chunkErr)).toBe(true);
  });

  it('ignores normal runtime or API errors', () => {
    expect(
      isChunkLoadFailure(new Error('Cannot read properties of null')),
    ).toBe(false);
    expect(isChunkLoadFailure(new Error('session_expired'))).toBe(false);
  });
});
