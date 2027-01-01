import { useState, useEffect } from 'react';
import { Modal } from '@mantine/core';
import { CancelButton } from '../../CancelButton';
import {
  IconClock,
  IconDeviceFloppy,
  IconArchive,
  IconCalendar,
  IconDatabase,
  IconCheck,
  IconChevronDown,
  IconX,
} from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import type { PublicStorageTargetOption } from '../../../types/cloudBackup';
import type {
  ModBackupMode,
  ServerBackupPolicy,
  ServerBackupPolicyPayload,
  ServerBackupScheduleType,
  ServerBackupTargetMode,
  SourceSaveMode,
} from '../../../types/serverBackup';
import { CloudStorageSelector } from './CloudReplicaBadges';

const WEEKDAY_KEYS = [
  'maintenance_wd_0',
  'maintenance_wd_1',
  'maintenance_wd_2',
  'maintenance_wd_3',
  'maintenance_wd_4',
  'maintenance_wd_5',
  'maintenance_wd_6',
] as const;

interface ServerBackupPolicyModalProps {
  opened: boolean;
  editing: ServerBackupPolicy | null;
  isAdminUser: boolean;
  instances: InstanceItem[];
  storageOptions?: PublicStorageTargetOption[];
  saving: boolean;
  onClose: () => void;
  onSave: (
    payload: ServerBackupPolicyPayload,
    editId?: string | null,
  ) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupPolicyModal({
  opened,
  editing,
  isAdminUser,
  instances,
  storageOptions = [],
  saving,
  onClose,
  onSave,
  t,
}: ServerBackupPolicyModalProps) {
  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [targetMode, setTargetMode] = useState<ServerBackupTargetMode>(
    isAdminUser ? 'all' : 'selected',
  );
  const [instanceIds, setInstanceIds] = useState<string[]>([]);
  const [excludeInstanceIds, setExcludeInstanceIds] = useState<string[]>([]);

  const [includeSave, setIncludeSave] = useState(true);
  const [includeModConfig, setIncludeModConfig] = useState(true);
  const [modBackupMode, setModBackupMode] =
    useState<ModBackupMode>('config_only');
  const [includeServerConfig, setIncludeServerConfig] = useState(true);
  const [panelIncludeMetrics, setPanelIncludeMetrics] = useState(false);
  const [panelIncludeLogs, setPanelIncludeLogs] = useState(false);

  const [scheduleType, setScheduleType] =
    useState<ServerBackupScheduleType>('interval');
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [timeHhmm, setTimeHhmm] = useState('04:00');
  const [weekdays, setWeekdays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [timezone, setTimezone] = useState('');

  const [triggerOnServerStop, setTriggerOnServerStop] = useState(true);
  const [triggerBeforeMaintenance, setTriggerBeforeMaintenance] =
    useState(true);
  const [onlyWhenRunning, setOnlyWhenRunning] = useState(false);
  const [sourceSaveMode, setSourceSaveMode] =
    useState<SourceSaveMode>('active_or_latest');
  const [snapshotConfigsWhenSaveUnchanged, setSnapshotConfigs] = useState(true);

  const [maxCount, setMaxCount] = useState('15');
  const [maxAgeDays, setMaxAgeDays] = useState('');
  const [maxSizeMb, setMaxSizeMb] = useState('');
  const [storageTargetIds, setStorageTargetIds] = useState<string[]>([]);
  const [showExclusions, setShowExclusions] = useState(false);

  useEffect(() => {
    if (!opened) return;
    if (editing) {
      setName(editing.name);
      setEnabled(editing.enabled);
      setTargetMode(isAdminUser ? editing.targetMode : 'selected');
      setInstanceIds(editing.instanceIds.filter((id) => id !== '*'));
      setExcludeInstanceIds(editing.excludeInstanceIds || []);
      setShowExclusions((editing.excludeInstanceIds?.length ?? 0) > 0);
      setIncludeSave(editing.includeSave);
      setIncludeModConfig(editing.includeModConfig);
      setModBackupMode(
        editing.modBackupMode === 'full_folder' ? 'full_folder' : 'config_only',
      );
      setIncludeServerConfig(editing.includeServerConfig);
      setPanelIncludeMetrics(Boolean(editing.panelIncludeMetrics));
      setPanelIncludeLogs(Boolean(editing.panelIncludeLogs));
      setScheduleType(editing.scheduleType);
      setIntervalMinutes(String(editing.intervalMinutes || 60));
      setTimeHhmm(editing.timeHhmm || '04:00');
      setWeekdays(
        editing.weekdays?.length ? editing.weekdays : [0, 1, 2, 3, 4, 5, 6],
      );
      setTimezone(editing.timezone || '');
      setTriggerOnServerStop(editing.triggerOnServerStop);
      setTriggerBeforeMaintenance(editing.triggerBeforeMaintenance);
      setOnlyWhenRunning(editing.onlyWhenRunning);
      setSourceSaveMode(editing.sourceSaveMode);
      setSnapshotConfigs(editing.snapshotConfigsWhenSaveUnchanged);
      setMaxCount(String(editing.maxCountPerServer ?? 15));
      setMaxAgeDays(
        editing.maxAgeDays !== null ? String(editing.maxAgeDays) : '',
      );
      setMaxSizeMb(
        editing.maxTotalSizeMbPerServer !== null
          ? String(editing.maxTotalSizeMbPerServer)
          : '',
      );
      setStorageTargetIds(editing.storageTargetIds ?? []);
    } else {
      setName('');
      setEnabled(true);
      setTargetMode(isAdminUser ? 'all' : 'selected');
      setInstanceIds(
        !isAdminUser && instances.length > 0
          ? [String(instances[0].id || '')]
          : [],
      );
      setExcludeInstanceIds([]);
      setShowExclusions(false);
      setIncludeSave(true);
      setIncludeModConfig(true);
      setModBackupMode('config_only');
      setIncludeServerConfig(true);
      setPanelIncludeMetrics(false);
      setPanelIncludeLogs(false);
      setScheduleType('interval');
      setIntervalMinutes('60');
      setTimeHhmm('04:00');
      setWeekdays([0, 1, 2, 3, 4, 5, 6]);
      setTimezone('');
      setTriggerOnServerStop(true);
      setTriggerBeforeMaintenance(true);
      setOnlyWhenRunning(false);
      setSourceSaveMode('active_or_latest');
      setSnapshotConfigs(true);
      setMaxCount('15');
      setMaxAgeDays('');
      setMaxSizeMb('');
      setStorageTargetIds([]);
    }
  }, [opened, editing, isAdminUser, instances]);

  const handleTargetModeChange = (nextMode: ServerBackupTargetMode) => {
    setTargetMode(nextMode);
    if (nextMode === 'panel') {
      if (scheduleType === 'events_only') setScheduleType('interval');
      if (!editing && intervalMinutes === '60') setIntervalMinutes('1440');
      if (!editing && maxCount === '15') setMaxCount('7');
    } else if (!editing && targetMode === 'panel') {
      if (intervalMinutes === '1440') setIntervalMinutes('60');
      if (maxCount === '7') setMaxCount('15');
    }
  };

  const toggleIdInList = (
    list: string[],
    setter: (next: string[]) => void,
    id: string,
  ) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => {
      if (prev.includes(day)) {
        return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const isPanel = targetMode === 'panel';
  const hasSection =
    isPanel || includeSave || includeModConfig || includeServerConfig;
  const targetValid =
    targetMode === 'all' ||
    targetMode === 'panel' ||
    (targetMode === 'selected' && instanceIds.length > 0);
  const canSubmit =
    !saving && Boolean(name.trim()) && hasSection && targetValid;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const parsedAge = parseInt(maxAgeDays, 10);
    const parsedSize = parseInt(maxSizeMb, 10);
    const parsedCount = parseInt(maxCount, 10);

    const effectiveMode: ServerBackupTargetMode = isAdminUser
      ? targetMode
      : 'selected';

    const ok = await onSave(
      {
        name: name.trim(),
        enabled,
        targetMode: effectiveMode,
        instanceIds:
          effectiveMode === 'all'
            ? ['*']
            : effectiveMode === 'panel'
              ? []
              : instanceIds,
        excludeInstanceIds: effectiveMode === 'all' ? excludeInstanceIds : [],
        includeSave: effectiveMode === 'panel' ? false : includeSave,
        includeModConfig: effectiveMode === 'panel' ? false : includeModConfig,
        modBackupMode:
          effectiveMode === 'panel' || !includeModConfig
            ? 'config_only'
            : modBackupMode,
        includeServerConfig:
          effectiveMode === 'panel' ? false : includeServerConfig,
        panelIncludeMetrics:
          effectiveMode === 'panel' ? panelIncludeMetrics : false,
        panelIncludeLogs: effectiveMode === 'panel' ? panelIncludeLogs : false,
        scheduleType:
          effectiveMode === 'panel' && scheduleType === 'events_only'
            ? 'interval'
            : scheduleType,
        intervalMinutes: Math.max(5, parseInt(intervalMinutes, 10) || 60),
        timeHhmm: timeHhmm || '04:00',
        weekdays,
        timezone: timezone.trim() || null,
        triggerOnServerStop:
          effectiveMode === 'panel' ? false : triggerOnServerStop,
        triggerBeforeMaintenance:
          effectiveMode === 'panel' ? false : triggerBeforeMaintenance,
        onlyWhenRunning: effectiveMode === 'panel' ? false : onlyWhenRunning,
        sourceSaveMode,
        skipIfUnchanged: effectiveMode !== 'panel',
        snapshotConfigsWhenSaveUnchanged:
          effectiveMode === 'panel' ? false : snapshotConfigsWhenSaveUnchanged,
        maxCountPerServer: Number.isFinite(parsedCount)
          ? Math.max(0, parsedCount)
          : isPanel
            ? 5
            : 15,
        maxAgeDays:
          Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge : null,
        maxTotalSizeMbPerServer:
          Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null,
        storageTargetIds,
      },
      editing?.id ?? null,
    );
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      size={1060}
      withCloseButton={false}
      closeOnClickOutside={false}
      title={
        <span className="backup-modal-title">
          <IconClock size={21} className="backup-modal-title__icon" />
          <span>
            {editing
              ? t('srv_backup_policy_edit_title')
              : t('srv_backup_policy_create_title')}
          </span>
        </span>
      }
      classNames={{
        content: 'fcc-modal srv-bkp-policy-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
        close: 'backup-modal__close',
      }}
    >
      <div className="srv-bkp-modal-shell">
        <div className="srv-bkp-modal-scroll">
          {/* Верхняя горизонтальная полоса: Название + Цель + Активность */}
          <div className="srv-bkp-policy-top">
            <div className="srv-bkp-field">
              <span className="srv-bkp-field__label">
                {t('srv_backup_policy_name_label')}
              </span>
              <input
                type="text"
                className="input"
                style={{ width: '100%' }}
                maxLength={100}
                placeholder={t('srv_backup_policy_name_placeholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="srv-bkp-field">
              <span className="srv-bkp-field__label">
                {t('srv_backup_policy_scope_title')}
              </span>
              {isAdminUser ? (
                <select
                  className="access-users-bar__select"
                  style={{ width: '100%', height: 38 }}
                  value={targetMode}
                  onChange={(e) =>
                    handleTargetModeChange(
                      e.target.value as ServerBackupTargetMode,
                    )
                  }
                >
                  <option value="all">{t('srv_backup_scope_all')}</option>
                  <option value="selected">
                    {t('srv_backup_scope_selected')}
                  </option>
                  <option value="panel">{t('srv_backup_scope_panel')}</option>
                </select>
              ) : (
                <div
                  className="srv-bkp-active-pill"
                  style={{ cursor: 'default' }}
                >
                  <span style={{ fontSize: '0.86rem' }}>
                    {t('srv_backup_scope_selected')}
                  </span>
                </div>
              )}
            </div>

            <div
              className={`srv-bkp-active-pill ${enabled ? 'srv-bkp-active-pill--on' : ''}`}
              onClick={() => setEnabled(!enabled)}
            >
              <span style={{ fontSize: '0.86rem', fontWeight: 600 }}>
                {t('srv_backup_policy_active_label')}
              </span>
              <div onClick={(e) => e.stopPropagation()}>
                <FccSwitch
                  id="policyEnabledSwitch"
                  checked={enabled}
                  onChange={setEnabled}
                />
              </div>
            </div>
          </div>

          {/* Блок выбора или исключения серверов */}
          {targetMode === 'all' && instances.length > 0 && (
            <div className="srv-bkp-targets-card srv-bkp-targets-card--compact">
              <div
                className="srv-bkp-targets-card__head srv-bkp-targets-card__head--clickable"
                role="button"
                tabIndex={0}
                aria-expanded={showExclusions}
                onClick={() => setShowExclusions((prev) => !prev)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setShowExclusions((prev) => !prev);
                  }
                }}
              >
                <div className="srv-bkp-targets-card__titles">
                  <span className="srv-bkp-card__title">
                    {t('srv_backup_exclude_servers_title')}
                  </span>
                  {excludeInstanceIds.length > 0 && (
                    <span className="cloud-bkp-pill cloud-bkp-pill--failed">
                      {excludeInstanceIds.length}
                    </span>
                  )}
                  <span className="srv-bkp-targets-card__hint">
                    {t('srv_backup_exclude_servers_hint')}
                  </span>
                </div>
                <div
                  className="srv-bkp-targets-card__controls"
                  onClick={(e) => e.stopPropagation()}
                >
                  {excludeInstanceIds.length > 0 && (
                    <button
                      type="button"
                      className="btn cloud-bkp-card-btn"
                      onClick={() => setExcludeInstanceIds([])}
                    >
                      {t('srv_backup_deselect_all')}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`srv-bkp-collapse-btn ${showExclusions ? 'srv-bkp-collapse-btn--open' : ''}`}
                    aria-label={t('srv_backup_exclude_servers_title')}
                    onClick={() => setShowExclusions((prev) => !prev)}
                  >
                    <IconChevronDown size={16} />
                  </button>
                </div>
              </div>
              {showExclusions && (
                <div className="srv-bkp-server-grid">
                  {instances.map((inst) => {
                    const iid = String(inst.id || '');
                    const excluded = excludeInstanceIds.includes(iid);
                    return (
                      <button
                        key={iid}
                        type="button"
                        className={`srv-bkp-server-item ${excluded ? 'srv-bkp-server-item--excluded' : ''}`}
                        onClick={() =>
                          toggleIdInList(
                            excludeInstanceIds,
                            setExcludeInstanceIds,
                            iid,
                          )
                        }
                      >
                        {excluded && (
                          <IconX
                            size={14}
                            className="srv-bkp-server-item__icon"
                          />
                        )}
                        <span className="srv-bkp-server-item__name">
                          {inst.name || iid}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {targetMode === 'selected' && instances.length > 0 && (
            <div className="srv-bkp-targets-card">
              <div className="srv-bkp-targets-card__head">
                <span className="srv-bkp-card__title">
                  {t('srv_backup_servers_select_label')} ({instanceIds.length}/
                  {instances.length})
                </span>
                {instances.length > 1 && (
                  <button
                    type="button"
                    className="btn btn--compact btn--secondary"
                    onClick={() =>
                      setInstanceIds(
                        instanceIds.length === instances.length
                          ? []
                          : instances
                              .map((x) => String(x.id || ''))
                              .filter(Boolean),
                      )
                    }
                  >
                    {instanceIds.length === instances.length
                      ? t('srv_backup_deselect_all')
                      : t('srv_backup_select_all')}
                  </button>
                )}
              </div>
              <div className="srv-bkp-server-grid">
                {instances.map((inst) => {
                  const iid = String(inst.id || '');
                  const selected = instanceIds.includes(iid);
                  return (
                    <button
                      key={iid}
                      type="button"
                      className={`srv-bkp-server-item ${selected ? 'srv-bkp-server-item--selected' : ''}`}
                      onClick={() =>
                        toggleIdInList(instanceIds, setInstanceIds, iid)
                      }
                    >
                      {selected && (
                        <IconCheck
                          size={15}
                          className="srv-bkp-server-item__icon"
                        />
                      )}
                      <span className="srv-bkp-server-item__name">
                        {inst.name || iid}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Двухколоночная сетка настроек */}
          <div className="srv-bkp-grid-2col">
            {/* ЛЕВАЯ КОЛОНКА: Состав + Расписание */}
            <div className="srv-bkp-col">
              <div className="srv-bkp-card">
                <div className="srv-bkp-card__head">
                  <span className="srv-bkp-card__title">
                    {t('srv_backup_sections_title')}
                  </span>
                </div>

                {isPanel ? (
                  <div className="srv-bkp-switches-list">
                    <div style={{ fontSize: '0.8rem', opacity: 0.78 }}>
                      {t('srv_backup_scope_panel_desc')}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {[
                        t('backup_included_db'),
                        t('backup_included_env'),
                        t('backup_included_tls'),
                        t('backup_included_presets'),
                      ].map((label) => (
                        <span key={label} className="cloud-bkp-pill">
                          <IconCheck size={12} />
                          <span>{label}</span>
                        </span>
                      ))}
                    </div>
                    <div className="srv-bkp-subgrid-2">
                      <FccSwitch
                        id="polPanelMetrics"
                        checked={panelIncludeMetrics}
                        onChange={setPanelIncludeMetrics}
                        label={t('backup_opt_include_metrics')}
                      />
                      <FccSwitch
                        id="polPanelLogs"
                        checked={panelIncludeLogs}
                        onChange={setPanelIncludeLogs}
                        label={t('backup_opt_include_logs')}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="srv-bkp-switches-grid-2">
                    <FccSwitch
                      id="polSecSave"
                      checked={includeSave}
                      onChange={setIncludeSave}
                      label={t('srv_backup_sec_save')}
                    />
                    <FccSwitch
                      id="polSecSrv"
                      checked={includeServerConfig}
                      onChange={setIncludeServerConfig}
                      label={t('srv_backup_sec_server')}
                    />
                    <FccSwitch
                      id="polSecMods"
                      checked={
                        includeModConfig && modBackupMode === 'config_only'
                      }
                      onChange={(checked) => {
                        if (checked) {
                          setIncludeModConfig(true);
                          setModBackupMode('config_only');
                        } else {
                          setIncludeModConfig(false);
                        }
                      }}
                      label={t('srv_backup_sec_mods')}
                    />
                    <FccSwitch
                      id="polSecModsFull"
                      checked={
                        includeModConfig && modBackupMode === 'full_folder'
                      }
                      onChange={(checked) => {
                        if (checked) {
                          setIncludeModConfig(true);
                          setModBackupMode('full_folder');
                        } else {
                          setIncludeModConfig(false);
                        }
                      }}
                      label={t('srv_backup_sec_mods_full')}
                    />
                  </div>
                )}
              </div>

              <div className="srv-bkp-card">
                <div className="srv-bkp-card__head">
                  <span className="srv-bkp-card__title">
                    {t('backup_schedule_section_title')}
                  </span>
                  <select
                    className="access-users-bar__select"
                    value={scheduleType}
                    onChange={(e) =>
                      setScheduleType(
                        e.target.value as ServerBackupScheduleType,
                      )
                    }
                  >
                    <option value="interval">
                      {t('srv_backup_sched_interval')}
                    </option>
                    <option value="daily_schedule">
                      {t('srv_backup_sched_daily')}
                    </option>
                    {!isPanel && (
                      <option value="events_only">
                        {t('srv_backup_sched_events_only')}
                      </option>
                    )}
                  </select>
                </div>

                {scheduleType === 'interval' && (
                  <div className="srv-bkp-inline-interval">
                    <IconCalendar size={16} style={{ opacity: 0.75 }} />
                    <span style={{ fontSize: '0.86rem' }}>
                      {t('srv_backup_interval_minutes_label')}
                    </span>
                    <input
                      type="number"
                      className="input"
                      min={5}
                      max={10080}
                      value={intervalMinutes}
                      onChange={(e) => setIntervalMinutes(e.target.value)}
                    />
                    <span style={{ fontSize: '0.84rem', opacity: 0.78 }}>
                      {t('srv_backup_minutes_unit')}
                    </span>
                  </div>
                )}

                {scheduleType === 'daily_schedule' && (
                  <div className="srv-bkp-switches-list">
                    <div className="srv-bkp-daily-row">
                      <div className="srv-bkp-field">
                        <span className="srv-bkp-daily-label">
                          {t('srv_backup_time_hhmm_label')}
                        </span>
                        <input
                          type="time"
                          step={60}
                          className="input"
                          style={{ width: '100%' }}
                          value={timeHhmm}
                          onChange={(e) => setTimeHhmm(e.target.value)}
                        />
                      </div>
                      <div className="srv-bkp-field">
                        <span className="srv-bkp-daily-label">
                          {t('srv_backup_timezone_label')}
                        </span>
                        <input
                          type="text"
                          className="input"
                          style={{ width: '100%' }}
                          placeholder="UTC"
                          value={timezone}
                          onChange={(e) => setTimezone(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="srv-bkp-weekdays-grid">
                      {WEEKDAY_KEYS.map((k, idx) => {
                        const active = weekdays.includes(idx);
                        return (
                          <button
                            key={k}
                            type="button"
                            aria-pressed={active}
                            className={`srv-bkp-toggle-pill ${active ? 'srv-bkp-toggle-pill--active' : ''}`}
                            onClick={() => toggleWeekday(idx)}
                          >
                            {t(k)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!isPanel && (
                  <div className="srv-bkp-switches-list">
                    <FccSwitch
                      id="polHookStop"
                      checked={triggerOnServerStop}
                      onChange={setTriggerOnServerStop}
                      label={t('srv_backup_hook_on_stop')}
                    />
                    <FccSwitch
                      id="polHookMaint"
                      checked={triggerBeforeMaintenance}
                      onChange={setTriggerBeforeMaintenance}
                      label={t('srv_backup_hook_before_maint')}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* ПРАВАЯ КОЛОНКА: Условия снятия + Лимиты очистки */}
            <div className="srv-bkp-col">
              {!isPanel && (
                <div className="srv-bkp-card">
                  <div className="srv-bkp-card__head">
                    <span className="srv-bkp-card__title">
                      {t('srv_backup_conditions_title')}
                    </span>
                  </div>

                  {includeSave && (
                    <div className="srv-bkp-field">
                      <span style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                        {t('srv_backup_source_save_mode_label')}
                      </span>
                      <select
                        className="access-users-bar__select"
                        style={{ width: '100%' }}
                        value={sourceSaveMode}
                        onChange={(e) =>
                          setSourceSaveMode(e.target.value as SourceSaveMode)
                        }
                      >
                        <option value="active_or_latest">
                          {t('srv_backup_source_active_or_latest')}
                        </option>
                        <option value="latest_only">
                          {t('srv_backup_source_latest_only')}
                        </option>
                        <option value="launch_save_only">
                          {t('srv_backup_source_launch_only')}
                        </option>
                      </select>
                    </div>
                  )}

                  <div className="srv-bkp-switches-list">
                    {scheduleType !== 'events_only' && (
                      <FccSwitch
                        id="polOnlyRunning"
                        checked={onlyWhenRunning}
                        onChange={setOnlyWhenRunning}
                        label={t('srv_backup_only_when_running_label')}
                      />
                    )}

                    {includeSave &&
                      (includeModConfig || includeServerConfig) && (
                        <FccSwitch
                          id="polSnapshotConfigsOnly"
                          checked={snapshotConfigsWhenSaveUnchanged}
                          onChange={setSnapshotConfigs}
                          label={t('srv_backup_config_only_when_unchanged')}
                        />
                      )}
                  </div>
                </div>
              )}

              <div className="srv-bkp-card">
                <div className="srv-bkp-card__head">
                  <span className="srv-bkp-card__title">
                    {t('srv_backup_retention_title')}
                  </span>
                </div>

                <div className="srv-bkp-retention-grid-3">
                  <div className="srv-bkp-retention-col">
                    <div className="srv-bkp-retention-col__label">
                      <IconArchive
                        size={14}
                        className="srv-bkp-retention-row__icon"
                      />
                      <span>{t('srv_backup_ret_max_count')}</span>
                    </div>
                    <div className="srv-bkp-unit-field">
                      <input
                        type="number"
                        className="srv-bkp-unit-field__input"
                        min={0}
                        max={500}
                        value={maxCount}
                        onChange={(e) => setMaxCount(e.target.value)}
                      />
                      <span className="srv-bkp-unit-field__unit">
                        {t('backup_auto_max_count_unit')}
                      </span>
                    </div>
                  </div>

                  <div className="srv-bkp-retention-col">
                    <div className="srv-bkp-retention-col__label">
                      <IconCalendar
                        size={14}
                        className="srv-bkp-retention-row__icon"
                      />
                      <span>{t('srv_backup_ret_max_days')}</span>
                    </div>
                    <div className="srv-bkp-unit-field">
                      <input
                        type="number"
                        className="srv-bkp-unit-field__input"
                        min={0}
                        max={3650}
                        placeholder="—"
                        value={maxAgeDays}
                        onChange={(e) => setMaxAgeDays(e.target.value)}
                      />
                      <span className="srv-bkp-unit-field__unit">
                        {t('srv_backup_days_unit')}
                      </span>
                    </div>
                  </div>

                  <div className="srv-bkp-retention-col">
                    <div className="srv-bkp-retention-col__label">
                      <IconDatabase
                        size={14}
                        className="srv-bkp-retention-row__icon"
                      />
                      <span>{t('srv_backup_ret_max_size_mb')}</span>
                    </div>
                    <div className="srv-bkp-unit-field">
                      <input
                        type="number"
                        className="srv-bkp-unit-field__input"
                        min={0}
                        max={1048576}
                        placeholder="—"
                        value={maxSizeMb}
                        onChange={(e) => setMaxSizeMb(e.target.value)}
                      />
                      <span className="srv-bkp-unit-field__unit">MB</span>
                    </div>
                  </div>
                </div>

                {!isPanel && (
                  <div className="srv-bkp-retention-footnote">
                    {t('srv_backup_retention_hint')}
                  </div>
                )}
              </div>

              {isPanel && (
                <CloudStorageSelector
                  options={storageOptions}
                  selectedIds={storageTargetIds}
                  onChange={setStorageTargetIds}
                  t={t}
                />
              )}
            </div>
          </div>

          {!isPanel && (
            <CloudStorageSelector
              options={storageOptions}
              selectedIds={storageTargetIds}
              onChange={setStorageTargetIds}
              inline
              t={t}
            />
          )}
        </div>

        {/* Закреплённый подвал с кнопками */}
        <div className="backup-modal__footer" style={{ marginTop: 0 }}>
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={saving}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {saving ? (
              <>
                <div className="spinner spinner--sm" />
                <span>{t('srv_backup_saving_label')}</span>
              </>
            ) : (
              <>
                <IconDeviceFloppy size={16} />
                <span>{t('srv_backup_save_btn')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
