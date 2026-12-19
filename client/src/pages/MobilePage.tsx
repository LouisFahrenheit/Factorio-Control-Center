import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { AppIcon } from '../components/AppIcon';
import { FccSwitch } from '../components/FccSwitch';
import { RefreshButton } from '../components/RefreshButton';
import { InstancePeekModal } from '../components/instances/InstancePeekModal';
import { TwoFactorDisableModal } from '../components/modals/TwoFactorDisableModal';
import { TwoFactorSetupModal } from '../components/modals/TwoFactorSetupModal';
import {
  MobileBottomNav,
  type MobileNavItem,
} from '../components/mobile/MobileBottomNav';
import { MobileModerationPanel } from '../components/mobile/MobileModerationPanel';
import { MobileServerCard } from '../components/mobile/MobileServerCard';
import { MobileShell } from '../components/mobile/MobileShell';
import { MobileUsersPanel } from '../components/mobile/MobileUsersPanel';
import { isAdmin, useAuth, userHasTab } from '../hooks/useAuth';
import { useInstances } from '../hooks/useInstances';
import { useSocket } from '../hooks/useSocket';
import {
  getLocalLanguageOverride,
  setLocalLanguageOverride,
} from '../i18n/locale';
import { useLocale, useT } from '../i18n/LocaleProvider';
import {
  readUserMobileShowOverview,
  readUserToastDurationSec,
  readUserWebDisableEffects,
  setUserMobileShowOverview,
  setUserToastDurationSec,
  setUserWebDisableEffects,
} from '../lib/userPrefs';
import { roleLabel } from '../lib/webUserUtils';
import {
  applyTheme,
  FCC_THEMES,
  resolveEffectiveTheme,
  type FccThemeId,
} from '../theme/themes';
import { syncThemeBackdrop } from '../theme/themeBackdrop';
import type { InstanceItem } from '../types/instance';
import type { ProgramSettings } from '../types/programSettings';

type MobileTab = 'servers' | 'moderation' | 'users' | 'settings';

export default function MobilePage() {
  const t = useT();
  const {
    ready,
    availableLanguages,
    panelDefaultLanguage,
    reload: reloadLocale,
  } = useLocale();
  const { user, logout, refetch: refetchUser } = useAuth();
  const instances = useInstances(true, t);
  const programQuery = useQuery({
    queryKey: ['program', 'settings'],
    queryFn: () => api<ProgramSettings>('/api/config/program'),
    enabled: ready,
  });
  const globalBans = programQuery.data?.sync_bans_across_instances !== false;
  const globalAdmins = Boolean(programQuery.data?.sync_admins_across_instances);
  const globalWhitelist = Boolean(
    programQuery.data?.sync_whitelist_across_instances,
  );
  const [tab, setTab] = useState<MobileTab>('servers');
  const [actionBusy, setActionBusy] = useState(false);
  const [modServerId, setModServerId] = useState('');
  const [peekItem, setPeekItem] = useState<InstanceItem | null>(null);
  const [theme, setThemeState] = useState<FccThemeId>(resolveEffectiveTheme);
  const [lang, setLang] = useState(getLocalLanguageOverride);
  const [showOverview, setShowOverview] = useState(readUserMobileShowOverview);
  const [disableEffects, setDisableEffects] = useState(() =>
    readUserWebDisableEffects(),
  );
  const [toastSec, setToastSec] = useState(readUserToastDurationSec);
  const [twoFactorSetupOpen, setTwoFactorSetupOpen] = useState(false);
  const [twoFactorDisableOpen, setTwoFactorDisableOpen] = useState(false);

  useEffect(() => {
    document.body.classList.add('mobile-mode');
    return () => document.body.classList.remove('mobile-mode');
  }, []);

  const { rows: instanceRows, getEffectiveStatus, selectedId } = instances;

  useEffect(() => {
    const statuses = instanceRows.map(
      (row) => getEffectiveStatus(row) || String(row.status || 'stopped'),
    );
    syncThemeBackdrop({
      loggedIn: true,
      instancesDashboard: true,
      panelMode: false,
      statusKind: statuses.some((s) => s === 'running')
        ? 'running'
        : statuses.some((s) => s === 'starting')
          ? 'starting'
          : 'stopped',
      serverRunning: statuses.some((s) => s === 'running'),
      instanceStatuses: statuses,
    });
  }, [instanceRows, getEffectiveStatus]);

  useEffect(() => {
    if (modServerId && instanceRows.some((x) => String(x.id) === modServerId)) {
      return;
    }
    if (selectedId && instanceRows.some((x) => String(x.id) === selectedId)) {
      setModServerId(selectedId);
      return;
    }
    if (instanceRows.length) {
      setModServerId(String(instanceRows[0]?.id || ''));
    }
  }, [modServerId, selectedId, instanceRows]);

  const firstServerId = useMemo(
    () => String(instanceRows[0]?.id || ''),
    [instanceRows],
  );

  const activeServerId = useMemo(
    () => modServerId.trim() || selectedId || firstServerId,
    [modServerId, selectedId, firstServerId],
  );

  useSocket(!!user, activeServerId);

  const summary = useMemo(() => {
    const total = instanceRows.length;
    const running = instanceRows.filter(
      (it) => getEffectiveStatus(it) === 'running',
    ).length;
    const online = instanceRows.reduce(
      (sum, it) => sum + (Number(it.onlineCount) || 0),
      0,
    );
    return { total, running, online };
  }, [instanceRows, getEffectiveStatus]);

  function changeTheme(id: FccThemeId) {
    setThemeState(id);
    applyTheme(id, { persist: 'user' });
  }

  function toggleShowOverview(next: boolean) {
    setShowOverview(next);
    setUserMobileShowOverview(next);
  }

  function toggleDisableEffects(next: boolean) {
    setDisableEffects(next);
    setUserWebDisableEffects(next);
  }

  function changeToastDuration(raw: string) {
    setToastSec(raw);
    if (raw.trim() !== '') {
      setUserToastDurationSec(raw);
    }
  }

  function commitToastDuration() {
    setUserToastDurationSec(toastSec);
    setToastSec(readUserToastDurationSec());
  }

  function languageLabel(code: string): string {
    const key = `lang_name_${code}`;
    const label = t(key);
    return label !== key ? label : code.toUpperCase();
  }

  function changeLanguage(code: string) {
    const next = String(code || '')
      .trim()
      .toLowerCase();
    const prev = getLocalLanguageOverride();
    setLocalLanguageOverride(next);
    setLang(next);
    if (prev !== next) void reloadLocale();
  }

  async function runAction(
    instanceId: string,
    action: 'start' | 'stop' | 'restart' | 'kill',
  ) {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await instances.quickAction(instanceId, action);
    } catch (e) {
      instances.handleError(e);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleLogout() {
    await logout('/mobile/login');
  }

  const canManageUsers = isAdmin(user);
  const canOpenDesk =
    userHasTab(user, 'players') ||
    userHasTab(user, 'control') ||
    userHasTab(user, 'commands');
  const modEnabled =
    ready && tab === 'moderation' && !!activeServerId && !!user;

  if (!ready || !user) return null;

  const navItems: MobileNavItem<MobileTab>[] = [
    {
      key: 'servers',
      label: t('mobile_nav_servers'),
      icon: 'server',
      badge: summary.running,
    },
    {
      key: 'moderation',
      label: t('mobile_nav_moderation'),
      icon: 'start',
    },
    ...(canManageUsers
      ? [
          {
            key: 'users' as const,
            label: t('instances_tab_access'),
            icon: 'users' as const,
          },
        ]
      : []),
    { key: 'settings', label: t('mobile_nav_settings'), icon: 'settings' },
  ];

  return (
    <>
      <MobileShell withNav>
        <div key={tab} className="mobile-view">
          {tab === 'servers' && (
            <>
              {showOverview && (
                <section
                  className="mobile-section mobile-overview-card"
                  aria-label={t('mobile_summary_aria')}
                >
                  <div className="mobile-overview-grid">
                    <div className="mobile-overview-tile">
                      <span className="mobile-overview-tile__value">
                        {summary.total}
                      </span>
                      <span className="mobile-overview-tile__label">
                        {t('mobile_stat_total')}
                      </span>
                    </div>
                    <div
                      className={
                        'mobile-overview-tile' +
                        (summary.running > 0 ? ' is-running' : '')
                      }
                    >
                      <span className="mobile-overview-tile__value">
                        {summary.running}
                      </span>
                      <span className="mobile-overview-tile__label">
                        {t('mobile_stat_running')}
                      </span>
                    </div>
                    <div
                      className={
                        'mobile-overview-tile' +
                        (summary.online > 0 ? ' is-online' : '')
                      }
                    >
                      <span className="mobile-overview-tile__value">
                        {summary.online}
                      </span>
                      <span className="mobile-overview-tile__label">
                        {t('mobile_stat_online')}
                      </span>
                    </div>
                  </div>
                </section>
              )}

              <section className="mobile-section">
                <div className="mobile-section__head mobile-section__head--servers">
                  <h2 className="mobile-section__title mobile-servers-heading__title">
                    {t('mobile_servers_title')}
                  </h2>
                  <div className="mobile-section-tools">
                    <div
                      className="instance-servers-toolbar mobile-toolbar"
                      role="toolbar"
                      aria-label={t('mobile_bulk_actions')}
                    >
                      <div className="instance-servers-toolbar__segment">
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn"
                          disabled={actionBusy || !instances.rows.length}
                          title={t('mobile_start_all_btn')}
                          aria-label={t('mobile_start_all_btn')}
                          onClick={() =>
                            void instances.startAll().catch(() => {})
                          }
                        >
                          <AppIcon name="start" size={18} />
                        </button>
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
                          disabled={actionBusy || !instances.rows.length}
                          title={t('instances_stop_all_btn')}
                          aria-label={t('instances_stop_all_btn')}
                          onClick={() =>
                            void instances.stopAll().catch(() => {})
                          }
                        >
                          <AppIcon name="stop" size={18} />
                        </button>
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
                          disabled={actionBusy || !instances.rows.length}
                          title={t('instances_kill_all_btn')}
                          aria-label={t('instances_kill_all_btn')}
                          onClick={() =>
                            void instances.killAll().catch(() => {})
                          }
                        >
                          <AppIcon name="kill" size={18} />
                        </button>
                        <span
                          className="mobile-toolbar-divider"
                          aria-hidden="true"
                        />
                        <RefreshButton
                          className="instance-servers-toolbar__btn"
                          size={18}
                          title={t('mobile_refresh_btn')}
                          aria-label={t('mobile_refresh_btn')}
                          onClick={() =>
                            void instances.reload().catch(() => {})
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>
                <div className="mobile-section__body">
                  <div className="mobile-server-list">
                    {!instances.rows.length ? (
                      <p className="mobile-empty">{t('mobile_no_servers')}</p>
                    ) : (
                      instances.rows.map((item) => {
                        const id = String(item.id || '');
                        const status = instances.getEffectiveStatus(item);
                        return (
                          <MobileServerCard
                            key={id}
                            item={item}
                            status={status}
                            busy={actionBusy}
                            t={t}
                            onStart={() => void runAction(id, 'start')}
                            onStop={() => void runAction(id, 'stop')}
                            onRestart={() => void runAction(id, 'restart')}
                            onKill={() => void runAction(id, 'kill')}
                            onOpenDesk={
                              canOpenDesk
                                ? () => {
                                    setModServerId(id);
                                    setTab('moderation');
                                  }
                                : undefined
                            }
                            onLongPress={() => setPeekItem(item)}
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === 'moderation' && user && (
            <MobileModerationPanel
              enabled={modEnabled}
              user={user}
              globalBans={globalBans}
              globalAdmins={globalAdmins}
              globalWhitelist={globalWhitelist}
              banServerId={activeServerId}
              modServerId={activeServerId}
              onModServerIdChange={setModServerId}
              instances={instances}
              t={t}
            />
          )}

          {tab === 'users' && user && canManageUsers && (
            <MobileUsersPanel
              enabled={ready && tab === 'users' && canManageUsers}
              currentUser={user}
              t={t}
            />
          )}

          {tab === 'settings' && (
            <>
              <section className="mobile-section">
                <div className="mobile-section__head mobile-section__head--plain">
                  <h2 className="mobile-section__title mobile-servers-heading__title">
                    {t('mobile_account_title')}
                  </h2>
                </div>
                <div className="mobile-section__body mobile-settings-body">
                  <div className="mobile-account">
                    <span className="mobile-account__avatar" aria-hidden="true">
                      <AppIcon name="settings_account" size={18} />
                    </span>
                    <div className="mobile-account__info">
                      <span className="mobile-account__name">
                        {user.username || '—'}
                      </span>
                      {user.role && (
                        <span className="mobile-account__role">
                          {roleLabel(user.role, t)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mobile-2fa-row">
                    <div className="mobile-2fa-row__info">
                      <AppIcon
                        name="2fa"
                        size={18}
                        className={
                          'mobile-2fa-row__icon' +
                          (user.twoFactorEnabled ? ' is-enabled' : '')
                        }
                      />
                      <span className="mobile-2fa-row__status">
                        {user.twoFactorEnabled
                          ? t('web_2fa_status_enabled')
                          : t('web_2fa_status_disabled')}
                      </span>
                    </div>
                    {user.twoFactorEnabled ? (
                      <button
                        type="button"
                        className="btn btn--danger mobile-2fa-row__btn"
                        onClick={() => setTwoFactorDisableOpen(true)}
                      >
                        {t('web_2fa_disable_btn')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn mobile-2fa-row__btn"
                        onClick={() => setTwoFactorSetupOpen(true)}
                      >
                        {t('web_2fa_enable_btn')}
                      </button>
                    )}
                  </div>
                </div>
              </section>

              <section className="mobile-section">
                <div className="mobile-section__head mobile-section__head--plain">
                  <h2 className="mobile-section__title mobile-servers-heading__title">
                    {t('mobile_appearance_title')}
                  </h2>
                </div>
                <div className="mobile-section__body mobile-settings-body">
                  {availableLanguages.length > 0 ? (
                    <label
                      className="mobile-field"
                      htmlFor="mobileSelectLanguage"
                    >
                      <span className="mobile-field-label">
                        {t('program_language_label')}
                      </span>
                      <select
                        id="mobileSelectLanguage"
                        className="input"
                        value={lang}
                        onChange={(e) => changeLanguage(e.target.value)}
                      >
                        <option value="">
                          {t('program_language_default_user')} (
                          {languageLabel(panelDefaultLanguage)})
                        </option>
                        {availableLanguages.map((code) => (
                          <option key={code} value={code}>
                            {languageLabel(code)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <label className="mobile-field" htmlFor="mobileSelectTheme">
                    <span className="mobile-field-label">
                      {t('mobile_theme_label')}
                    </span>
                    <select
                      id="mobileSelectTheme"
                      className="input"
                      value={theme}
                      onChange={(e) =>
                        changeTheme(e.target.value as FccThemeId)
                      }
                    >
                      {FCC_THEMES.map((item) => (
                        <option key={item.id} value={item.id}>
                          {t('ui_theme_' + item.id) || item.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="mobile-settings-toast-row">
                    <label
                      className="mobile-settings-toast-row__label"
                      htmlFor="mobileToastDurationSec"
                    >
                      {t('program_toast_duration_sec_label')}
                    </label>
                    <input
                      id="mobileToastDurationSec"
                      type="number"
                      className="input mobile-settings-toast-row__input"
                      min={1}
                      max={20}
                      step={1}
                      inputMode="numeric"
                      value={toastSec}
                      onChange={(e) => changeToastDuration(e.target.value)}
                      onBlur={commitToastDuration}
                    />
                  </div>

                  <div className="mobile-settings-switch">
                    <FccSwitch
                      id="mobileShowOverview"
                      className="mobile-settings-switch__control"
                      labelClassName="mobile-settings-switch__label"
                      checked={showOverview}
                      onChange={toggleShowOverview}
                      label={t('mobile_show_overview')}
                    />
                  </div>

                  <div className="mobile-settings-switch">
                    <FccSwitch
                      id="mobileDisableEffects"
                      className="mobile-settings-switch__control"
                      labelClassName="mobile-settings-switch__label"
                      checked={disableEffects}
                      onChange={toggleDisableEffects}
                      label={t('program_web_disable_effects_cb')}
                    />
                  </div>
                </div>
              </section>

              <section className="mobile-section">
                <div className="mobile-section__body mobile-section__body--list">
                  <a className="mobile-list-link" href="/?desktop=1">
                    <span className="mobile-list-link__icon" aria-hidden="true">
                      <AppIcon name="open_panel" size={17} />
                    </span>
                    <span className="mobile-list-link__text">
                      {t('mobile_open_desktop')}
                    </span>
                    <span
                      className="mobile-list-link__chevron"
                      aria-hidden="true"
                    >
                      ›
                    </span>
                  </a>
                  <button
                    type="button"
                    className="mobile-list-link mobile-list-link--danger"
                    onClick={() => void handleLogout()}
                  >
                    <span className="mobile-list-link__icon" aria-hidden="true">
                      <AppIcon name="logout" size={17} />
                    </span>
                    <span className="mobile-list-link__text">
                      {t('web_logout_btn')}
                    </span>
                    <span
                      className="mobile-list-link__chevron"
                      aria-hidden="true"
                    >
                      ›
                    </span>
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </MobileShell>
      <MobileBottomNav items={navItems} active={tab} onChange={setTab} />
      <InstancePeekModal
        open={Boolean(peekItem)}
        state={peekItem ? { type: 'info', item: peekItem } : null}
        onClose={() => setPeekItem(null)}
        t={t}
      />
      <TwoFactorSetupModal
        open={twoFactorSetupOpen}
        onClose={() => setTwoFactorSetupOpen(false)}
        onSuccess={() => {
          void refetchUser();
        }}
        t={t}
      />
      <TwoFactorDisableModal
        open={twoFactorDisableOpen}
        onClose={() => setTwoFactorDisableOpen(false)}
        onSuccess={() => {
          void refetchUser();
        }}
        t={t}
      />
    </>
  );
}
