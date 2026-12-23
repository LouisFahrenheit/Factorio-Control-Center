import { describe, it, expect, vi, afterEach } from 'vitest';
import { copyTextToClipboard } from './clipboard';

interface FakeTextarea {
  value: string;
  style: Record<string, string>;
  parentNode: { removeChild: (el: FakeTextarea) => void } | null;
  setAttribute: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  setSelectionRange: ReturnType<typeof vi.fn>;
}

function installFakeDocument(execResult = true): {
  execCommand: ReturnType<typeof vi.fn>;
  lastTextarea: () => FakeTextarea | null;
  cleanup: () => void;
} {
  let created: FakeTextarea | null = null;
  const execCommand = vi.fn().mockReturnValue(execResult);
  const body = {
    appendChild: vi.fn((el: FakeTextarea) => {
      el.parentNode = body;
    }),
    removeChild: vi.fn((el: FakeTextarea) => {
      el.parentNode = null;
    }),
  };

  const fakeDoc = {
    activeElement: null,
    body,
    execCommand,
    createElement: vi.fn((): FakeTextarea => {
      created = {
        value: '',
        style: {},
        parentNode: null,
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
      };
      return created;
    }),
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });

  return {
    execCommand,
    lastTextarea: () => created,
    cleanup: () => {
      Reflect.deleteProperty(globalThis, 'document');
    },
  };
}

describe('copyTextToClipboard', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(
    globalThis.navigator,
    'clipboard',
  );

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalClipboard) {
      Object.defineProperty(
        globalThis.navigator,
        'clipboard',
        originalClipboard,
      );
    } else {
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        value: undefined,
        configurable: true,
      });
    }
  });

  it('returns false for empty text', async () => {
    expect(await copyTextToClipboard('')).toBe(false);
  });

  it('uses navigator.clipboard.writeText when available in secure contexts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    expect(await copyTextToClipboard('secret-code')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('secret-code');
  });

  it('falls back to execCommand("copy") when navigator.clipboard is undefined on HTTP LAN', async () => {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    const dom = installFakeDocument(true);
    try {
      expect(await copyTextToClipboard('192.168.1.10:34197')).toBe(true);
      expect(dom.execCommand).toHaveBeenCalledWith('copy');
      expect(dom.lastTextarea()?.value).toBe('192.168.1.10:34197');
      expect(dom.lastTextarea()?.parentNode).toBeNull();
    } finally {
      dom.cleanup();
    }
  });

  it('falls back to execCommand("copy") when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const dom = installFakeDocument(true);
    try {
      expect(await copyTextToClipboard('recovery-codes')).toBe(true);
      expect(writeText).toHaveBeenCalledWith('recovery-codes');
      expect(dom.execCommand).toHaveBeenCalledWith('copy');
    } finally {
      dom.cleanup();
    }
  });
});
