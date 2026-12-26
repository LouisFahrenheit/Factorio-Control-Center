import { useCallback, useEffect, useState } from 'react';
import {
  IconActivityHeartbeat,
  IconAlertTriangle,
  IconCircleCheck,
  IconRefresh,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { getSocket, getSocketDiagnostics } from '../../api/socket';

export interface ProxyDiagnosticsResponse {
  ok: boolean;
  directIp: string;
  resolvedClientIp: string;
  trustProxyMode: 'auto' | 'true' | 'false';
  directIpIsPrivateOrLoopback: boolean;
  proxyTrusted: boolean;
  isSecure: boolean;
  tlsEnabled: boolean;
  listenHost: string;
  listenPort: number;
  publicUrl?: string;
  publicHost: string;
  publicPort: string;
  effectivePublicUrl?: string;
  proxyHeadersPresent: boolean;
  headers: {
    host: string;
    xForwardedHost: string;
    xForwardedProto: string;
    xForwardedFor: string;
    xRealIp: string;
    origin: string;
  };
  warnings: string[];
}

interface ProxyDiagnosticsCardProps {
  t: (key: string, ...args: (string | number)[]) => string;
}

const WARNING_KEY_MAP: Record<string, string> = {
  proxy_headers_ignored: 'web_panel_proxy_diag_warn_ignored',
  https_proto_missing: 'web_panel_proxy_diag_warn_proto',
  public_host_unset: 'web_panel_proxy_diag_warn_public_host',
  direct_bind_exposed: 'web_panel_proxy_diag_warn_direct_bind',
};

export function ProxyDiagnosticsCard({ t }: ProxyDiagnosticsCardProps) {
  const [data, setData] = useState<ProxyDiagnosticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [socketState, setSocketState] = useState(() => getSocketDiagnostics());

  const refreshSocket = useCallback(() => {
    setSocketState(getSocketDiagnostics());
  }, []);

  const fetchDiagnostics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api<ProxyDiagnosticsResponse>(
        '/api/system/proxy-diagnostics',
      );
      setData(res);
    } catch {
      setError(t('web_panel_proxy_diag_error'));
    } finally {
      setLoading(false);
      refreshSocket();
    }
  }, [refreshSocket, t]);

  useEffect(() => {
    void fetchDiagnostics();
    const sock = getSocket();
    const onChange = () => refreshSocket();
    sock.on('connect', onChange);
    sock.on('disconnect', onChange);
    const engine = (
      sock.io as unknown as {
        engine?: {
          on?: (ev: string, fn: () => void) => void;
          off?: (ev: string, fn: () => void) => void;
        };
      }
    ).engine;
    engine?.on?.('upgrade', onChange);
    return () => {
      sock.off('connect', onChange);
      sock.off('disconnect', onChange);
      engine?.off?.('upgrade', onChange);
    };
  }, [fetchDiagnostics, refreshSocket]);

  const warningMessages: string[] = [];
  if (data) {
    for (const code of data.warnings) {
      const key = WARNING_KEY_MAP[code];
      if (key) warningMessages.push(t(key));
    }
  }
  if (socketState.connected && socketState.transport === 'polling') {
    warningMessages.push(t('web_panel_proxy_diag_warn_polling'));
  }

  const transportLabel = !socketState.connected
    ? t('web_panel_proxy_diag_socket_disconnected')
    : socketState.transport || '—';

  const transportTone = !socketState.connected
    ? 'muted'
    : socketState.transport === 'websocket'
      ? 'ok'
      : 'warn';

  return (
    <div
      className="settings-card settings-card--span-2"
      id="selectorProxyDiagnosticsSection"
      aria-labelledby="selectorProxyDiagnosticsTitle"
    >
      <div className="settings-card__header">
        <span
          className="settings-card__title"
          id="selectorProxyDiagnosticsTitle"
        >
          <IconActivityHeartbeat size={16} />
          <span>{t('web_panel_proxy_diag_title')}</span>
        </span>
        <div className="settings-card__meta">
          <button
            type="button"
            className="btn btn--sm btn--with-icon"
            id="btnRefreshProxyDiagnostics"
            onClick={() => void fetchDiagnostics()}
            disabled={loading}
          >
            <IconRefresh size={14} />
            <span>{t('web_panel_proxy_diag_refresh_btn')}</span>
          </button>
        </div>
      </div>

      <div className="settings-card__body">
        <p className="settings-card__hint">{t('web_panel_proxy_diag_hint')}</p>

        {error ? (
          <div className="settings-proxy-diag__alert settings-proxy-diag__alert--warn">
            <IconAlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : loading && !data ? (
          <p className="settings-card__hint">
            {t('web_panel_proxy_diag_loading')}
          </p>
        ) : data ? (
          <>
            <div className="settings-proxy-diag__grid">
              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_direct_ip')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.directIp || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_client_ip')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.resolvedClientIp || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_trust_proxy')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <code className="settings-proxy-diag__value">
                    {data.trustProxyMode}
                  </code>
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${
                      data.proxyTrusted ? 'ok' : 'muted'
                    }`}
                  >
                    {data.proxyTrusted
                      ? t('web_panel_proxy_diag_trusted')
                      : t('web_panel_proxy_diag_untrusted')}
                  </span>
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_scheme')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${
                      data.isSecure ? 'ok' : 'muted'
                    }`}
                  >
                    {data.isSecure ? 'HTTPS' : 'HTTP'}
                  </span>
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_socket')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${transportTone}`}
                  >
                    {transportLabel}
                  </span>
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_public_url')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.effectivePublicUrl || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_host')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.headers.host || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_xf_proto')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.headers.xForwardedProto || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_xf_host')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.headers.xForwardedHost || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_xf_for')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.headers.xForwardedFor || '—'}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_proxy_diag_x_real_ip')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.headers.xRealIp || '—'}
                </code>
              </div>
            </div>

            {warningMessages.length > 0 ? (
              <div className="settings-proxy-diag__alerts">
                {warningMessages.map((msg) => (
                  <div
                    key={msg}
                    className="settings-proxy-diag__alert settings-proxy-diag__alert--warn"
                  >
                    <IconAlertTriangle size={16} />
                    <span>{msg}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="settings-proxy-diag__alert settings-proxy-diag__alert--ok">
                <IconCircleCheck size={16} />
                <span>{t('web_panel_proxy_diag_ok_hint')}</span>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
