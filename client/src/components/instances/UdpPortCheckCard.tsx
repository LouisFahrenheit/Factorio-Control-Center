import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconRadar,
  IconRefresh,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import type { InstanceItem } from '../../types/instance';

export interface UdpPortCheckResponse {
  ok: boolean;
  instanceId: string;
  instanceName: string;
  gamePort: number;
  serverRunning: boolean;
  visibilityPublic: boolean | null;
  localListening: boolean;
  localBindAddresses: string[];
  firewallStatus: 'allowed' | 'missing' | 'docker_host' | 'unknown';
  firewallRuleName: string;
  hostLanIps: string[];
  publicIpv4: string;
  natTopology: 'direct_public' | 'behind_nat' | 'cgnat' | 'unknown';
  externalStatus:
    | 'confirmed'
    | 'unreachable_or_blocked'
    | 'pending'
    | 'private_server'
    | 'server_stopped';
  confirmedExternalAddress: string;
  confirmedBy: string;
  matchmakingConnected: boolean;
  verdict: 'ok' | 'warning' | 'error';
  hints: string[];
}

interface UdpPortCheckCardProps {
  instances?: InstanceItem[];
  t: (key: string, ...args: (string | number)[]) => string;
}

const HINT_KEY_MAP: Record<string, string> = {
  server_stopped: 'web_panel_udp_check_hint_stopped',
  udp_socket_not_listening: 'web_panel_udp_check_hint_socket',
  firewall_rule_missing: 'web_panel_udp_check_hint_firewall',
  docker_udp_publish_check: 'web_panel_udp_check_hint_docker',
  cgnat_detected: 'web_panel_udp_check_hint_cgnat',
  router_port_forward_needed: 'web_panel_udp_check_hint_router',
  private_server_no_pingpong: 'web_panel_udp_check_hint_private',
  pingpong_unconfirmed: 'web_panel_udp_check_hint_pingpong',
};

const FIREWALL_LABEL_MAP: Record<
  UdpPortCheckResponse['firewallStatus'],
  { key: string; tone: 'ok' | 'warn' | 'muted' }
> = {
  allowed: { key: 'web_panel_udp_check_firewall_allowed', tone: 'ok' },
  missing: { key: 'web_panel_udp_check_firewall_missing', tone: 'warn' },
  docker_host: { key: 'web_panel_udp_check_firewall_docker', tone: 'muted' },
  unknown: { key: 'web_panel_udp_check_firewall_unknown', tone: 'muted' },
};

const NAT_LABEL_MAP: Record<
  UdpPortCheckResponse['natTopology'],
  { key: string; tone: 'ok' | 'warn' | 'muted' }
> = {
  direct_public: { key: 'web_panel_udp_check_nat_direct', tone: 'ok' },
  behind_nat: { key: 'web_panel_udp_check_nat_behind', tone: 'warn' },
  cgnat: { key: 'web_panel_udp_check_nat_cgnat', tone: 'warn' },
  unknown: { key: 'web_panel_udp_check_nat_unknown', tone: 'muted' },
};

const EXTERNAL_LABEL_MAP: Record<
  UdpPortCheckResponse['externalStatus'],
  { key: string; tone: 'ok' | 'warn' | 'muted' }
> = {
  confirmed: { key: 'web_panel_udp_check_ext_confirmed', tone: 'ok' },
  unreachable_or_blocked: {
    key: 'web_panel_udp_check_ext_blocked',
    tone: 'warn',
  },
  pending: { key: 'web_panel_udp_check_ext_pending', tone: 'muted' },
  private_server: { key: 'web_panel_udp_check_ext_private', tone: 'muted' },
  server_stopped: { key: 'web_panel_udp_check_ext_stopped', tone: 'muted' },
};

export function UdpPortCheckCard({ instances, t }: UdpPortCheckCardProps) {
  const list = useMemo(() => instances ?? [], [instances]);
  const [selectedId, setSelectedId] = useState<string>(() => list[0]?.id || '');
  const [data, setData] = useState<UdpPortCheckResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!selectedId && list[0]?.id) {
      setSelectedId(list[0].id);
    }
  }, [list, selectedId]);

  const runCheck = useCallback(
    async (instanceIdOverride?: string) => {
      const targetId = instanceIdOverride ?? selectedId;
      setLoading(true);
      setError('');
      try {
        const qs = targetId
          ? `?instanceId=${encodeURIComponent(targetId)}`
          : '';
        const res = await api<UdpPortCheckResponse>(
          `/api/system/udp-port-check${qs}`,
        );
        setData(res);
      } catch {
        setError(t('web_panel_udp_check_err'));
      } finally {
        setLoading(false);
      }
    },
    [selectedId, t],
  );

  const fwMeta = data ? FIREWALL_LABEL_MAP[data.firewallStatus] : null;
  const natMeta = data ? NAT_LABEL_MAP[data.natTopology] : null;
  const extMeta = data ? EXTERNAL_LABEL_MAP[data.externalStatus] : null;

  return (
    <div
      className="settings-card settings-card--span-2"
      id="selectorUdpPortCheckSection"
      aria-labelledby="selectorUdpPortCheckTitle"
    >
      <div className="settings-card__header">
        <span className="settings-card__title" id="selectorUdpPortCheckTitle">
          <IconRadar size={16} />
          <span>{t('web_panel_udp_check_title')}</span>
        </span>
        <div className="settings-card__meta settings-udp-check__controls">
          {list.length > 1 ? (
            <select
              id="selUdpCheckInstance"
              className="input settings-udp-check__select"
              aria-label={t('web_panel_udp_check_instance_label')}
              value={selectedId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedId(nextId);
                if (data) void runCheck(nextId);
              }}
            >
              {list.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name} (UDP {inst.port || '34197'})
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            className="btn btn--sm btn--with-icon"
            id="btnRunUdpPortCheck"
            onClick={() => void runCheck()}
            disabled={loading || list.length === 0}
          >
            <IconRefresh size={14} />
            <span>
              {loading
                ? t('web_panel_udp_check_checking')
                : t('web_panel_udp_check_run_btn')}
            </span>
          </button>
        </div>
      </div>

      <div className="settings-card__body">
        <p className="settings-card__hint">{t('web_panel_udp_check_hint')}</p>

        {error ? (
          <div className="settings-proxy-diag__alert settings-proxy-diag__alert--warn">
            <IconAlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {data && fwMeta && natMeta && extMeta ? (
          <>
            <div className="settings-proxy-diag__grid">
              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_udp_check_port_label')}
                </span>
                <code className="settings-proxy-diag__value">
                  {data.instanceName} — UDP {data.gamePort}
                </code>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_udp_check_socket_label')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${
                      data.localListening ? 'ok' : 'warn'
                    }`}
                  >
                    {data.localListening
                      ? t('web_panel_udp_check_socket_listening')
                      : t('web_panel_udp_check_socket_not_listening')}
                  </span>
                  {data.localBindAddresses.length > 0 ? (
                    <code className="settings-proxy-diag__value">
                      {data.localBindAddresses.join(', ')}
                    </code>
                  ) : null}
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_udp_check_firewall_label')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${fwMeta.tone}`}
                  >
                    {t(fwMeta.key)}
                  </span>
                  {data.firewallRuleName ? (
                    <code className="settings-proxy-diag__value">
                      {data.firewallRuleName}
                    </code>
                  ) : null}
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_udp_check_nat_label')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${natMeta.tone}`}
                  >
                    {t(natMeta.key)}
                  </span>
                  {data.publicIpv4 ? (
                    <code className="settings-proxy-diag__value">
                      {data.publicIpv4}
                    </code>
                  ) : null}
                </span>
              </div>

              <div className="settings-proxy-diag__item">
                <span className="settings-proxy-diag__label">
                  {t('web_panel_udp_check_external_label')}
                </span>
                <span className="settings-proxy-diag__value-row">
                  <span
                    className={`settings-proxy-diag__badge settings-proxy-diag__badge--${extMeta.tone}`}
                  >
                    {t(extMeta.key)}
                  </span>
                  {data.confirmedExternalAddress ? (
                    <code className="settings-proxy-diag__value">
                      {data.confirmedExternalAddress}
                    </code>
                  ) : null}
                </span>
              </div>
            </div>

            {data.hints.length > 0 ? (
              <div className="settings-proxy-diag__alerts">
                {data.hints.map((code) => {
                  const key = HINT_KEY_MAP[code];
                  if (!key) return null;
                  return (
                    <div
                      key={code}
                      className="settings-proxy-diag__alert settings-proxy-diag__alert--warn"
                    >
                      <IconAlertTriangle size={16} />
                      <span>
                        {t(key, data.gamePort, data.hostLanIps[0] || 'LAN IP')}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="settings-proxy-diag__alert settings-proxy-diag__alert--ok">
                <IconCircleCheck size={16} />
                <span>{t('web_panel_udp_check_ok_summary')}</span>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
