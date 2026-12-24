import { memo, useEffect, useState } from 'react';
import { motion, type Variants } from 'motion/react';
import {
  IconCheck,
  IconClock,
  IconCopy,
  IconList,
  IconLock,
  IconPlayerPlay,
  IconSettings,
  IconUsers,
} from '@tabler/icons-react';
import type { InstanceItem } from '../../types/instance';
import { formatUptime } from '../../lib/instanceUtils';
import {
  SERVER_LIST_MOD_BADGE_I18N,
  SERVER_LIST_MOD_BADGE_ICON_URL,
  SPACE_AGE_LIST_ICON_URL,
} from '../../lib/serverListIcons';
import {
  buildPublicConnectAddress,
  type PublicModsModalState,
  type PublicPlayersModalState,
  type PublicTranslateFn,
} from './publicServersUtils';

const PublicServerUptimeBadge = memo(function PublicServerUptimeBadge({
  baseUptimeSeconds,
  fetchedAt,
  title,
  placeholder,
}: {
  baseUptimeSeconds: number;
  fetchedAt: number;
  title: string;
  placeholder: string;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [baseUptimeSeconds, fetchedAt]);

  const anchor = fetchedAt > 0 ? fetchedAt : nowMs;
  const elapsed = Math.max(0, Math.floor((nowMs - anchor) / 1000));
  const currentUptime = Math.max(0, baseUptimeSeconds + elapsed);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.3rem',
        fontSize: '0.7rem',
        fontWeight: '600',
        color: 'var(--text-muted)',
        background: 'rgba(255, 255, 255, 0.05)',
        padding: '0.25rem 0.5rem',
        borderRadius: '999px',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        whiteSpace: 'nowrap',
      }}
      title={title}
    >
      <IconClock size={12} stroke={2} />
      <span>{formatUptime(currentUptime, placeholder)}</span>
    </div>
  );
});

export interface PublicServerCardProps {
  server: InstanceItem;
  variants: Variants;
  dataUpdatedAt: number;
  isCopied: boolean;
  readyIcons: boolean;
  isIconAvailable: (url: string) => boolean;
  publicPageShowPlayers: boolean;
  onCopy: (id: string, connectStr: string) => void;
  onOpenPlayers: (state: PublicPlayersModalState) => void;
  onOpenInfo: (server: InstanceItem) => void;
  onOpenMods: (state: PublicModsModalState) => void;
  t: PublicTranslateFn;
}

export const PublicServerCard = memo(function PublicServerCard({
  server,
  variants,
  dataUpdatedAt,
  isCopied,
  readyIcons,
  isIconAvailable,
  publicPageShowPlayers,
  onCopy,
  onOpenPlayers,
  onOpenInfo,
  onOpenMods,
  t,
}: PublicServerCardProps) {
  const isOnline = server.status === 'running';
  const { connectStr, steamUrl } = buildPublicConnectAddress(
    server,
    window.location.hostname,
  );

  return (
    <motion.div
      variants={variants}
      layout
      whileHover={{ y: -2 }}
      style={{
        minHeight: '176px',
        background:
          'linear-gradient(168deg, rgba(var(--bg-widget-rgb), 0.4) 0%, rgba(0,0,0,0.6) 100%)',
        border:
          '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
        borderRadius: '12px',
        padding: '0.85rem 1.25rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
        position: 'relative',
        overflow: 'hidden',
        boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: '3px',
          background: isOnline ? 'var(--success)' : 'var(--danger)',
          opacity: 0.8,
        }}
      />

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '1rem',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.25rem',
            minWidth: 0,
            flex: 1,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              flexWrap: 'wrap',
            }}
          >
            <h3
              style={{
                fontSize: '1.25rem',
                fontWeight: '600',
                margin: 0,
                lineHeight: 1.2,
                color: 'var(--text-main)',
                wordBreak: 'break-word',
              }}
            >
              {server.name}
            </h3>
            {server.hasPassword && (
              <span
                title={t('public_servers_password_protected')}
                aria-label={t('public_servers_password_protected')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  color: 'var(--accent)',
                  opacity: 0.9,
                }}
              >
                <IconLock size={15} stroke={2} />
              </span>
            )}
            {readyIcons && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
              >
                {server.hasSpaceAge &&
                  isIconAvailable(SPACE_AGE_LIST_ICON_URL) && (
                    <img
                      src={SPACE_AGE_LIST_ICON_URL}
                      alt="Space Age"
                      title={t('instance_space_age_badge_title')}
                      style={{
                        height: '18px',
                        width: 'auto',
                        display: 'block',
                      }}
                      draggable={false}
                    />
                  )}
                {server.modBadges?.map((id: string) => {
                  const iconUrl = (
                    SERVER_LIST_MOD_BADGE_ICON_URL as Record<string, string>
                  )[id];
                  const titleKey = (
                    SERVER_LIST_MOD_BADGE_I18N as Record<string, string>
                  )[id];
                  if (iconUrl && isIconAvailable(iconUrl)) {
                    return (
                      <img
                        key={id}
                        src={iconUrl}
                        alt={id}
                        title={t(titleKey) || id}
                        style={{
                          height: '18px',
                          width: 'auto',
                          display: 'block',
                        }}
                        draggable={false}
                      />
                    );
                  }
                  return null;
                })}
              </div>
            )}
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            flexShrink: 0,
          }}
        >
          {isOnline &&
            server.uptimeSeconds !== undefined &&
            server.uptimeSeconds !== null && (
              <PublicServerUptimeBadge
                baseUptimeSeconds={server.uptimeSeconds}
                fetchedAt={dataUpdatedAt}
                title={t('server_uptime')}
                placeholder={t('server_uptime_placeholder')}
              />
            )}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem',
              fontSize: '0.7rem',
              fontWeight: '600',
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: isOnline ? 'var(--success)' : 'var(--danger)',
              background: isOnline
                ? 'rgba(46, 204, 113, 0.1)'
                : 'rgba(231, 76, 60, 0.1)',
              padding: '0.25rem 0.5rem',
              borderRadius: '999px',
              border: `1px solid ${isOnline ? 'rgba(46, 204, 113, 0.2)' : 'rgba(231, 76, 60, 0.2)'}`,
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: 'currentColor',
                boxShadow: isOnline ? '0 0 6px currentColor' : 'none',
              }}
            />
            {isOnline ? t('server_status_running') : t('server_status_stopped')}
          </div>
        </div>
      </div>

      <p
        style={{
          opacity: 0.7,
          fontSize: '0.86rem',
          margin: 0,
          lineHeight: 1.35,
          color: 'var(--text-muted)',
          minHeight: '1.15rem',
          display: '-webkit-box',
          WebkitLineClamp: 1,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          wordBreak: 'break-word',
        }}
      >
        {server.publicDescription || ' '}
      </p>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.6rem',
          fontSize: '0.76rem',
          background: 'rgba(0,0,0,0.25)',
          padding: '0.45rem 0.75rem',
          borderRadius: '8px',
          border: '1px solid rgba(255,255,255,0.05)',
          marginTop: 'auto',
        }}
      >
        {publicPageShowPlayers &&
        (server.onlineCount || 0) > 0 &&
        server.publicPlayers?.length ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              flex: '1 1 auto',
              cursor: 'pointer',
              color: 'var(--text-muted)',
              borderRadius: '4px',
              padding: '2px 4px',
              margin: '-2px -4px',
              transition: 'background 0.15s, color 0.15s',
            }}
            onClick={() => {
              onOpenPlayers({
                id: String(server.id),
                name: String(server.name || ''),
                players: server.publicPlayers || [],
              });
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(255,255,255,0.1)';
              e.currentTarget.style.color = 'var(--text-main)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = '';
              e.currentTarget.style.color = 'var(--text-muted)';
            }}
          >
            <IconUsers size={14} stroke={2} />
            <span style={{ fontWeight: '600', color: 'var(--text-main)' }}>
              {server.onlineCount || 0}
            </span>
            <span>{t('public_servers_players_label')}</span>
            <span style={{ opacity: 0.4, fontSize: '0.7rem' }}>↗</span>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              flex: '1 1 auto',
              color: 'var(--text-muted)',
            }}
          >
            <IconUsers size={14} stroke={2} />
            <span style={{ fontWeight: '600', color: 'var(--text-main)' }}>
              {server.onlineCount || 0}
            </span>
            <span>{t('public_servers_players_label')}</span>
          </div>
        )}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.3rem',
            flex: '1 1 auto',
            cursor: 'pointer',
            color: 'var(--text-muted)',
            borderRadius: '4px',
            padding: '2px 4px',
            margin: '-2px -4px',
            transition: 'background 0.15s, color 0.15s',
          }}
          onClick={() => onOpenInfo(server)}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'rgba(255,255,255,0.1)';
            e.currentTarget.style.color = 'var(--text-main)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = '';
            e.currentTarget.style.color = 'var(--text-muted)';
          }}
          title={t('server_details')}
        >
          <IconSettings size={14} stroke={2} />
          <span style={{ fontWeight: '600', color: 'var(--text-main)' }}>
            {server.gameVersion || t('common_unknown')}
          </span>
          <span style={{ opacity: 0.4, fontSize: '0.7rem' }}>↗</span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.3rem',
            flex: '1 1 auto',
            cursor: (server.modsCount || 0) > 0 ? 'pointer' : 'default',
            color: 'var(--text-muted)',
            borderRadius: '4px',
            padding: '2px 4px',
            margin: '-2px -4px',
            transition: 'background 0.15s, color 0.15s',
          }}
          onClick={() => {
            if ((server.modsCount || 0) > 0 && server.publicMods?.length) {
              onOpenMods({
                id: String(server.id),
                name: String(server.name || ''),
                mods: server.publicMods,
              });
            }
          }}
          onMouseEnter={(e) => {
            if ((server.modsCount || 0) > 0) {
              e.currentTarget.style.background = 'rgba(255,255,255,0.1)';
              e.currentTarget.style.color = 'var(--text-main)';
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = '';
            e.currentTarget.style.color = 'var(--text-muted)';
          }}
        >
          <IconList size={14} stroke={2} />
          <span style={{ fontWeight: '600', color: 'var(--text-main)' }}>
            {server.modsCount || 0}
          </span>
          <span>{t('public_servers_mods_label')}</span>
          {(server.modsCount || 0) > 0 && (
            <span style={{ opacity: 0.4, fontSize: '0.7rem' }}>↗</span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <a
          href={isOnline ? steamUrl : '#'}
          className="login-portal__cta"
          style={{
            flex: 1,
            height: '34px',
            minHeight: '34px',
            fontSize: '0.82rem',
            opacity: isOnline ? 1 : 0.5,
            pointerEvents: isOnline ? 'auto' : 'none',
            textDecoration: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.45rem',
          }}
        >
          <span className="login-portal__cta-mark" aria-hidden="true" />
          <IconPlayerPlay
            size={14}
            stroke={2}
            style={{ position: 'relative', zIndex: 1 }}
          />
          <span className="login-portal__cta-text">{t('connect_steam')}</span>
        </a>
        <button
          type="button"
          className="login-portal__cta"
          style={{
            flex: 1,
            height: '34px',
            minHeight: '34px',
            fontSize: '0.82rem',
            background: isCopied ? 'rgba(46, 204, 113, 0.15)' : undefined,
            borderColor: isCopied ? 'var(--success)' : undefined,
            color: isCopied ? 'var(--success)' : undefined,
            opacity: isOnline ? 1 : 0.5,
            pointerEvents: isOnline ? 'auto' : 'none',
            boxShadow: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.45rem',
          }}
          onClick={() => onCopy(server.id, connectStr)}
        >
          <span
            className="login-portal__cta-mark"
            aria-hidden="true"
            style={{
              opacity: isCopied ? 1 : 0,
              background: 'var(--success)',
            }}
          />
          {isCopied ? (
            <IconCheck
              size={14}
              stroke={2}
              style={{ position: 'relative', zIndex: 1 }}
            />
          ) : (
            <IconCopy
              size={14}
              stroke={2}
              style={{ position: 'relative', zIndex: 1 }}
            />
          )}
          <span className="login-portal__cta-text">
            {isCopied ? t('common_copied') : t('copy_ip')}
          </span>
        </button>
      </div>
    </motion.div>
  );
});
