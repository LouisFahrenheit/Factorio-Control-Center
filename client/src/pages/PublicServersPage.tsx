import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { api } from '../api/client';
import { copyTextToClipboard } from '../lib/clipboard';
import { useLocale } from '../i18n/LocaleProvider';
import { getLocalLanguageOverride } from '../i18n/locale';
import { AppIcon } from '../components/AppIcon';
import type { InstanceItem } from '../types/instance';
import { notifyErr, notifyOk } from '../lib/notify';
import {
  applyEffectiveTheme,
  applyTheme,
  getProgramDefaultTheme,
} from '../theme/themes';
import { CryoLoginSnow } from '../theme/CryoLoginSnow';
import { useUploadProgress } from '../context/UploadProgressContext';
import { downloadWithProgress } from '../api/downloadWithProgress';
import { useServerListIconsProbe } from '../lib/serverListIcons';
import { PublicPortalHeaderControls } from '../components/public/PublicPortalHeaderControls';
import { PublicServerCard } from '../components/public/PublicServerCard';
import {
  PublicConnectHelpModal,
  PublicModsModal,
  PublicPlayersModal,
  PublicServerInfoModal,
} from '../components/public/PublicServerModals';
import type {
  PublicModsModalState,
  PublicPlayersModalState,
} from '../components/public/publicServersUtils';

const CONTAINER_VARIANTS: Variants = {
  hidden: { opacity: 1 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.1 },
  },
};

const ITEM_VARIANTS: Variants = {
  hidden: { opacity: 0, y: 10 },
  show: {
    opacity: 1,
    y: 0,
    transition: { type: 'spring', stiffness: 300, damping: 24 },
  },
};

export default function PublicServersPage() {
  const {
    t,
    publicPageTitle,
    publicPageSubtitle,
    publicPageTheme,
    publicPageHideTitle,
    publicPageHideSubtitle,
    availableLanguages,
    panelDefaultLanguage,
    publicPageAllowModDownloads,
    publicPageShowPlayers,
    publicPageContactLink,
    reload: reloadLocale,
  } = useLocale();
  const { startDownload } = useUploadProgress();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [modsModal, setModsModal] = useState<PublicModsModalState | null>(null);
  const [playersModal, setPlayersModal] =
    useState<PublicPlayersModalState | null>(null);
  const [infoModal, setInfoModal] = useState<InstanceItem | null>(null);
  const [showHelpModal, setShowHelpModal] = useState<boolean>(false);
  const [downloading, setDownloading] = useState(false);

  const { ready: readyIcons, isAvailable: isIconAvailable } =
    useServerListIconsProbe();

  const currentLang =
    getLocalLanguageOverride() || panelDefaultLanguage || 'en';

  const screenRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);

  const themeToApply = publicPageTheme || getProgramDefaultTheme();

  useEffect(() => {
    applyTheme(themeToApply, { persist: 'none' });

    const enforceTheme = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && detail.theme !== themeToApply) {
        applyTheme(themeToApply, { persist: 'none' });
      }
    };
    window.addEventListener('fcc-theme-applied', enforceTheme);

    return () => {
      window.removeEventListener('fcc-theme-applied', enforceTheme);
      applyEffectiveTheme();
    };
  }, [themeToApply]);

  const isCryo = themeToApply === 'cryogenics';

  const { data, dataUpdatedAt, isLoading, isError, error } = useQuery({
    queryKey: ['public-servers'],
    queryFn: () =>
      api<{ ok: boolean; items: InstanceItem[] }>('/api/public-servers'),
    refetchInterval: 5000,
  });

  const servers = data?.items || [];
  const onlineServersCount = servers.filter(
    (s) => s.status === 'running',
  ).length;

  const handleCopy = useCallback((id: string, text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  }, []);

  const handleOpenHelp = useCallback(() => setShowHelpModal(true), []);
  const handleCloseHelp = useCallback(() => setShowHelpModal(false), []);
  const handleCloseMods = useCallback(() => setModsModal(null), []);
  const handleClosePlayers = useCallback(() => setPlayersModal(null), []);
  const handleCloseInfo = useCallback(() => setInfoModal(null), []);

  const handleDownloadMods = useCallback(
    async (instanceId: string) => {
      if (downloading) return;
      setDownloading(true);
      const initialName = `${modsModal?.name || 'server'}-mods.zip`;
      const title = t('public_servers_download_mods_title');

      try {
        const res = await startDownload(
          title,
          initialName,
          async (signal, onProgress) => {
            const dlRes = await downloadWithProgress(
              `/api/public-servers/${instanceId}/download-mods`,
              {
                signal,
                onProgress,
                defaultFilename: initialName,
              },
            );
            return dlRes.filename;
          },
        );

        if (!res.cancelled) {
          notifyOk(t('public_servers_toast_success'), t('download_complete'));
        }
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        notifyErr(
          t('public_servers_toast_error'),
          errorMsg || t('api_error_load_failed'),
        );
      } finally {
        setDownloading(false);
      }
    },
    [downloading, modsModal?.name, startDownload, t],
  );

  const handleDownloadModsSync = useCallback(
    (instanceId: string) => {
      void handleDownloadMods(instanceId);
    },
    [handleDownloadMods],
  );

  return (
    <div
      id="loginScreen"
      className="login-screen"
      ref={screenRef}
      style={{ display: 'flex' }}
    >
      <div className="login-screen__bg" aria-hidden="true">
        <span className="login-screen__bg-layer login-screen__bg-layer--shimmer" />
        <span className="login-screen__bg-layer login-screen__bg-layer--glow" />
        <span className="login-screen__bg-layer login-screen__bg-layer--drift" />
        <span className="login-screen__bg-layer login-screen__bg-layer--stars login-screen__bg-layer--stars-a" />
        <span className="login-screen__bg-layer login-screen__bg-layer--stars login-screen__bg-layer--stars-b" />
        <span className="login-screen__bg-layer login-screen__bg-layer--vignette" />
      </div>
      {isCryo && (
        <CryoLoginSnow
          active={true}
          melting={false}
          screenRef={screenRef}
          brandRef={brandRef}
        />
      )}

      <article
        className="login-portal"
        style={
          {
            '--login-portal-max': '1400px',
            height: '90vh',
          } as CSSProperties
        }
      >
        <div className="login-portal__fx" aria-hidden="true">
          <span className="login-portal__aura" />
          <span className="login-portal__grid" />
          <span className="login-portal__scan" />
          <span className="login-portal__rim" />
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

        <PublicPortalHeaderControls
          publicPageContactLink={publicPageContactLink}
          availableLanguages={availableLanguages}
          currentLang={currentLang}
          onReloadLocale={reloadLocale}
          onOpenHelp={handleOpenHelp}
          t={t}
        />

        {!publicPageHideTitle || !publicPageHideSubtitle ? (
          <div
            className="login-screen__brand login-portal__brand"
            ref={brandRef}
            aria-label="Factorio Control Center"
            style={{ padding: '2rem 2rem 1rem' }}
          >
            {!publicPageHideTitle && (
              <h1 className="login-portal__headline">
                <span
                  className="login-screen__brand-text"
                  style={{ fontSize: '2.5rem' }}
                >
                  <span className="login-screen__brand-primary">
                    {publicPageTitle || t('public_servers_page_title')}
                  </span>
                </span>
              </h1>
            )}
            {!publicPageHideSubtitle && (
              <p
                style={{
                  marginTop: '1rem',
                  color: 'var(--text-muted)',
                  fontSize: '1.1rem',
                  maxWidth: '600px',
                  margin: '1rem auto 0',
                  textShadow: '0 2px 4px rgba(0,0,0,0.8)',
                }}
              >
                {publicPageSubtitle || t('public_servers_page_desc')}
              </p>
            )}
          </div>
        ) : (
          <div ref={brandRef} style={{ height: '3.5rem', flexShrink: 0 }} />
        )}

        <section
          className="panel login-screen__panel login-portal__gate"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            padding: 0,
            minHeight: 0,
          }}
        >
          <div
            className="panel__body"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              overflowY: 'auto',
              padding: '1.5rem',
              minHeight: 0,
            }}
          >
            {isLoading ? (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  height: '100%',
                }}
              >
                <div
                  className="loader"
                  style={{
                    width: '40px',
                    height: '40px',
                    border: '3px solid var(--border)',
                    borderTopColor: 'var(--accent)',
                    borderRadius: '50%',
                    animation: 'spin 1s linear infinite',
                  }}
                />
                <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
              </div>
            ) : isError ? (
              <div
                style={{
                  background: 'rgba(231, 76, 60, 0.1)',
                  color: 'var(--danger)',
                  padding: '2rem',
                  border: '1px solid rgba(231, 76, 60, 0.2)',
                  borderRadius: '12px',
                  textAlign: 'center',
                }}
              >
                <div style={{ marginBottom: '1rem', opacity: 0.8 }}>
                  <AppIcon name="info" size={32} />
                </div>
                <h3 style={{ margin: '0 0 0.5rem 0' }}>
                  {t('public_servers_load_error')}
                </h3>
                <p style={{ margin: 0, opacity: 0.8 }}>{String(error)}</p>
              </div>
            ) : servers.length === 0 ? (
              <div
                style={{
                  textAlign: 'center',
                  padding: '5rem',
                  background: 'rgba(0,0,0,0.2)',
                  borderRadius: '16px',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ opacity: 0.2, marginBottom: '1rem' }}>
                  <AppIcon name="lan" size={48} />
                </div>
                <h3
                  style={{
                    margin: '0 0 0.5rem 0',
                    fontSize: '1.5rem',
                    opacity: 0.8,
                  }}
                >
                  {t('no_public_servers')}
                </h3>
                <p style={{ margin: 0, opacity: 0.5 }}>
                  {t('public_servers_empty_hint')}
                </p>
              </div>
            ) : (
              <motion.div
                variants={CONTAINER_VARIANTS}
                initial="hidden"
                animate="show"
                style={{
                  flex: 1,
                  display: 'grid',
                  gap: '1rem',
                  gridTemplateColumns:
                    servers.length <= 2
                      ? 'repeat(auto-fit, minmax(360px, 450px))'
                      : 'repeat(auto-fill, minmax(360px, 1fr))',
                  gridAutoRows: 'minmax(176px, auto)',
                  alignContent: 'start',
                  justifyContent: servers.length <= 2 ? 'center' : undefined,
                }}
              >
                <AnimatePresence>
                  {servers.map((server) => (
                    <PublicServerCard
                      key={server.id}
                      server={server}
                      variants={ITEM_VARIANTS}
                      dataUpdatedAt={dataUpdatedAt}
                      isCopied={copiedId === server.id}
                      readyIcons={readyIcons}
                      isIconAvailable={isIconAvailable}
                      publicPageShowPlayers={publicPageShowPlayers}
                      onCopy={handleCopy}
                      onOpenPlayers={setPlayersModal}
                      onOpenInfo={setInfoModal}
                      onOpenMods={setModsModal}
                      t={t}
                    />
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
          </div>
        </section>

        <footer
          className="login-screen__hud login-portal__foot login-portal__telemetry"
          aria-hidden="true"
        >
          <div className="login-portal__telemetry-head">
            <span className="login-portal__telemetry-head-tag">SYS/DIAG</span>
            <span
              className="login-portal__telemetry-head-line"
              aria-hidden="true"
            />
          </div>
          <div className="login-portal__telemetry-rail">
            <div className="login-portal__telemetry-slot">
              <span className="login-portal__telemetry-label">PUB</span>
              <span className="login-portal__telemetry-value login-screen__hud-value">
                GUEST
              </span>
            </div>
            <div className="login-portal__telemetry-slot">
              <span className="login-portal__telemetry-label">NET</span>
              <span className="login-portal__telemetry-value login-screen__hud-value">
                {servers.length} SERVERS
              </span>
            </div>
            <div className="login-portal__telemetry-slot">
              <span className="login-portal__telemetry-label">ONL</span>
              <span className="login-portal__telemetry-value login-screen__hud-value">
                {onlineServersCount} SERVERS
              </span>
            </div>
            <div className="login-portal__telemetry-slot login-portal__telemetry-slot--status login-screen__hud-cell login-screen__hud-cell--status login-portal__telemetry-slot--granted">
              <span className="login-portal__telemetry-label">STAT</span>
              <span className="login-portal__telemetry-status">
                <span className="login-screen__hud-pulse" aria-hidden="true" />
                <span className="login-screen__hud-value login-screen__hud-value--accent">
                  ACTIVE
                </span>
              </span>
            </div>
          </div>
        </footer>
      </article>

      <PublicModsModal
        modsModal={modsModal}
        publicPageAllowModDownloads={publicPageAllowModDownloads}
        downloading={downloading}
        onClose={handleCloseMods}
        onDownloadMods={handleDownloadModsSync}
        t={t}
      />

      <PublicPlayersModal
        playersModal={playersModal}
        onClose={handleClosePlayers}
        t={t}
      />

      <PublicServerInfoModal
        infoModal={infoModal}
        onClose={handleCloseInfo}
        t={t}
      />

      <PublicConnectHelpModal
        open={showHelpModal}
        onClose={handleCloseHelp}
        t={t}
      />
    </div>
  );
}
