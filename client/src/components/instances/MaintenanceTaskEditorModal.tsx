import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import type {
  MaintenanceModsGameVersionPolicy,
  MaintenancePlayersOnlinePolicy,
  MaintenanceScheduleMode,
} from '../../types/maintenance';
import type { MaintenanceTaskEditorApi } from '../../hooks/useMaintenanceTaskEditor';

import type { AppIconName } from '../../lib/appIcons';

interface MaintenanceTaskEditorModalProps {
  editor: MaintenanceTaskEditorApi;
  t: (key: string, ...args: (string | number)[]) => string;
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

const PLAYERS_ONLINE_POLICIES: {
  value: MaintenancePlayersOnlinePolicy;
  labelKey: string;
}[] = [
  { value: 'skip', labelKey: 'maintenance_players_policy_skip' },
  { value: 'defer', labelKey: 'maintenance_players_policy_defer' },
];

const MODS_GAME_VERSION_POLICIES: {
  value: MaintenanceModsGameVersionPolicy;
  labelKey: string;
}[] = [
  { value: 'cancel', labelKey: 'maintenance_opt_mods_game_version_cancel' },
  { value: 'skip', labelKey: 'maintenance_opt_mods_game_version_skip' },
  { value: 'force', labelKey: 'maintenance_opt_mods_game_version_force' },
];

function EditorCardHeader({
  icon,
  title,
}: {
  icon: AppIconName;
  title: string;
}) {
  return (
    <div className="maintenance-editor-card__header">
      <AppIcon
        name={icon}
        size={16}
        className="maintenance-editor-card__header-icon"
      />
      <span className="maintenance-editor-card__title">{title}</span>
    </div>
  );
}

export function MaintenanceTaskEditorModal({
  editor,
  t,
}: MaintenanceTaskEditorModalProps) {
  const { form, scheduleDisabled, repeatDisabled } = editor;
  const hasUpdates = form.optMods || form.optFactorio;
  const restartImplied = hasUpdates && !form.optMaintenance;

  return (
    <ModalBackdrop
      open={editor.open}
      id="maintenanceTaskEditorBackdrop"
      onClose={editor.close}
    >
      <div
        className="fu-modal maintenance-task-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="maintEditorTitle"
      >
        <div
          className="fu-modal__header maintenance-task-editor-modal__header"
          id="maintEditorTitle"
        >
          <AppIcon
            name="maintenance"
            size={20}
            className="maintenance-task-editor-modal__header-icon"
          />
          <span className="maintenance-task-editor-modal__header-title">
            {t('maintenance_editor_title')}
          </span>
        </div>
        <div className="fu-modal__body maintenance-task-editor-modal__body">
          <input
            type="hidden"
            id="maintEditTaskId"
            value={form.taskId}
            readOnly
          />

          <section className="maintenance-editor-card maintenance-editor-card--servers">
            <EditorCardHeader
              icon="list"
              title={t('maintenance_editor_instance_label')}
            />
            <div className="maintenance-editor-card__body">
              <div className="maintenance-editor-top-row">
                <input
                  id="maintEditTaskName"
                  type="text"
                  className="input maintenance-editor-top-row__name"
                  maxLength={80}
                  value={form.taskName}
                  placeholder={t('maintenance_task_name_placeholder')}
                  aria-label={t('maintenance_task_name_label')}
                  onChange={(e) =>
                    editor.updateForm({ taskName: e.target.value })
                  }
                />
                <div className="maintenance-editor-instance-summary-row maintenance-editor-top-row__servers">
                  <div
                    id="maintEditInstanceSummary"
                    className="maintenance-editor-instance-summary"
                  >
                    {editor.instanceSummary}
                  </div>
                  <button
                    type="button"
                    className="btn btn--compact btn--with-icon"
                    id="btnMaintEditPickInstances"
                    onClick={editor.openPicker}
                  >
                    <AppIcon name="folder_open" size={16} />
                    {t('maintenance_editor_pick_instances_btn')}
                  </button>
                </div>
              </div>
            </div>
          </section>

          <div className="maintenance-task-editor-layout">
            <div className="maintenance-task-editor-layout__side">
              <section className="maintenance-editor-card maintenance-editor-card--actions">
                <EditorCardHeader
                  icon="settings"
                  title={t('maintenance_options_stopped')}
                />
                <div className="maintenance-editor-card__body maintenance-editor-card__body--options">
                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditOptRcon"
                      className="maintenance-editor-option__switch"
                      checked={form.optRcon}
                      onChange={(checked) =>
                        editor.updateForm({ optRcon: checked })
                      }
                      label={t('maintenance_action_type_rcon')}
                    />
                    {form.optRcon ? (
                      <label
                        className="maintenance-editor-field maintenance-editor-option__sub"
                        htmlFor="maintEditRconCommand"
                      >
                        <input
                          id="maintEditRconCommand"
                          type="text"
                          className="input"
                          value={form.rconCommand}
                          placeholder="/save"
                          aria-label={t('maintenance_rcon_command_label')}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) =>
                            editor.updateForm({ rconCommand: e.target.value })
                          }
                        />
                        <span className="maintenance-editor-field__hint">
                          {t('maintenance_rcon_command_hint')}
                        </span>
                      </label>
                    ) : null}
                  </div>

                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditOptFactorio"
                      className="maintenance-editor-option__switch"
                      checked={form.optFactorio}
                      onChange={(checked) =>
                        editor.updateForm({ optFactorio: checked })
                      }
                      label={t('maintenance_opt_update_factorio')}
                    />
                  </div>

                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditOptMods"
                      className="maintenance-editor-option__switch"
                      checked={form.optMods}
                      onChange={(checked) =>
                        editor.updateForm({ optMods: checked })
                      }
                      label={t('maintenance_opt_update_mods')}
                    />
                    {form.optMods && !form.optFactorio ? (
                      <label
                        className="maintenance-editor-field maintenance-editor-option__sub"
                        htmlFor="maintEditModsGameVersionPolicy"
                      >
                        <span className="maintenance-editor-field__label">
                          {t('maintenance_opt_mods_game_version_label')}
                        </span>
                        <select
                          id="maintEditModsGameVersionPolicy"
                          className="input"
                          value={form.optModsGameVersionPolicy}
                          onChange={(e) =>
                            editor.updateForm({
                              optModsGameVersionPolicy: e.target
                                .value as MaintenanceModsGameVersionPolicy,
                            })
                          }
                        >
                          {MODS_GAME_VERSION_POLICIES.map(
                            ({ value, labelKey }) => (
                              <option key={value} value={value}>
                                {t(labelKey)}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                    ) : null}
                  </div>

                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditOptRestart"
                      className="maintenance-editor-option__switch"
                      checked={restartImplied || form.optRestart}
                      disabled={restartImplied}
                      onChange={(checked) =>
                        editor.updateForm({ optRestart: checked })
                      }
                      label={t('maintenance_action_type_restart')}
                    />
                  </div>

                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditOptMaintenance"
                      className="maintenance-editor-option__switch"
                      checked={form.optMaintenance}
                      onChange={(checked) =>
                        editor.updateForm({ optMaintenance: checked })
                      }
                      label={t('maintenance_opt_stopped_mode')}
                    />
                    {form.optMaintenance ? (
                      <span className="maintenance-editor-option__hint">
                        {t('maintenance_opt_stopped_mode_hint')}
                      </span>
                    ) : null}
                  </div>

                  {hasUpdates ? (
                    <div className="maintenance-editor-option">
                      <FccSwitch
                        id="maintEditRestartOnlyIfUpdates"
                        className="maintenance-editor-option__switch"
                        checked={form.restartOnlyIfUpdates}
                        onChange={(checked) =>
                          editor.updateForm({
                            restartOnlyIfUpdates: checked,
                          })
                        }
                        label={t('maintenance_opt_restart_only_if_updates')}
                      />
                      <span className="maintenance-editor-option__hint">
                        {t('maintenance_opt_restart_only_if_updates_hint')}
                      </span>
                    </div>
                  ) : null}

                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditSkipIfPlayersOnline"
                      className="maintenance-editor-option__switch"
                      checked={form.skipIfPlayersOnline}
                      onChange={(checked) =>
                        editor.updateForm({ skipIfPlayersOnline: checked })
                      }
                      label={t('maintenance_opt_skip_if_players_online')}
                    />
                    {form.skipIfPlayersOnline ? (
                      <div className="maintenance-editor-option__sub">
                        <select
                          id="maintEditPlayersOnlinePolicy"
                          className="input"
                          aria-label={t('maintenance_players_policy_label')}
                          value={form.playersOnlinePolicy}
                          onChange={(e) =>
                            editor.updateForm({
                              playersOnlinePolicy: e.target
                                .value as MaintenancePlayersOnlinePolicy,
                            })
                          }
                        >
                          {PLAYERS_ONLINE_POLICIES.map(
                            ({ value, labelKey }) => (
                              <option key={value} value={value}>
                                {t(labelKey)}
                              </option>
                            ),
                          )}
                        </select>
                        {form.playersOnlinePolicy === 'defer' ? (
                          <div className="maintenance-editor-defer-grid">
                            <label
                              className="maintenance-editor-field"
                              htmlFor="maintEditDeferInterval"
                            >
                              <span className="maintenance-editor-field__label">
                                {t('maintenance_defer_interval_label')}
                              </span>
                              <input
                                id="maintEditDeferInterval"
                                type="number"
                                className="input"
                                min={1}
                                max={60}
                                value={form.deferIntervalMinutes}
                                onChange={(e) =>
                                  editor.updateForm({
                                    deferIntervalMinutes: Math.max(
                                      1,
                                      Math.min(
                                        60,
                                        Number.parseInt(e.target.value, 10) ||
                                          1,
                                      ),
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label
                              className="maintenance-editor-field"
                              htmlFor="maintEditDeferAttempts"
                            >
                              <span className="maintenance-editor-field__label">
                                {t('maintenance_defer_attempts_label')}
                              </span>
                              <input
                                id="maintEditDeferAttempts"
                                type="number"
                                className="input"
                                min={1}
                                max={144}
                                value={form.deferMaxAttempts}
                                onChange={(e) =>
                                  editor.updateForm({
                                    deferMaxAttempts: Math.max(
                                      1,
                                      Math.min(
                                        144,
                                        Number.parseInt(e.target.value, 10) ||
                                          1,
                                      ),
                                    ),
                                  })
                                }
                              />
                            </label>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </section>
            </div>

            <div className="maintenance-task-editor-layout__main">
              <section className="maintenance-editor-card maintenance-editor-card--schedule">
                <EditorCardHeader
                  icon="autostart"
                  title={t('maintenance_editor_section_schedule')}
                />
                <div className="maintenance-editor-card__body">
                  <div className="maintenance-editor-option">
                    <FccSwitch
                      id="maintEditManualOnly"
                      className="maintenance-editor-option__switch"
                      checked={form.manualOnly}
                      onChange={(checked) =>
                        editor.updateForm({ manualOnly: checked })
                      }
                      label={t('maintenance_opt_manual_only_cb')}
                    />
                    <span className="maintenance-editor-option__hint">
                      {t('maintenance_opt_manual_only_hint')}
                    </span>
                  </div>
                  {!scheduleDisabled ? (
                    <label
                      className="maintenance-editor-field"
                      htmlFor="maintEditScheduleMode"
                    >
                      <span className="maintenance-editor-field__label">
                        {t('maintenance_schedule_mode_label')}
                      </span>
                      <select
                        id="maintEditScheduleMode"
                        className="input"
                        value={form.scheduleMode}
                        onChange={(e) =>
                          editor.updateForm({
                            scheduleMode: e.target
                              .value as MaintenanceScheduleMode,
                          })
                        }
                      >
                        <option value="clock">
                          {t('maintenance_schedule_mode_clock')}
                        </option>
                        <option value="interval">
                          {t('maintenance_schedule_mode_interval')}
                        </option>
                      </select>
                    </label>
                  ) : null}

                  {!scheduleDisabled && form.scheduleMode === 'interval' ? (
                    <>
                      <label
                        className="maintenance-editor-field maintenance-editor-field--interval"
                        htmlFor="maintEditIntervalValue"
                      >
                        <span className="maintenance-editor-field__label">
                          {t('maintenance_interval_label')}
                        </span>
                        <div className="maintenance-editor-interval-inputs">
                          <input
                            type="number"
                            id="maintEditIntervalValue"
                            className="input"
                            min={form.intervalUnit === 'hours' ? 1 : 5}
                            max={form.intervalUnit === 'hours' ? 168 : 10080}
                            value={form.intervalValue}
                            onChange={(e) =>
                              editor.updateForm({
                                intervalValue: Math.max(
                                  1,
                                  Number.parseInt(e.target.value, 10) || 1,
                                ),
                              })
                            }
                          />
                          <select
                            id="maintEditIntervalUnit"
                            className="input"
                            aria-label={t('maintenance_interval_label')}
                            value={form.intervalUnit}
                            onChange={(e) =>
                              editor.updateForm({
                                intervalUnit: e.target.value as
                                  | 'minutes'
                                  | 'hours',
                              })
                            }
                          >
                            <option value="minutes">
                              {t('maintenance_interval_unit_minutes')}
                            </option>
                            <option value="hours">
                              {t('maintenance_interval_unit_hours')}
                            </option>
                          </select>
                        </div>
                      </label>
                      <div
                        className="maintenance-editor-next"
                        aria-live="polite"
                      >
                        <span className="maintenance-editor-next__label">
                          {t('maintenance_editor_next_event')}
                        </span>
                        <span
                          id="maintEditNextPreview"
                          className="maintenance-editor-next__value"
                        >
                          {editor.nextPreview}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="maintenance-editor-time-row">
                        <label
                          className="maintenance-editor-field maintenance-editor-field--time"
                          htmlFor="maintEditTime"
                        >
                          <span className="maintenance-editor-field__label">
                            {t('maintenance_time_label')}
                          </span>
                          <input
                            type="time"
                            id="maintEditTime"
                            className="input input--narrow"
                            step={60}
                            disabled={scheduleDisabled}
                            value={form.timeHhmm}
                            onChange={(e) =>
                              editor.updateForm({ timeHhmm: e.target.value })
                            }
                          />
                          {!scheduleDisabled ? (
                            <span className="maintenance-editor-field__hint">
                              {t('maintenance_time_local_hint')}
                            </span>
                          ) : null}
                        </label>
                        <div
                          className="maintenance-editor-next"
                          aria-live="polite"
                        >
                          <span className="maintenance-editor-next__label">
                            {t('maintenance_editor_next_event')}
                          </span>
                          <span
                            id="maintEditNextPreview"
                            className="maintenance-editor-next__value"
                          >
                            {editor.nextPreview}
                          </span>
                        </div>
                      </div>
                      <div className="maintenance-editor-weekdays">
                        <span className="maintenance-editor-weekdays__label">
                          {t('maintenance_weekdays_label')}
                        </span>
                        <div className="maintenance-editor-weekdays__grid">
                          {WEEKDAYS.map((wd) => (
                            <label
                              key={wd}
                              className="maintenance-editor-weekday"
                            >
                              <input
                                type="checkbox"
                                id={'maintWd' + wd}
                                checked={form.weekdays.includes(wd)}
                                disabled={scheduleDisabled}
                                onChange={(e) =>
                                  editor.toggleWeekday(wd, e.target.checked)
                                }
                              />
                              <span>{t('maintenance_wd_' + wd)}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                      <div className="maintenance-editor-option">
                        <FccSwitch
                          id="maintEditRepeatWeekly"
                          className="maintenance-editor-option__switch"
                          checked={form.repeatWeekly}
                          disabled={repeatDisabled}
                          onChange={(checked) =>
                            editor.updateForm({ repeatWeekly: checked })
                          }
                          label={t('maintenance_repeat_weekly_cb')}
                        />
                        <span className="maintenance-editor-option__hint">
                          {t('maintenance_repeat_once_hint')}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
        <div className="fu-modal__footer maintenance-task-editor-modal__footer">
          <CancelButton
            id="btnMaintEditorClose"
            onClick={editor.close}
            disabled={editor.saving}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            id="btnMaintEditorSave"
            disabled={editor.saving}
            onClick={() => void editor.save()}
          >
            <AppIcon name="save" size={16} />
            {t('save_btn')}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
