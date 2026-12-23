import { Component, type ReactNode } from 'react';

const CHUNK_RELOAD_KEY = 'fcc_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadFailure(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : String(error ?? '');
  return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    msg,
  );
}

function resolveFallbackCopy(): {
  title: string;
  body: string;
  reloadLabel: string;
} {
  let lang = 'en';
  try {
    lang = (localStorage.getItem('fcc_lang') || navigator.language || 'en')
      .trim()
      .toLowerCase();
  } catch {
    /* ignore */
  }
  if (lang.startsWith('ru')) {
    return {
      title: 'Произошла ошибка интерфейса',
      body: 'Не удалось отобразить компонент. Перезагрузите страницу для восстановления работы панели.',
      reloadLabel: 'Перезагрузить страницу',
    };
  }
  if (lang.startsWith('zh')) {
    return {
      title: '界面发生错误',
      body: '组件渲染失败，请刷新页面以恢复控制面板。',
      reloadLabel: '刷新页面',
    };
  }
  return {
    title: 'Interface error',
    body: 'A component failed to render. Reload the page to restore the control panel.',
    reloadLabel: 'Reload page',
  };
}

interface AppErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  inline?: boolean;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    if (!isChunkLoadFailure(error) || typeof window === 'undefined') return;
    try {
      const lastRaw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
      const lastTs = lastRaw ? parseInt(lastRaw, 10) : 0;
      const now = Date.now();
      if (!Number.isFinite(lastTs) || now - lastTs > CHUNK_RELOAD_COOLDOWN_MS) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
      }
    } catch {
      /* ignore sessionStorage failures */
    }
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleReload = (): void => {
    if (this.props.inline) {
      this.setState({ error: null });
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const copy = resolveFallbackCopy();
    const detail = this.state.error.message || String(this.state.error);

    return (
      <div
        role="alert"
        style={{
          minHeight: this.props.inline ? '220px' : '100vh',
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.5rem',
          background: this.props.inline
            ? 'transparent'
            : 'var(--bg-main, #121316)',
          color: 'var(--text-main, #e8eaed)',
        }}
      >
        <div
          style={{
            maxWidth: '480px',
            width: '100%',
            padding: '1.5rem',
            borderRadius: '12px',
            border: '1px solid var(--border, rgba(255,255,255,0.12))',
            background: 'var(--bg-panel, rgba(24, 26, 31, 0.95))',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.75rem',
          }}
        >
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600 }}>
            {copy.title}
          </h2>
          <p
            style={{
              margin: 0,
              fontSize: '0.9rem',
              color: 'var(--text-muted, #9aa0a6)',
              lineHeight: 1.5,
            }}
          >
            {copy.body}
          </p>
          {detail ? (
            <pre
              style={{
                margin: 0,
                padding: '0.6rem 0.75rem',
                borderRadius: '8px',
                background: 'rgba(0, 0, 0, 0.3)',
                color: 'var(--danger, #e74c3c)',
                fontSize: '0.78rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: '120px',
                overflowY: 'auto',
              }}
            >
              {detail}
            </pre>
          ) : null}
          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.25rem' }}>
            <button
              type="button"
              className="btn btn--primary"
              onClick={this.handleReload}
            >
              {copy.reloadLabel}
            </button>
            {this.props.inline ? (
              <button
                type="button"
                className="btn"
                onClick={() => window.location.reload()}
              >
                ↻
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
