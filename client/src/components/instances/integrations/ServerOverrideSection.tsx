import { memo, type Dispatch, type SetStateAction } from 'react';
import { AppIcon } from '../../AppIcon';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import { SettingsTable } from './IntegrationsTablePrimitives';
import type {
  GlobalNotifConfig,
  InstanceNotifOverride,
  IntegrationsTranslateFn,
  NotifBooleanEventField,
  WebhookTarget,
  WebhookTestResult,
} from './integrationsTypes';
import { resolveOverrideEventEnabled } from './integrationsUtils';

interface OverrideEventItem {
  id: string;
  field: NotifBooleanEventField;
  silentKey: string;
  labelKey: string;
  hasUpsThreshold?: boolean;
}

const OVERRIDE_EVENT_ITEMS: readonly OverrideEventItem[] = [
  {
    id: 'ov_started',
    field: 'notif_server_started',
    silentKey: 'server_started',
    labelKey: 'notif_ev_server_started',
  },
  {
    id: 'ov_stopped',
    field: 'notif_server_stopped',
    silentKey: 'server_stopped',
    labelKey: 'notif_ev_server_stopped',
  },
  {
    id: 'ov_crash',
    field: 'notif_server_crash',
    silentKey: 'server_crash',
    labelKey: 'notif_ev_server_crash',
  },
  {
    id: 'ov_start_failed',
    field: 'notif_server_start_failed',
    silentKey: 'server_start_failed',
    labelKey: 'notif_ev_start_failed',
  },
  {
    id: 'ov_player_join',
    field: 'notif_player_join',
    silentKey: 'player_join',
    labelKey: 'notif_ev_player_join',
  },
  {
    id: 'ov_player_leave',
    field: 'notif_player_leave',
    silentKey: 'player_leave',
    labelKey: 'notif_ev_player_leave',
  },
  {
    id: 'ov_chat',
    field: 'notif_chat_relay',
    silentKey: 'chat_relay',
    labelKey: 'notif_ev_chat_relay',
  },
  {
    id: 'ov_maint',
    field: 'notif_maintenance',
    silentKey: 'maintenance',
    labelKey: 'notif_ev_maintenance',
  },
  {
    id: 'ov_factorio_update',
    field: 'notif_factorio_update_available',
    silentKey: 'factorio_update_available',
    labelKey: 'notif_ev_factorio_update_available',
  },
  {
    id: 'ov_low_ups',
    field: 'notif_low_ups',
    silentKey: 'low_ups',
    labelKey: 'notif_ev_low_ups',
    hasUpsThreshold: true,
  },
  {
    id: 'ov_moderation',
    field: 'notif_moderation',
    silentKey: 'moderation',
    labelKey: 'notif_ev_moderation',
  },
  {
    id: 'ov_bkp_failed',
    field: 'notif_server_backup_failed',
    silentKey: 'server_backup_failed',
    labelKey: 'notif_ev_server_backup_failed',
  },
  {
    id: 'ov_bkp_success',
    field: 'notif_server_backup_success',
    silentKey: 'server_backup_success',
    labelKey: 'notif_ev_server_backup_success',
  },
];

export interface ServerOverrideSectionProps {
  instances: InstanceItem[];
  form: GlobalNotifConfig;
  overrideServerId: string;
  onSelectOverrideServer: (id: string) => void;
  selectedServerItem: InstanceItem | undefined;
  hasOverride: boolean;
  setHasOverride: Dispatch<SetStateAction<boolean>>;
  overrideForm: InstanceNotifOverride;
  setOverrideForm: Dispatch<SetStateAction<InstanceNotifOverride>>;
  overrideFetching: boolean;
  overrideSilentEvents: string[];
  onToggleOverrideSilent: (event: string) => void;
  overrideCustomWebhooks: boolean;
  setOverrideCustomWebhooks: Dispatch<SetStateAction<boolean>>;
  overrideTargets: WebhookTarget[];
  setOverrideTargets: Dispatch<SetStateAction<WebhookTarget[]>>;
  testingOverrideWebhookIdx: number | null;
  overrideWebhookTestResults: Record<number, WebhookTestResult>;
  onAddOverrideTarget: () => void;
  onRemoveOverrideTarget: (idx: number) => void;
  onUpdateOverrideTarget: <K extends keyof WebhookTarget>(
    idx: number,
    field: K,
    val: WebhookTarget[K],
  ) => void;
  onTestSingleOverrideWebhook: (idx: number) => void;
  onSaveOverride: () => void;
  onResetOverride: () => void;
  savePending: boolean;
  t: IntegrationsTranslateFn;
}

export const ServerOverrideSection = memo(function ServerOverrideSection({
  instances,
  form,
  overrideServerId,
  onSelectOverrideServer,
  selectedServerItem,
  hasOverride,
  setHasOverride,
  overrideForm,
  setOverrideForm,
  overrideFetching,
  overrideSilentEvents,
  onToggleOverrideSilent,
  overrideCustomWebhooks,
  setOverrideCustomWebhooks,
  overrideTargets,
  setOverrideTargets,
  testingOverrideWebhookIdx,
  overrideWebhookTestResults,
  onAddOverrideTarget,
  onRemoveOverrideTarget,
  onUpdateOverrideTarget,
  onTestSingleOverrideWebhook,
  onSaveOverride,
  onResetOverride,
  savePending,
  t,
}: ServerOverrideSectionProps) {
  return (
    <SettingsTable
      title={t('notif_server_override_title')}
      titleId="notifServerOverrideTitle"
      sectionId="notifServerOverrideSection"
    >
      <tr className="settings-table__row settings-table__row--override-header">
        <td colSpan={2} className="integrations-override-selector-cell">
          <div className="integrations-override-selector-bar">
            <div className="integrations-override-selector-info">
              <span className="integrations-override-selector-title">
                {t('notif_choose_server_override')}
              </span>
              <span className="integrations-override-selector-hint">
                {t('notif_choose_server_override_hint')}
              </span>
            </div>
            <div className="integrations-override-select-wrap">
              <select
                id="overrideServerSelect"
                className="input integrations-override-select"
                value={overrideServerId}
                onChange={(e) => onSelectOverrideServer(e.target.value)}
              >
                <option value="">{t('notif_select_server_placeholder')}</option>
                {instances.map((i) => (
                  <option key={i.id} value={String(i.id)}>
                    {i.name || i.id}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </td>
      </tr>

      {overrideServerId && (
        <tr className="settings-table__row">
          <td colSpan={2} style={{ padding: 0 }}>
            <div className="integrations-override-panel">
              <div className="integrations-override-header">
                <div className="integrations-override-server-identity">
                  <span className="integrations-override-server-title">
                    {selectedServerItem?.name || overrideServerId}
                  </span>
                  <span
                    className={`integrations-override-badge ${
                      hasOverride ? 'integrations-override-badge--custom' : ''
                    }`}
                  >
                    {hasOverride
                      ? t('notif_override_custom_badge')
                      : t('notif_override_global_badge')}
                  </span>
                </div>
                <FccSwitch
                  id="toggleHasOverride"
                  checked={hasOverride}
                  onChange={(val) => {
                    setHasOverride(val);
                    if (val && !overrideForm.enabled) {
                      setOverrideForm((p) => ({ ...p, enabled: true }));
                    }
                  }}
                  label={t('notif_enable_server_override')}
                />
              </div>

              {overrideFetching ? (
                <div
                  className="settings-table__footnote"
                  style={{ padding: '16px', textAlign: 'center' }}
                >
                  {t('tab_data_loading')}
                </div>
              ) : hasOverride ? (
                <div className="integrations-override-body">
                  <div className="integrations-override-top-bar">
                    <div className="integrations-override-active-control">
                      <FccSwitch
                        id="serverNotifEnabled"
                        checked={overrideForm.enabled !== false}
                        onChange={(val) =>
                          setOverrideForm((p) => ({ ...p, enabled: val }))
                        }
                        label={t('notif_server_active_label')}
                      />
                      <span className="integrations-override-active-hint">
                        {t('notif_server_active_hint')}
                      </span>
                    </div>
                    <div className="integrations-override-chat-wrap">
                      <label
                        htmlFor="serverTelegramChatId"
                        className="integrations-override-chat-label"
                      >
                        {t('notif_telegram_chat_override')}
                      </label>
                      <input
                        id="serverTelegramChatId"
                        type="text"
                        className="input integrations-override-chat-input"
                        placeholder={form.telegram_chat_id || '-100123456789'}
                        value={overrideForm.telegram_chat_id ?? ''}
                        onChange={(e) =>
                          setOverrideForm((p) => ({
                            ...p,
                            telegram_chat_id: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="integrations-override-events-section">
                    <div className="integrations-override-events-header">
                      <span className="integrations-override-events-title">
                        {t('notif_server_events_title')}
                      </span>
                    </div>
                    <div className="integrations-override-events-grid">
                      {OVERRIDE_EVENT_ITEMS.map((item) => {
                        const isEnabled = resolveOverrideEventEnabled(
                          overrideForm[item.field],
                          form[item.field],
                        );
                        const isSilent = overrideSilentEvents.includes(
                          item.silentKey,
                        );
                        const labelNode = item.hasUpsThreshold ? (
                          <span className="integrations-ups-label-wrap">
                            <span>{t(item.labelKey)}</span>
                            <input
                              type="number"
                              min={10}
                              max={60}
                              step={1}
                              className="input integrations-ups-threshold-input"
                              value={
                                overrideForm.notif_low_ups_threshold ??
                                form.notif_low_ups_threshold ??
                                55
                              }
                              disabled={!isEnabled}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const num = Number(e.target.value);
                                setOverrideForm((p) => ({
                                  ...p,
                                  notif_low_ups_threshold: isNaN(num)
                                    ? 55
                                    : num,
                                }));
                              }}
                            />
                            <span className="integrations-ups-threshold-unit">
                              UPS
                            </span>
                          </span>
                        ) : (
                          t(item.labelKey)
                        );
                        const silentTitle = isSilent
                          ? t('notif_silent_toggle_off')
                          : t('notif_silent_toggle_on');

                        return (
                          <div
                            key={item.id}
                            className="integrations-event-card integrations-event-card--with-silent"
                          >
                            <FccSwitch
                              id={item.id}
                              checked={isEnabled}
                              onChange={(val) =>
                                setOverrideForm((p) => ({
                                  ...p,
                                  [item.field]: val,
                                }))
                              }
                              label={labelNode}
                            />
                            {isEnabled && (
                              <button
                                type="button"
                                className={`btn btn--compact integrations-silent-btn ${
                                  isSilent
                                    ? 'integrations-silent-btn--active'
                                    : ''
                                }`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleOverrideSilent(item.silentKey);
                                }}
                                title={silentTitle}
                                aria-label={silentTitle}
                              >
                                <AppIcon
                                  name={
                                    isSilent
                                      ? 'notifications_off'
                                      : 'notifications'
                                  }
                                  size={14}
                                />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="integrations-override-webhooks-section">
                    <div className="integrations-override-webhooks-header">
                      <div className="integrations-override-webhooks-header__left">
                        <span
                          className="integrations-override-events-title"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <AppIcon name="webhook" size={15} />
                          {t('notif_override_webhooks_title')}
                        </span>
                        <FccSwitch
                          id="toggleOverrideCustomWebhooks"
                          checked={overrideCustomWebhooks}
                          onChange={(val) => {
                            setOverrideCustomWebhooks(val);
                            if (val && overrideTargets.length === 0) {
                              setOverrideTargets([
                                { url: '', secret: '', enabled: true },
                              ]);
                            }
                          }}
                          label={
                            overrideCustomWebhooks
                              ? t('notif_override_webhooks_mode_custom')
                              : t('notif_override_webhooks_mode_inherit')
                          }
                        />
                      </div>
                      {overrideCustomWebhooks && (
                        <button
                          type="button"
                          className="btn btn--compact btn--with-icon"
                          onClick={onAddOverrideTarget}
                        >
                          <AppIcon name="add" size={14} />
                          {t('notif_webhook_add_btn')}
                        </button>
                      )}
                    </div>

                    {!overrideCustomWebhooks ? (
                      <div className="integrations-override-webhooks-inherited-note">
                        <AppIcon name="info" size={15} />
                        <span>
                          {t('notif_override_webhooks_inherited_hint')}
                        </span>
                      </div>
                    ) : (
                      <div className="integrations-webhooks-list">
                        {!overrideTargets.length ? (
                          <div
                            className="integrations-webhooks-empty"
                            style={{ padding: '16px' }}
                          >
                            <div
                              className="integrations-webhooks-empty__icon"
                              style={{ width: 36, height: 36 }}
                            >
                              <AppIcon name="webhook" size={20} />
                            </div>
                            <span className="integrations-webhooks-empty__text">
                              {t('notif_no_webhooks')}
                            </span>
                          </div>
                        ) : (
                          overrideTargets.map((tgt, idx) => {
                            const isEnabled = tgt.enabled !== false;
                            const isTesting = testingOverrideWebhookIdx === idx;
                            const result = overrideWebhookTestResults[idx];

                            return (
                              <div
                                key={idx}
                                className={`integrations-webhook-card ${
                                  !isEnabled
                                    ? 'integrations-webhook-card--disabled'
                                    : ''
                                }`}
                              >
                                <div className="integrations-webhook-card__toggle">
                                  <FccSwitch
                                    id={`ov_webhook_toggle_${idx}`}
                                    checked={isEnabled}
                                    onChange={(val) =>
                                      onUpdateOverrideTarget(
                                        idx,
                                        'enabled',
                                        val,
                                      )
                                    }
                                    title={t('notif_webhook_toggle_title')}
                                  />
                                </div>
                                <div className="integrations-webhook-card__endpoint">
                                  <div className="input-with-icon integrations-webhook-input-wrap">
                                    <AppIcon
                                      name="add_link"
                                      size={15}
                                      className="input-with-icon__icon"
                                    />
                                    <input
                                      type="url"
                                      className="input integrations-webhook-input"
                                      placeholder="https://discord.com/api/webhooks/... or https://monitoring.example.com/api"
                                      value={tgt.url}
                                      onChange={(e) =>
                                        onUpdateOverrideTarget(
                                          idx,
                                          'url',
                                          e.target.value,
                                        )
                                      }
                                    />
                                  </div>
                                </div>
                                <div className="integrations-webhook-card__secret">
                                  <input
                                    type="text"
                                    className="input integrations-webhook-input integrations-webhook-input--secret"
                                    placeholder={t(
                                      'notif_webhook_secret_placeholder',
                                    )}
                                    autoComplete="off"
                                    spellCheck={false}
                                    data-lpignore="true"
                                    data-1p-ignore="true"
                                    data-bwignore="true"
                                    data-fcc-non-credential="1"
                                    data-form-type="other"
                                    value={tgt.secret || ''}
                                    onChange={(e) =>
                                      onUpdateOverrideTarget(
                                        idx,
                                        'secret',
                                        e.target.value,
                                      )
                                    }
                                  />
                                </div>
                                <div className="integrations-webhook-card__actions">
                                  <button
                                    type="button"
                                    className="btn btn--compact btn--with-icon integrations-webhook-test-btn"
                                    onClick={() =>
                                      onTestSingleOverrideWebhook(idx)
                                    }
                                    disabled={!tgt.url.trim() || isTesting}
                                    title={t('notif_webhook_test_btn')}
                                  >
                                    <AppIcon
                                      name={isTesting ? 'refresh' : 'terminal'}
                                      size={14}
                                    />
                                    <span>
                                      {isTesting
                                        ? t('notif_webhook_testing')
                                        : t('notif_webhook_test_btn')}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn--danger btn--compact integrations-webhook-delete-btn"
                                    onClick={() => onRemoveOverrideTarget(idx)}
                                    title={t('notif_webhook_remove_btn')}
                                  >
                                    <AppIcon name="delete" size={15} />
                                  </button>
                                </div>
                                {result && (
                                  <div
                                    className={`integrations-webhook-card__result ${
                                      result.ok
                                        ? 'integrations-webhook-card__result--ok'
                                        : 'integrations-webhook-card__result--err'
                                    }`}
                                  >
                                    <AppIcon
                                      name={result.ok ? 'check' : 'warning'}
                                      size={14}
                                    />
                                    <span>{result.text}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>

                  <div className="integrations-override-actions">
                    <button
                      type="button"
                      className="btn btn--compact btn--with-icon"
                      onClick={onSaveOverride}
                      disabled={savePending}
                    >
                      <AppIcon name="save" size={16} />
                      {savePending
                        ? t('notif_saving')
                        : t('notif_save_server_btn')}
                    </button>
                    <button
                      type="button"
                      className="btn btn--danger btn--compact btn--with-icon"
                      onClick={onResetOverride}
                      disabled={savePending}
                    >
                      <AppIcon name="reset" size={16} />
                      {t('notif_reset_server_btn')}
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className="settings-table__footnote"
                  style={{ padding: '16px' }}
                >
                  {t('notif_server_using_global_note')}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </SettingsTable>
  );
});
