import { memo, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  IconCopy,
  IconDownload,
  IconPlayerPlay,
  IconServer,
} from '@tabler/icons-react';
import type { InstanceItem } from '../../types/instance';
import { SearchField } from '../SearchField';
import {
  combinePublicServerDescriptions,
  filterPublicServerMods,
  type PublicModsModalState,
  type PublicPlayersModalState,
  type PublicTranslateFn,
} from './publicServersUtils';

interface PublicPortalModalFrameProps {
  overlayKey: string;
  open: boolean;
  maxWidth: '500px' | '600px';
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

function PublicPortalModalFrame({
  overlayKey,
  open,
  maxWidth,
  title,
  subtitle,
  onClose,
  children,
}: PublicPortalModalFrameProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key={overlayKey}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '2rem',
            backdropFilter: 'blur(8px)',
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="login-portal"
            style={{
              width: '100%',
              maxWidth,
              maxHeight: '80vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 24px 64px rgba(0,0,0,0.8)',
            }}
          >
            <div className="login-portal__fx" aria-hidden="true">
              <span className="login-portal__aura" />
              <span className="login-portal__scan" />
            </div>
            <span
              className="login-screen__corner login-screen__corner--tl"
              aria-hidden="true"
            />
            <span
              className="login-screen__corner login-screen__corner--tr"
              aria-hidden="true"
            />
            <span
              className="login-screen__corner login-screen__corner--bl"
              aria-hidden="true"
            />
            <span
              className="login-screen__corner login-screen__corner--br"
              aria-hidden="true"
            />

            <div
              style={{
                padding: '1.5rem',
                borderBottom:
                  '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                position: 'relative',
                zIndex: 10,
              }}
            >
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: '1.25rem',
                    fontWeight: 600,
                    color: 'var(--text-main)',
                    textShadow: '0 0 8px rgba(var(--accent-rgb), 0.5)',
                  }}
                >
                  {title}
                </h2>
                {subtitle}
              </div>
              <button
                type="button"
                className="login-portal__input-toggle"
                style={{ position: 'relative' }}
                onClick={onClose}
              >
                ✕
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export interface PublicModsModalProps {
  modsModal: PublicModsModalState | null;
  publicPageAllowModDownloads: boolean;
  downloading: boolean;
  onClose: () => void;
  onDownloadMods: (instanceId: string) => void;
  t: PublicTranslateFn;
}

export const PublicModsModal = memo(function PublicModsModal({
  modsModal,
  publicPageAllowModDownloads,
  downloading,
  onClose,
  onDownloadMods,
  t,
}: PublicModsModalProps) {
  const [modsSearch, setModsSearch] = useState('');

  const filteredModalMods = useMemo(() => {
    if (!modsModal) return [];
    return filterPublicServerMods(modsModal.mods, modsSearch);
  }, [modsModal, modsSearch]);

  const handleClose = () => {
    setModsSearch('');
    onClose();
  };

  return (
    <PublicPortalModalFrame
      overlayKey="mods-modal-overlay"
      open={Boolean(modsModal)}
      maxWidth="600px"
      title={t('public_servers_mods_label')}
      subtitle={
        modsModal ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              margin: '0.25rem 0 0 0',
              opacity: 0.6,
              fontSize: '0.85rem',
            }}
          >
            <IconServer size={14} />
            {modsModal.name} &mdash;{' '}
            {modsSearch.trim()
              ? `${filteredModalMods.length} / ${modsModal.mods.length}`
              : modsModal.mods.length}{' '}
            {t('public_servers_mods_label')}
          </div>
        ) : undefined
      }
      onClose={handleClose}
    >
      {modsModal && (
        <>
          {modsModal.mods.length > 15 && (
            <div
              style={{
                padding: '0.85rem 1.5rem 0',
                position: 'relative',
                zIndex: 10,
              }}
            >
              <SearchField
                placeholder={t('search_placeholder')}
                aria-label={t('search_placeholder')}
                autoComplete="off"
                spellCheck={false}
                value={modsSearch}
                onChange={(e) => setModsSearch(e.target.value)}
                style={{ width: '100%', maxWidth: '100%' }}
              />
            </div>
          )}
          <div
            style={{
              overflowY: 'auto',
              padding: '1.25rem 1.5rem 1.5rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
              position: 'relative',
              zIndex: 10,
            }}
          >
            {filteredModalMods.length === 0 ? (
              <div
                style={{
                  textAlign: 'center',
                  padding: '2rem 1rem',
                  color: 'var(--text-muted)',
                  fontSize: '0.9rem',
                }}
              >
                {t('public_servers_mods_no_results')}
              </div>
            ) : (
              filteredModalMods.map((mod) => (
                <div
                  key={mod.name}
                  style={{
                    padding: '0.5rem 0.75rem',
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid rgba(255,255,255,0.05)',
                    borderRadius: '4px',
                    fontSize: '0.85rem',
                    color: 'var(--text-muted)',
                    wordBreak: 'break-all',
                    display: 'flex',
                    alignItems: 'baseline',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ color: 'var(--text-main)', fontWeight: 500 }}>
                    {mod.title || mod.name}
                  </span>
                  {mod.version && (
                    <span
                      style={{
                        fontSize: '0.75rem',
                        opacity: 0.5,
                        marginLeft: '0.55rem',
                        fontFamily: 'monospace',
                      }}
                    >
                      v{mod.version}
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
          {publicPageAllowModDownloads && (
            <div
              style={{
                padding: '1rem 1.5rem',
                borderTop:
                  '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
                display: 'flex',
                justifyContent: 'flex-end',
                position: 'relative',
                zIndex: 10,
              }}
            >
              <button
                type="button"
                className="login-portal__cta"
                disabled={downloading}
                onClick={() => onDownloadMods(modsModal.id)}
                style={{
                  height: '36px',
                  minHeight: '36px',
                  fontSize: '0.85rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0 1.25rem',
                  opacity: downloading ? 0.6 : 1,
                  cursor: downloading ? 'not-allowed' : 'pointer',
                }}
              >
                <span className="login-portal__cta-mark" aria-hidden="true" />
                <IconDownload
                  size={16}
                  stroke={2}
                  style={{ position: 'relative', zIndex: 1 }}
                />
                <span className="login-portal__cta-text">
                  {downloading
                    ? t('public_servers_downloading_mods')
                    : t('download_mods_zip')}
                </span>
              </button>
            </div>
          )}
        </>
      )}
    </PublicPortalModalFrame>
  );
});

export interface PublicPlayersModalProps {
  playersModal: PublicPlayersModalState | null;
  onClose: () => void;
  t: PublicTranslateFn;
}

export const PublicPlayersModal = memo(function PublicPlayersModal({
  playersModal,
  onClose,
  t,
}: PublicPlayersModalProps) {
  return (
    <PublicPortalModalFrame
      overlayKey="players-modal-overlay"
      open={Boolean(playersModal)}
      maxWidth="500px"
      title={t('online_players')}
      subtitle={
        playersModal ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              margin: '0.25rem 0 0 0',
              opacity: 0.6,
              fontSize: '0.85rem',
            }}
          >
            <IconServer size={14} />
            {playersModal.name} &mdash; {playersModal.players.length}{' '}
            {t('public_servers_players_label')}
          </div>
        ) : undefined
      }
      onClose={onClose}
    >
      {playersModal && (
        <div
          style={{
            overflowY: 'auto',
            padding: '1.5rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.35rem',
            position: 'relative',
            zIndex: 10,
          }}
        >
          {playersModal.players.map((player) => (
            <div
              key={player}
              style={{
                padding: '0.5rem 0.75rem',
                background: 'rgba(0,0,0,0.3)',
                border: '1px solid rgba(255,255,255,0.05)',
                borderRadius: '4px',
                fontSize: '0.85rem',
                fontFamily: 'monospace',
                color: 'var(--text-muted)',
                wordBreak: 'break-all',
              }}
            >
              {player}
            </div>
          ))}
        </div>
      )}
    </PublicPortalModalFrame>
  );
});

export interface PublicServerInfoModalProps {
  infoModal: InstanceItem | null;
  onClose: () => void;
  t: PublicTranslateFn;
}

export const PublicServerInfoModal = memo(function PublicServerInfoModal({
  infoModal,
  onClose,
  t,
}: PublicServerInfoModalProps) {
  const combinedDesc = infoModal
    ? combinePublicServerDescriptions(
        infoModal.publicDescription,
        infoModal.serverSettingsDesc,
      )
    : '';

  return (
    <PublicPortalModalFrame
      overlayKey="info-modal-overlay"
      open={Boolean(infoModal)}
      maxWidth="500px"
      title={t('server_details')}
      subtitle={
        infoModal ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              margin: '0.25rem 0 0 0',
              opacity: 0.6,
              fontSize: '0.85rem',
            }}
          >
            <IconServer size={14} />
            {infoModal.name}
          </div>
        ) : undefined
      }
      onClose={onClose}
    >
      {infoModal && (
        <div
          style={{
            overflowY: 'auto',
            padding: '1.5rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
            position: 'relative',
            zIndex: 10,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('web_panel_game_version_label')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  color: 'var(--text-main)',
                  fontSize: '0.9rem',
                  fontFamily: 'monospace',
                }}
              >
                {infoModal.gameVersion || t('common_unknown')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('instance_space_age_badge_title')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: '0.8rem',
                  color: infoModal.hasSpaceAge
                    ? 'var(--accent)'
                    : 'var(--text-muted)',
                  textTransform: 'uppercase',
                }}
              >
                {infoModal.hasSpaceAge ? t('common_yes') : t('common_no')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.2rem',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('server_name')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  color: 'var(--text-main)',
                  fontSize: '0.9rem',
                }}
              >
                {infoModal.serverSettingsName ||
                  infoModal.name ||
                  t('common_unknown')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.2rem',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('common_description')}
              </span>
              <span
                style={{
                  color: 'var(--text-main)',
                  fontSize: '0.9rem',
                  whiteSpace: 'pre-line',
                  opacity: combinedDesc ? 1 : 0.5,
                }}
              >
                {combinedDesc || t('no_description')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('public_servers_password_protected')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: '0.8rem',
                  color: infoModal.hasPassword
                    ? 'var(--accent)'
                    : 'var(--text-muted)',
                  textTransform: 'uppercase',
                }}
              >
                {infoModal.hasPassword ? t('common_yes') : t('common_no')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('require_user_verification')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: '0.8rem',
                  color: infoModal.requireUserVerification
                    ? 'var(--success)'
                    : 'var(--text-muted)',
                  textTransform: 'uppercase',
                }}
              >
                {infoModal.requireUserVerification
                  ? t('common_yes')
                  : t('common_no')}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: '0.5rem',
                borderBottom: '1px solid rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                {t('auto_pause')}
              </span>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: '0.8rem',
                  color: infoModal.serverSettingsAutoPause
                    ? 'var(--accent)'
                    : 'var(--text-muted)',
                  textTransform: 'uppercase',
                }}
              >
                {infoModal.serverSettingsAutoPause
                  ? t('common_yes')
                  : t('common_no')}
              </span>
            </div>

            {infoModal.serverSettingsMaxPlayers !== undefined &&
              infoModal.serverSettingsMaxPlayers > 0 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    paddingBottom: '0.5rem',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                  }}
                >
                  <span
                    style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}
                  >
                    {t('max_players')}
                  </span>
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--text-main)',
                      fontSize: '0.9rem',
                    }}
                  >
                    {infoModal.serverSettingsMaxPlayers}
                  </span>
                </div>
              )}

            {infoModal.serverSettingsAfkAutokick !== undefined &&
              infoModal.serverSettingsAfkAutokick > 0 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    paddingBottom: '0.5rem',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                  }}
                >
                  <span
                    style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}
                  >
                    {t('afk_autokick_interval')}
                  </span>
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--text-main)',
                      fontSize: '0.9rem',
                    }}
                  >
                    {infoModal.serverSettingsAfkAutokick}
                  </span>
                </div>
              )}
          </div>
        </div>
      )}
    </PublicPortalModalFrame>
  );
});

export interface PublicConnectHelpModalProps {
  open: boolean;
  onClose: () => void;
  t: PublicTranslateFn;
}

export const PublicConnectHelpModal = memo(function PublicConnectHelpModal({
  open,
  onClose,
  t,
}: PublicConnectHelpModalProps) {
  return (
    <PublicPortalModalFrame
      overlayKey="help-modal-overlay"
      open={open}
      maxWidth="600px"
      title={t('how_to_connect_title')}
      onClose={onClose}
    >
      <div
        style={{
          overflowY: 'auto',
          padding: '1.5rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '1.25rem',
          position: 'relative',
          zIndex: 10,
        }}
      >
        <div
          style={{
            display: 'flex',
            gap: '1rem',
            background: 'rgba(0,0,0,0.3)',
            border: '1px solid rgba(255,255,255,0.05)',
            borderRadius: '8px',
            padding: '1rem',
          }}
        >
          <div style={{ color: 'var(--accent)', marginTop: '0.15rem' }}>
            <IconPlayerPlay size={20} />
          </div>
          <div>
            <h3
              style={{
                margin: '0 0 0.5rem 0',
                fontSize: '1rem',
                fontWeight: 600,
                color: 'var(--text-main)',
              }}
            >
              {t('how_to_connect_steam_title')}
            </h3>
            <p
              style={{
                margin: 0,
                fontSize: '0.85rem',
                lineHeight: 1.4,
                color: 'var(--text-muted)',
                whiteSpace: 'pre-line',
              }}
            >
              {t('how_to_connect_steam_desc')}
            </p>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '1rem',
            background: 'rgba(0,0,0,0.3)',
            border: '1px solid rgba(255,255,255,0.05)',
            borderRadius: '8px',
            padding: '1rem',
          }}
        >
          <div style={{ color: 'var(--accent)', marginTop: '0.15rem' }}>
            <IconCopy size={20} />
          </div>
          <div>
            <h3
              style={{
                margin: '0 0 0.5rem 0',
                fontSize: '1rem',
                fontWeight: 600,
                color: 'var(--text-main)',
              }}
            >
              {t('how_to_connect_copy_title')}
            </h3>
            <p
              style={{
                margin: 0,
                fontSize: '0.85rem',
                lineHeight: 1.4,
                color: 'var(--text-muted)',
                whiteSpace: 'pre-line',
              }}
            >
              {t('how_to_connect_copy_desc')}
            </p>
          </div>
        </div>
      </div>
    </PublicPortalModalFrame>
  );
});
