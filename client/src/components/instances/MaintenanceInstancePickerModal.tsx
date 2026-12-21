import { useMemo, useState } from 'react';
import { IconCheck, IconLock } from '@tabler/icons-react';
import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import { SearchField } from '../SearchField';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import type { MaintenanceTaskEditorApi } from '../../hooks/useMaintenanceTaskEditor';
import type { InstanceItem } from '../../types/instance';

interface MaintenanceInstancePickerModalProps {
  editor: MaintenanceTaskEditorApi;
  instances: InstanceItem[];
  t: (key: string, ...args: (string | number)[]) => string;
}

export function MaintenanceInstancePickerModal({
  editor,
  instances,
  t,
}: MaintenanceInstancePickerModalProps) {
  const { pickerTemp, wantUpdates, wantFactorio } = editor;
  const [query, setQuery] = useState('');

  const visibleInstances = useMemo(() => {
    const q = query.trim().toLowerCase();
    const valid = instances.filter((it) => String(it.id || '').trim());
    if (!q) return valid;
    return valid.filter((it) => {
      const name = String(it.name || it.id || '').toLowerCase();
      const ver = String(it.gameVersion || '').toLowerCase();
      return name.includes(q) || ver.includes(q);
    });
  }, [instances, query]);

  const totalCount = instances.filter((it) =>
    String(it.id || '').trim(),
  ).length;
  const selectedBadge = pickerTemp.all
    ? t('maintenance_instance_all')
    : `${pickerTemp.ids.length} / ${totalCount}`;

  const handleClose = () => {
    setQuery('');
    editor.closePicker();
  };

  const handleConfirm = () => {
    setQuery('');
    editor.confirmPicker();
  };

  return (
    <ModalBackdrop
      open={editor.pickerOpen}
      id="maintenanceInstancePickerBackdrop"
      onClose={handleClose}
    >
      <div
        className="fu-modal maintenance-instance-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="maintPickInstancesTitle"
      >
        <div
          className="fu-modal__header maintenance-instance-picker-modal__header"
          id="maintPickInstancesTitle"
        >
          <AppIcon
            name="list"
            size={20}
            className="maintenance-instance-picker-modal__header-icon"
          />
          <span className="maintenance-instance-picker-modal__header-title">
            {t('maintenance_pick_instances_title')}
          </span>
          <span className="maintenance-instance-picker__counter">
            {selectedBadge}
          </span>
        </div>
        <div className="fu-modal__body maintenance-instance-picker-modal__body">
          <div
            className={
              'maintenance-instance-picker__all-card' +
              (pickerTemp.all
                ? ' maintenance-instance-picker__all-card--active'
                : '')
            }
          >
            <FccSwitch
              id="maintPickAll"
              checked={pickerTemp.all}
              onChange={(checked) => editor.setPickerAll(checked)}
              label={t('maintenance_instance_all')}
            />
          </div>

          {totalCount > 6 ? (
            <SearchField
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('search_placeholder')}
              aria-label={t('search_placeholder')}
              className="maintenance-instance-picker__search"
            />
          ) : null}

          <div
            id="maintPickInstanceList"
            className={
              'maintenance-instance-picker__list' +
              (pickerTemp.all
                ? ' maintenance-instance-picker__list--all-selected'
                : '')
            }
          >
            {visibleInstances.map((it) => {
              const id = String(it.id || '').trim();
              const blockedBySetting = wantUpdates && !!it.blockUpdates;
              const blockedByHybrid = wantFactorio && !!it.isHybridHeadless;
              const blocked = blockedBySetting || blockedByHybrid;
              const blockedTitle = blockedBySetting
                ? t('instances_block_updates_cb')
                : blockedByHybrid
                  ? t('about_factorio_update_hybrid_disabled_tip')
                  : undefined;
              const checked = !pickerTemp.all && pickerTemp.ids.includes(id);
              const isRunning =
                String(it.status || '').toLowerCase() === 'running';
              const version = String(it.gameVersion || '').trim();

              return (
                <label
                  key={id}
                  className={
                    'maintenance-instance-picker__row' +
                    (checked
                      ? ' maintenance-instance-picker__row--selected'
                      : '') +
                    (blocked
                      ? ' maintenance-instance-picker__row--blocked'
                      : '')
                  }
                  title={blockedTitle}
                >
                  <input
                    type="checkbox"
                    className="maintenance-instance-picker__native-cb"
                    value={id}
                    checked={checked}
                    disabled={pickerTemp.all || blocked}
                    onChange={(e) =>
                      editor.togglePickerInstance(id, e.target.checked)
                    }
                  />
                  <span
                    className={
                      'maintenance-instance-picker__check' +
                      (checked ? ' maintenance-instance-picker__check--on' : '')
                    }
                    aria-hidden="true"
                  >
                    {checked ? <IconCheck size={13} stroke={2.8} /> : null}
                  </span>
                  <span
                    className={
                      'instance-run-dot maintenance-instance-picker__dot' +
                      (isRunning ? ' instance-run-dot--on' : '')
                    }
                    aria-hidden="true"
                  />
                  <span className="maintenance-instance-picker__name">
                    {String(it.name || id).trim() || id}
                  </span>
                  <span className="maintenance-instance-picker__meta">
                    {blocked ? (
                      <span
                        className="maintenance-instance-picker__lock"
                        title={blockedTitle}
                      >
                        <IconLock size={13} />
                      </span>
                    ) : null}
                    {version ? (
                      <span className="maintenance-instance-picker__pill">
                        v{version}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="fu-modal__footer maintenance-instance-picker-modal__footer">
          <CancelButton id="btnMaintPickCancel" onClick={handleClose} t={t} />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            id="btnMaintPickOk"
            onClick={handleConfirm}
          >
            <AppIcon name="save" size={16} />
            {t('maintenance_pick_instances_done')}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
