import { memo } from 'react';
import { motion } from 'motion/react';
import {
  IconClock,
  IconExternalLink,
  IconGauge,
  IconPlayerPause,
  IconPlayerStop,
  IconPower,
} from '@tabler/icons-react';
import { AppIcon } from '../../AppIcon';
import {
  formatElapsedGameTime,
  formatEta,
  formatTechName,
} from './monitoringUtils';
import type {
  CompanionLiveStatus,
  MonitoringBannerMode,
  MonitoringTranslateFn,
} from './monitoringTypes';

export interface MonitoringLiveHeaderProps {
  showLiveWidget: boolean;
  liveData: CompanionLiveStatus | null | undefined;
  isModDisabled: boolean;
  gameTimeShowDays: boolean;
  onToggleGameTimeDays: () => void;
  bannerMode: MonitoringBannerMode;
  onOpenMetricsModCard?: () => void;
  t: MonitoringTranslateFn;
}

export const MonitoringLiveHeader = memo(function MonitoringLiveHeader({
  showLiveWidget,
  liveData,
  isModDisabled,
  gameTimeShowDays,
  onToggleGameTimeDays,
  bannerMode,
  onOpenMetricsModCard,
  t,
}: MonitoringLiveHeaderProps) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '20px',
        flexWrap: 'wrap',
      }}
    >
      {showLiveWidget && liveData ? (
        <>
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.2 }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '12px',
              padding: '6px 14px',
              background:
                'linear-gradient(135deg, rgba(255, 255, 255, 0.04) 0%, rgba(255, 255, 255, 0.015) 100%)',
              border: '1px solid rgba(255, 255, 255, 0.09)',
              borderRadius: '8px',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.2)',
              minWidth: '380px',
              width: '460px',
              maxWidth: '100%',
              minHeight: '56px',
              boxSizing: 'border-box',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                minWidth: 0,
                justifyContent: 'center',
                gap: '5px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  minWidth: 0,
                }}
              >
                <AppIcon
                  name={liveData.research ? 'science' : 'science_off'}
                  size={18}
                  title={t('metric_live_research')}
                  style={{
                    color: liveData.research
                      ? 'var(--accent)'
                      : 'var(--mantine-color-dimmed)',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    color: liveData.research
                      ? 'var(--mantine-color-text)'
                      : 'var(--mantine-color-dimmed)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                  title={
                    liveData.research?.name
                      ? formatTechName(
                          liveData.research.name,
                          liveData.research.level,
                          liveData.research.localised_name,
                        )
                      : t('metric_live_no_research')
                  }
                >
                  {liveData.research?.name
                    ? formatTechName(
                        liveData.research.name,
                        liveData.research.level,
                        liveData.research.localised_name,
                      )
                    : t('metric_live_no_research')}
                </span>
              </div>

              {liveData.research &&
                typeof liveData.research.progress_percent === 'number' && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '3px',
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        width: '100%',
                        height: '5px',
                        background: 'rgba(255, 255, 255, 0.1)',
                        borderRadius: '9999px',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.min(100, Math.max(0, liveData.research.progress_percent))}%`,
                          background:
                            'linear-gradient(90deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 75%, white 25%) 100%)',
                          borderRadius: '9999px',
                          transition: 'width 0.4s ease',
                          boxShadow:
                            '0 0 6px color-mix(in srgb, var(--accent) 40%, transparent)',
                        }}
                      />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '0.72rem',
                        color: 'var(--mantine-color-dimmed)',
                        lineHeight: 1,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                        }}
                      >
                        <span
                          style={{
                            fontWeight: 700,
                            color: 'var(--accent)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {liveData.research.progress_percent.toFixed(1)}%
                        </span>
                        {typeof liveData.research.units_done === 'number' &&
                          typeof liveData.research.units_total === 'number' && (
                            <>
                              <span style={{ opacity: 0.4 }}>•</span>
                              <span
                                style={{
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {liveData.research.units_done.toLocaleString()}{' '}
                                /{' '}
                                {liveData.research.units_total.toLocaleString()}
                              </span>
                            </>
                          )}
                      </div>
                      {liveData.research.eta_seconds && (
                        <span
                          style={{
                            marginLeft: 'auto',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          ~{formatEta(liveData.research.eta_seconds)}
                        </span>
                      )}
                    </div>
                  </div>
                )}
            </div>

            {/* Status Badge: Replaced with Paused / Disabled when applicable */}
            {(liveData.disabled ||
              isModDisabled ||
              liveData.paused ||
              typeof liveData.game_speed === 'number') && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  borderLeft: '1px solid rgba(255, 255, 255, 0.08)',
                  paddingLeft: '10px',
                  flexShrink: 0,
                }}
              >
                {liveData.disabled || isModDisabled ? (
                  <div
                    title={t('metric_live_disabled')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      minWidth: '68px',
                      borderRadius: '12px',
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      color: 'var(--mantine-color-dimmed)',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      boxSizing: 'border-box',
                    }}
                  >
                    <IconPower size={12} />
                    <span>{t('metric_live_disabled')}</span>
                  </div>
                ) : liveData.paused ? (
                  <div
                    title={t('metric_live_paused')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      minWidth: '68px',
                      borderRadius: '12px',
                      background:
                        'color-mix(in srgb, var(--accent) 15%, transparent)',
                      border:
                        '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
                      color: 'var(--accent)',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      boxSizing: 'border-box',
                    }}
                  >
                    <IconPlayerPause size={12} />
                    <span>{t('metric_live_paused')}</span>
                  </div>
                ) : typeof liveData.game_speed === 'number' ? (
                  <div
                    title={`${t('metric_live_speed')}: ${liveData.game_speed}x`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      minWidth: '68px',
                      borderRadius: '12px',
                      background:
                        liveData.game_speed !== 1
                          ? 'rgba(245, 159, 0, 0.15)'
                          : 'rgba(255, 255, 255, 0.06)',
                      border: `1px solid ${
                        liveData.game_speed !== 1
                          ? 'rgba(245, 159, 0, 0.35)'
                          : 'rgba(255, 255, 255, 0.1)'
                      }`,
                      color:
                        liveData.game_speed !== 1
                          ? '#fab005'
                          : 'var(--mantine-color-dimmed)',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      boxSizing: 'border-box',
                    }}
                  >
                    <IconGauge size={13} />
                    <span>{liveData.game_speed}x</span>
                  </div>
                ) : null}
              </div>
            )}
          </motion.div>
          {showLiveWidget &&
            liveData &&
            (typeof liveData.elapsed_seconds === 'number' ||
              typeof liveData.elapsed_time === 'string') && (
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.2 }}
                onClick={onToggleGameTimeDays}
                title={t('metric_live_game_time_tip')}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onToggleGameTimeDays();
                  }
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '6px 14px',
                  background:
                    'linear-gradient(135deg, rgba(255, 255, 255, 0.04) 0%, rgba(255, 255, 255, 0.015) 100%)',
                  border: '1px solid rgba(255, 255, 255, 0.09)',
                  borderRadius: '8px',
                  boxShadow: '0 2px 8px rgba(0, 0, 0, 0.2)',
                  minHeight: '56px',
                  boxSizing: 'border-box',
                  flexShrink: 0,
                  cursor: 'pointer',
                  userSelect: 'none',
                  transition: 'border-color 0.15s ease, background 0.15s ease',
                }}
                className="monitoring-gametime-card"
              >
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: '6px',
                    background: 'rgba(32, 201, 151, 0.1)',
                    border: '1px solid rgba(32, 201, 151, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <IconClock
                    size={18}
                    style={{
                      color: 'var(--mantine-color-teal-filled, #20c997)',
                    }}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                    minWidth: 0,
                  }}
                >
                  <span
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      color: 'var(--mantine-color-dimmed)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    {t('metric_live_game_time')}
                  </span>
                  <span
                    style={{
                      fontSize: '0.95rem',
                      fontWeight: 700,
                      color: 'var(--mantine-color-text)',
                      fontVariantNumeric: 'tabular-nums',
                      lineHeight: 1.2,
                    }}
                  >
                    {formatElapsedGameTime(
                      liveData.elapsed_seconds,
                      gameTimeShowDays,
                    )}
                  </span>
                </div>
              </motion.div>
            )}
        </>
      ) : bannerMode ? (
        <motion.div
          onClick={() => {
            if (bannerMode === 'disabled') {
              document.getElementById('tabBtnMods')?.click();
            } else if (bannerMode === 'server_stopped') {
              document.getElementById('tabBtnControl')?.click();
            } else if (bannerMode === 'uninstalled') {
              if (onOpenMetricsModCard) {
                onOpenMetricsModCard();
              } else {
                window.open(
                  'https://mods.factorio.com/mod/fcc-metrics',
                  '_blank',
                  'noopener,noreferrer',
                );
              }
            }
          }}
          title={
            bannerMode === 'disabled'
              ? t('metrics_mod_disabled_desc')
              : bannerMode === 'uninstalled'
                ? t('metrics_mod_promo_tip')
                : undefined
          }
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.2 }}
          whileHover={{ y: -1 }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '6px 14px',
            background:
              'linear-gradient(135deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0.01) 100%)',
            border:
              bannerMode === 'disabled'
                ? '1px solid rgba(245, 159, 0, 0.25)'
                : '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: '8px',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
            minWidth: '380px',
            width: '460px',
            maxWidth: '100%',
            minHeight: '56px',
            boxSizing: 'border-box',
            flexShrink: 0,
            cursor: bannerMode === 'waiting_data' ? 'default' : 'pointer',
            userSelect: 'none',
          }}
          className={`monitoring-promo-banner monitoring-promo-banner--${bannerMode}`}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              minWidth: 0,
              flex: 1,
            }}
          >
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: '6px',
                background:
                  bannerMode === 'disabled'
                    ? 'rgba(245, 159, 0, 0.08)'
                    : 'rgba(255, 255, 255, 0.04)',
                border:
                  bannerMode === 'disabled'
                    ? '1px solid rgba(245, 159, 0, 0.2)'
                    : '1px solid rgba(255, 255, 255, 0.06)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <AppIcon
                name={bannerMode === 'disabled' ? 'science_off' : 'science'}
                size={18}
                style={{
                  color:
                    bannerMode === 'disabled'
                      ? 'var(--mantine-color-yellow-filled)'
                      : bannerMode === 'server_stopped'
                        ? 'var(--accent-soft, #da8216)'
                        : 'var(--mantine-color-cyan-filled)',
                  opacity: bannerMode === 'disabled' ? 0.9 : 0.85,
                }}
              />
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span
                  style={{
                    fontSize: '0.85rem',
                    fontWeight: 600,
                    color: 'var(--mantine-color-text)',
                  }}
                >
                  {t('metrics_mod_promo_title')}
                </span>
                <span
                  style={{
                    fontSize: '0.65rem',
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: '4px',
                    background:
                      bannerMode === 'disabled'
                        ? 'rgba(245, 159, 0, 0.15)'
                        : bannerMode === 'server_stopped' ||
                            bannerMode === 'waiting_data'
                          ? 'rgba(32, 201, 151, 0.15)'
                          : 'rgba(255, 255, 255, 0.08)',
                    border:
                      bannerMode === 'disabled'
                        ? '1px solid rgba(245, 159, 0, 0.3)'
                        : bannerMode === 'server_stopped' ||
                            bannerMode === 'waiting_data'
                          ? '1px solid rgba(32, 201, 151, 0.3)'
                          : undefined,
                    color:
                      bannerMode === 'disabled'
                        ? '#fab005'
                        : bannerMode === 'server_stopped' ||
                            bannerMode === 'waiting_data'
                          ? '#20c997'
                          : 'var(--mantine-color-dimmed)',
                    letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                  }}
                >
                  {bannerMode === 'disabled'
                    ? t('metrics_mod_disabled_badge')
                    : bannerMode === 'server_stopped' ||
                        bannerMode === 'waiting_data'
                      ? t('metrics_mod_installed_badge')
                      : t('metrics_mod_promo_badge')}
                </span>
              </div>
              <span
                style={{
                  fontSize: '0.73rem',
                  color: 'var(--mantine-color-dimmed)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {bannerMode === 'disabled'
                  ? t('metrics_mod_disabled_desc')
                  : bannerMode === 'server_stopped'
                    ? t('metrics_mod_server_stopped_desc')
                    : bannerMode === 'waiting_data'
                      ? t('metrics_mod_waiting_desc')
                      : t('metrics_mod_promo_desc')}
              </span>
            </div>
          </div>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '4px 10px',
              borderRadius: '6px',
              background:
                bannerMode === 'disabled'
                  ? 'rgba(245, 159, 0, 0.12)'
                  : bannerMode === 'server_stopped'
                    ? 'rgba(255, 255, 255, 0.04)'
                    : bannerMode === 'waiting_data'
                      ? 'rgba(34, 139, 230, 0.12)'
                      : 'rgba(255, 255, 255, 0.04)',
              border:
                bannerMode === 'disabled'
                  ? '1px solid rgba(245, 159, 0, 0.28)'
                  : bannerMode === 'server_stopped'
                    ? '1px solid rgba(255, 255, 255, 0.08)'
                    : bannerMode === 'waiting_data'
                      ? '1px solid rgba(34, 139, 230, 0.28)'
                      : '1px solid rgba(255, 255, 255, 0.08)',
              color:
                bannerMode === 'disabled'
                  ? '#fab005'
                  : bannerMode === 'server_stopped'
                    ? 'var(--mantine-color-dimmed)'
                    : bannerMode === 'waiting_data'
                      ? 'var(--mantine-color-blue-filled)'
                      : 'var(--mantine-color-text)',
              fontSize: '0.75rem',
              fontWeight: 600,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {bannerMode === 'disabled' ? (
              <>
                <IconPower size={13} />
                <span>{t('metrics_mod_enable_btn')}</span>
              </>
            ) : bannerMode === 'server_stopped' ? (
              <>
                <IconPlayerStop size={13} style={{ opacity: 0.7 }} />
                <span>{t('metrics_mod_server_stopped_btn')}</span>
              </>
            ) : bannerMode === 'waiting_data' ? (
              <>
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'currentColor',
                    display: 'inline-block',
                    opacity: 0.8,
                  }}
                />
                <span>{t('metrics_mod_waiting_btn')}</span>
              </>
            ) : (
              <>
                <span>{t('metrics_mod_promo_btn')}</span>
                <IconExternalLink size={12} style={{ opacity: 0.6 }} />
              </>
            )}
          </div>
        </motion.div>
      ) : null}
    </div>
  );
});
