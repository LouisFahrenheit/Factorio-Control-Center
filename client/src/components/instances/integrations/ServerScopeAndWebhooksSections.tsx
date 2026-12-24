import { memo, type Dispatch, type SetStateAction } from 'react';
import { AppIcon } from '../../AppIcon';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import { SettingsTable } from './IntegrationsTablePrimitives';
import type {
  GlobalNotifConfig,
  IntegrationsTranslateFn,
  WebhookTarget,
  WebhookTestResult,
} from './integrationsTypes';

export interface ServerScopeSectionProps {
  form: GlobalNotifConfig;
  setForm: Dispatch<SetStateAction<GlobalNotifConfig>>;
  instances: InstanceItem[];
  selectedInstanceIds: string[];
  onToggleSelectedServer: (id: string) => void;
  onSelectAllServers: () => void;
  onDeselectAllServers: () => void;
  t: IntegrationsTranslateFn;
}

export const ServerScopeSection = memo(function ServerScopeSection({
  form,
  setForm,
  instances,
  selectedInstanceIds,
  onToggleSelectedServer,
  onSelectAllServers,
  onDeselectAllServers,
  t,
}: ServerScopeSectionProps) {
  return (
    <SettingsTable
      title={t('notif_servers_scope_title')}
      titleId="notifServersScopeTitle"
      sectionId="notifServersScopeSection"
    >
      <tr className="settings-table__row settings-table__row--scope-header">
        <td colSpan={2} className="integrations-scope-cell">
          <div className="integrations-scope-bar">
            <div className="integrations-scope-info">
              <span className="integrations-scope-hint">
                {t('notif_instances_mode_hint')}
              </span>
            </div>
            <div className="integrations-scope-segmented">
              <button
                type="button"
                className={`integrations-scope-btn ${
                  form.notif_instances_mode === 'all'
                    ? 'integrations-scope-btn--active'
                    : ''
                }`}
                onClick={() =>
                  setForm((p) => ({ ...p, notif_instances_mode: 'all' }))
                }
              >
                <AppIcon name="list" size={15} />
                {t('notif_instances_mode_all')}
              </button>
              <button
                type="button"
                className={`integrations-scope-btn ${
                  form.notif_instances_mode === 'selected'
                    ? 'integrations-scope-btn--active'
                    : ''
                }`}
                onClick={() =>
                  setForm((p) => ({
                    ...p,
                    notif_instances_mode: 'selected',
                  }))
                }
              >
                <AppIcon name="settings" size={15} />
                {t('notif_instances_mode_selected')}
              </button>
            </div>
          </div>
        </td>
      </tr>

      {form.notif_instances_mode === 'selected' && (
        <tr className="settings-table__row">
          <td colSpan={2} style={{ padding: 0 }}>
            <div className="integrations-server-selection-bar">
              <span className="integrations-server-selection-title">
                {t('notif_select_servers_prompt')}
              </span>
              <div className="integrations-server-selection-actions">
                <button
                  type="button"
                  className="btn btn--small btn--compact btn--secondary btn--with-icon"
                  onClick={onSelectAllServers}
                >
                  <AppIcon name="select_check_box" size={14} />
                  {t('notif_select_all')}
                </button>
                <button
                  type="button"
                  className="btn btn--small btn--compact btn--secondary btn--with-icon"
                  onClick={onDeselectAllServers}
                >
                  <AppIcon name="close" size={14} />
                  {t('notif_deselect_all')}
                </button>
              </div>
            </div>

            {!instances.length ? (
              <div
                className="settings-table__footnote"
                style={{ padding: '16px', textAlign: 'center' }}
              >
                {t('instances_empty_title')}
              </div>
            ) : (
              <div className="integrations-server-grid">
                {instances.map((srv) => {
                  const idStr = String(srv.id);
                  const isChecked = selectedInstanceIds.includes(idStr);
                  const isRunning = srv.status === 'running';
                  return (
                    <div
                      key={idStr}
                      className={`integrations-server-card ${
                        isChecked ? 'integrations-server-card--active' : ''
                      }`}
                      onClick={() => onToggleSelectedServer(idStr)}
                    >
                      <div
                        className="integrations-server-card__switch"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <FccSwitch
                          id={`srv_chk_${idStr}`}
                          checked={isChecked}
                          onChange={() => onToggleSelectedServer(idStr)}
                          label=""
                        />
                      </div>
                      <span
                        className="integrations-server-card__name"
                        title={srv.name || idStr}
                      >
                        {srv.name || idStr}
                      </span>
                      <span
                        className={`integrations-srv-status-chip ${
                          isRunning
                            ? 'integrations-srv-status-chip--running'
                            : 'integrations-srv-status-chip--stopped'
                        }`}
                      >
                        {isRunning
                          ? t('notif_server_running')
                          : t('notif_server_stopped')}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </td>
        </tr>
      )}
    </SettingsTable>
  );
});

export interface CustomWebhooksSectionProps {
  targets: WebhookTarget[];
  testingWebhookIdx: number | null;
  webhookTestResults: Record<number, WebhookTestResult>;
  onAddTarget: () => void;
  onRemoveTarget: (idx: number) => void;
  onUpdateTarget: <K extends keyof WebhookTarget>(
    idx: number,
    field: K,
    val: WebhookTarget[K],
  ) => void;
  onTestSingleWebhook: (idx: number) => void;
  t: IntegrationsTranslateFn;
}

export const CustomWebhooksSection = memo(function CustomWebhooksSection({
  targets,
  testingWebhookIdx,
  webhookTestResults,
  onAddTarget,
  onRemoveTarget,
  onUpdateTarget,
  onTestSingleWebhook,
  t,
}: CustomWebhooksSectionProps) {
  return (
    <SettingsTable
      title={t('notif_custom_webhooks_title')}
      titleId="notifCustomWebhooksTitle"
      sectionId="notifCustomWebhooksSection"
      icon="webhook"
      titleMeta={
        <button
          type="button"
          className="btn btn--compact btn--with-icon"
          onClick={onAddTarget}
        >
          <AppIcon name="add" size={14} />
          {t('notif_webhook_add_btn')}
        </button>
      }
    >
      <tr className="settings-table__row">
        <td colSpan={2} style={{ padding: 0 }}>
          <div className="integrations-webhooks-container">
            <div className="integrations-webhooks-hint-bar">
              <AppIcon
                name="info"
                size={15}
                className="integrations-webhooks-hint-icon"
              />
              <span className="integrations-webhooks-hint-text">
                <code>HTTP POST</code> {t('integrations_webhook_payload_hint')}
              </span>
            </div>

            {!targets.length ? (
              <div className="integrations-webhooks-empty">
                <div className="integrations-webhooks-empty__icon">
                  <AppIcon name="webhook" size={24} />
                </div>
                <span className="integrations-webhooks-empty__text">
                  {t('notif_no_webhooks')}
                </span>
              </div>
            ) : (
              <div className="integrations-webhooks-list">
                {targets.map((tgt, idx) => {
                  const isEnabled = tgt.enabled !== false;
                  const isTesting = testingWebhookIdx === idx;
                  const result = webhookTestResults[idx];

                  return (
                    <div
                      key={idx}
                      className={`integrations-webhook-card ${
                        !isEnabled ? 'integrations-webhook-card--disabled' : ''
                      }`}
                    >
                      <div className="integrations-webhook-card__toggle">
                        <FccSwitch
                          id={`webhook_toggle_${idx}`}
                          checked={isEnabled}
                          onChange={(val) =>
                            onUpdateTarget(idx, 'enabled', val)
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
                              onUpdateTarget(idx, 'url', e.target.value)
                            }
                          />
                        </div>
                      </div>
                      <div className="integrations-webhook-card__secret">
                        <input
                          type="text"
                          className="input integrations-webhook-input integrations-webhook-input--secret"
                          placeholder={t('notif_webhook_secret_placeholder')}
                          autoComplete="off"
                          spellCheck={false}
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-bwignore="true"
                          data-fcc-non-credential="1"
                          data-form-type="other"
                          value={tgt.secret || ''}
                          onChange={(e) =>
                            onUpdateTarget(idx, 'secret', e.target.value)
                          }
                        />
                      </div>
                      <div className="integrations-webhook-card__actions">
                        <button
                          type="button"
                          className="btn btn--compact btn--with-icon integrations-webhook-test-btn"
                          onClick={() => onTestSingleWebhook(idx)}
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
                          onClick={() => onRemoveTarget(idx)}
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
                            name={result.ok ? 'check' : 'close'}
                            size={13}
                          />
                          <span>{result.text}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </td>
      </tr>
    </SettingsTable>
  );
});
