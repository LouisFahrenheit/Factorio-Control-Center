import {
  memo,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { AppIcon } from '../../AppIcon';
import { SettingsCheckRow, SettingsTable } from './IntegrationsTablePrimitives';
import type {
  GlobalNotifConfig,
  IntegrationsTranslateFn,
} from './integrationsTypes';

const canWebkitDisc =
  typeof CSS !== 'undefined' &&
  CSS.supports &&
  CSS.supports('-webkit-text-security', 'disc');

export interface TelegramAndGlobalEventsColumnProps {
  form: GlobalNotifConfig;
  setForm: Dispatch<SetStateAction<GlobalNotifConfig>>;
  showBotToken: boolean;
  onToggleShowBotToken: () => void;
  isTelegramConfigured: boolean;
  activeEventsCount: number;
  globalSilentEvents: string[];
  onToggleGlobalSilent: (event: string) => void;
  onSaveGlobal: () => void;
  onToggleTelegramEnabled: () => void;
  onTestGlobal: () => void;
  savePending: boolean;
  testPending: boolean;
  testStatus: string | null;
  t: IntegrationsTranslateFn;
}

export const TelegramAndGlobalEventsColumn = memo(
  function TelegramAndGlobalEventsColumn({
    form,
    setForm,
    showBotToken,
    onToggleShowBotToken,
    isTelegramConfigured,
    activeEventsCount,
    globalSilentEvents,
    onToggleGlobalSilent,
    onSaveGlobal,
    onToggleTelegramEnabled,
    onTestGlobal,
    savePending,
    testPending,
    testStatus,
    t,
  }: TelegramAndGlobalEventsColumnProps) {
    return (
      <div className="instance-settings-tables__minor">
        <SettingsTable
          title={t('notif_telegram_title')}
          titleId="notifTelegramTitle"
          sectionId="notifTelegramSection"
          className="settings-table-section--compact"
          icon="telegram"
          titleMeta={
            <span
              className={`integrations-conn-badge ${
                !form.telegram_enabled
                  ? 'integrations-conn-badge--disabled'
                  : isTelegramConfigured
                    ? 'integrations-conn-badge--connected'
                    : ''
              }`}
            >
              <span className="integrations-conn-badge__dot" />
              {!form.telegram_enabled
                ? t('notif_disabled')
                : isTelegramConfigured
                  ? t('notif_active')
                  : t('notif_not_configured')}
            </span>
          }
        >
          <tr className="settings-table__row">
            <td className="settings-table__label">
              <label
                htmlFor="telegramBotToken"
                className="settings-table__label-text"
              >
                {t('notif_telegram_bot_token')}
              </label>
              <span className="settings-table__hint">
                {t('notif_telegram_bot_token_hint')}
              </span>
            </td>
            <td className="settings-table__control">
              <div className="settings-table__control-stack">
                <button
                  type="button"
                  className="btn btn--compact"
                  onClick={onToggleShowBotToken}
                  title={
                    showBotToken
                      ? t('notif_secret_hide')
                      : t('notif_secret_show')
                  }
                >
                  <AppIcon name="asterisk" size={15} />
                </button>
                <input
                  id="telegramBotToken"
                  name="fcc_telegram_bot_token"
                  type={
                    canWebkitDisc ? 'text' : showBotToken ? 'text' : 'password'
                  }
                  style={
                    canWebkitDisc && !showBotToken
                      ? ({ WebkitTextSecurity: 'disc' } as CSSProperties)
                      : undefined
                  }
                  className="input settings-table__input"
                  placeholder="123456789:ABCdef..."
                  autoComplete="one-time-code"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  data-fcc-non-credential="1"
                  data-form-type="other"
                  value={form.telegram_bot_token}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      telegram_bot_token: e.target.value,
                    }))
                  }
                />
              </div>
            </td>
          </tr>

          <tr className="settings-table__row">
            <td className="settings-table__label">
              <label
                htmlFor="telegramChatId"
                className="settings-table__label-text"
              >
                {t('notif_telegram_chat_id')}
              </label>
              <span className="settings-table__hint">
                {t('notif_telegram_chat_id_hint')}
              </span>
            </td>
            <td className="settings-table__control">
              <div className="settings-table__control-stack">
                <span
                  className="settings-table__control-spacer"
                  aria-hidden="true"
                />
                <input
                  id="telegramChatId"
                  type="text"
                  className="input settings-table__input"
                  placeholder="-100123456789"
                  value={form.telegram_chat_id}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      telegram_chat_id: e.target.value,
                    }))
                  }
                />
              </div>
            </td>
          </tr>
          <tr className="settings-table__row">
            <td
              colSpan={2}
              className="settings-table__inline-cell integrations-actions-cell"
            >
              <div className="integrations-action-group">
                <button
                  type="button"
                  className="btn btn--compact btn--with-icon integrations-save-btn"
                  onClick={onSaveGlobal}
                  disabled={savePending}
                >
                  <AppIcon name="save" size={16} />
                  {savePending ? t('notif_saving') : t('notif_save_btn')}
                </button>

                <button
                  type="button"
                  className="btn btn--compact btn--with-icon"
                  onClick={onToggleTelegramEnabled}
                  disabled={savePending}
                >
                  <AppIcon name="mode_off_on" size={15} />
                  {form.telegram_enabled
                    ? t('notif_telegram_disable_btn')
                    : t('notif_telegram_enable_btn')}
                </button>

                <button
                  type="button"
                  className="btn btn--compact btn--with-icon"
                  onClick={onTestGlobal}
                  disabled={testPending}
                >
                  <AppIcon name="terminal" size={16} />
                  {testPending ? t('notif_testing') : t('notif_test_btn')}
                </button>

                {testStatus && (
                  <span
                    className={`integrations-tab__status-msg ${
                      testStatus.includes('failed') ||
                      testStatus.includes('Не удалось')
                        ? 'integrations-tab__status-msg--err'
                        : ''
                    }`}
                  >
                    {testStatus}
                  </span>
                )}
              </div>
            </td>
          </tr>
        </SettingsTable>

        <SettingsTable
          title={t('notif_events_title')}
          titleId="notifEventsTitle"
          sectionId="notifEventsSection"
          className="settings-table-section--compact"
          titleMeta={
            <span className="integrations-counter-badge">
              {activeEventsCount}/11
            </span>
          }
        >
          <SettingsCheckRow
            label={t('notif_ev_server_started')}
            htmlFor="ev_server_started"
            checked={form.notif_server_started}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_started: val }))
            }
            silent={globalSilentEvents.includes('server_started')}
            onSilentChange={() => onToggleGlobalSilent('server_started')}
            silentTitle={
              globalSilentEvents.includes('server_started')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_server_stopped')}
            htmlFor="ev_server_stopped"
            checked={form.notif_server_stopped}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_stopped: val }))
            }
            silent={globalSilentEvents.includes('server_stopped')}
            onSilentChange={() => onToggleGlobalSilent('server_stopped')}
            silentTitle={
              globalSilentEvents.includes('server_stopped')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_server_crash')}
            htmlFor="ev_server_crash"
            checked={form.notif_server_crash}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_crash: val }))
            }
            silent={globalSilentEvents.includes('server_crash')}
            onSilentChange={() => onToggleGlobalSilent('server_crash')}
            silentTitle={
              globalSilentEvents.includes('server_crash')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_start_failed')}
            htmlFor="ev_server_start_failed"
            checked={form.notif_server_start_failed}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_start_failed: val }))
            }
            silent={globalSilentEvents.includes('server_start_failed')}
            onSilentChange={() => onToggleGlobalSilent('server_start_failed')}
            silentTitle={
              globalSilentEvents.includes('server_start_failed')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_player_join')}
            htmlFor="ev_player_join"
            checked={form.notif_player_join}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_player_join: val }))
            }
            silent={globalSilentEvents.includes('player_join')}
            onSilentChange={() => onToggleGlobalSilent('player_join')}
            silentTitle={
              globalSilentEvents.includes('player_join')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_player_leave')}
            htmlFor="ev_player_leave"
            checked={form.notif_player_leave}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_player_leave: val }))
            }
            silent={globalSilentEvents.includes('player_leave')}
            onSilentChange={() => onToggleGlobalSilent('player_leave')}
            silentTitle={
              globalSilentEvents.includes('player_leave')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_chat_relay')}
            htmlFor="ev_chat_relay"
            checked={form.notif_chat_relay}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_chat_relay: val }))
            }
            silent={globalSilentEvents.includes('chat_relay')}
            onSilentChange={() => onToggleGlobalSilent('chat_relay')}
            silentTitle={
              globalSilentEvents.includes('chat_relay')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_maintenance')}
            htmlFor="ev_maintenance"
            checked={form.notif_maintenance}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_maintenance: val }))
            }
            silent={globalSilentEvents.includes('maintenance')}
            onSilentChange={() => onToggleGlobalSilent('maintenance')}
            silentTitle={
              globalSilentEvents.includes('maintenance')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_factorio_update_available')}
            htmlFor="ev_factorio_update_available"
            checked={form.notif_factorio_update_available}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_factorio_update_available: val }))
            }
            silent={globalSilentEvents.includes('factorio_update_available')}
            onSilentChange={() =>
              onToggleGlobalSilent('factorio_update_available')
            }
            silentTitle={
              globalSilentEvents.includes('factorio_update_available')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={
              <span className="integrations-ups-label-wrap">
                <span>{t('notif_ev_low_ups')}</span>
                <input
                  type="number"
                  min={10}
                  max={60}
                  step={1}
                  className="input integrations-ups-threshold-input"
                  value={form.notif_low_ups_threshold ?? 55}
                  disabled={!form.notif_low_ups}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    setForm((p) => ({
                      ...p,
                      notif_low_ups_threshold: isNaN(num) ? 55 : num,
                    }));
                  }}
                />
                <span className="integrations-ups-threshold-unit">UPS</span>
              </span>
            }
            htmlFor="ev_low_ups"
            checked={form.notif_low_ups}
            onChange={(val) => setForm((p) => ({ ...p, notif_low_ups: val }))}
            silent={globalSilentEvents.includes('low_ups')}
            onSilentChange={() => onToggleGlobalSilent('low_ups')}
            silentTitle={
              globalSilentEvents.includes('low_ups')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_moderation')}
            htmlFor="ev_moderation"
            checked={form.notif_moderation}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_moderation: val }))
            }
            silent={globalSilentEvents.includes('moderation')}
            onSilentChange={() => onToggleGlobalSilent('moderation')}
            silentTitle={
              globalSilentEvents.includes('moderation')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_server_backup_failed')}
            htmlFor="ev_server_backup_failed"
            checked={form.notif_server_backup_failed}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_backup_failed: val }))
            }
            silent={globalSilentEvents.includes('server_backup_failed')}
            onSilentChange={() => onToggleGlobalSilent('server_backup_failed')}
            silentTitle={
              globalSilentEvents.includes('server_backup_failed')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
          <SettingsCheckRow
            label={t('notif_ev_server_backup_success')}
            htmlFor="ev_server_backup_success"
            checked={form.notif_server_backup_success}
            onChange={(val) =>
              setForm((p) => ({ ...p, notif_server_backup_success: val }))
            }
            silent={globalSilentEvents.includes('server_backup_success')}
            onSilentChange={() => onToggleGlobalSilent('server_backup_success')}
            silentTitle={
              globalSilentEvents.includes('server_backup_success')
                ? t('notif_silent_toggle_off')
                : t('notif_silent_toggle_on')
            }
          />
        </SettingsTable>
      </div>
    );
  },
);
