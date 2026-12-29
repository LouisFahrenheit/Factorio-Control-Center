import { useEffect, useState } from 'react';
import { formatPanelActorDisplay } from '../../lib/actorUtils';
import { formatPanelDateTime } from '../../lib/datetimeUtils';
import type {
  ModRollbackDiffEntry,
  ModRollbackPoint,
  ModRollbackTrigger,
} from '../../types/mods';
import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { ModalBackdrop } from '../modals/ModalBackdrop';

interface ModsRollbackModalProps {
  open: boolean;
  points: ModRollbackPoint[];
  loading: boolean;
  restoring: boolean;
  clearing: boolean;
  serverBusy: boolean;
  onClose: () => void;
  onRestore: (id: string) => void;
  onClear: () => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

const TRIGGER_I18N_KEY: Record<ModRollbackTrigger, string> = {
  update_all: 'mod_rollback_trigger_update_all',
  update_all_scheduled: 'mod_rollback_trigger_update_all_scheduled',
  update_one: 'mod_rollback_trigger_update_one',
  sync_save: 'mod_rollback_trigger_sync_save',
  modpack_activate: 'mod_rollback_trigger_modpack_activate',
  rollback: 'mod_rollback_trigger_rollback',
};

const RAW_PANEL_TS_RE = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/;

function renderDiffBadge(
  entry: ModRollbackDiffEntry,
  t: (key: string, ...args: (string | number)[]) => string,
) {
  if (entry.change === 'updated') {
    return (
      <span className="mod-portal-dep-badge mod-portal-dep-badge--info">
        {`${entry.beforeVersion || '?'} ← ${entry.afterVersion || '?'}`}
      </span>
    );
  }
  if (entry.change === 'added') {
    return (
      <span className="mod-portal-dep-badge mod-portal-dep-badge--danger">
        {t('mod_rollback_change_removed', entry.afterVersion || '?')}
      </span>
    );
  }
  if (entry.change === 'removed') {
    return (
      <span className="mod-portal-dep-badge mod-portal-dep-badge--ok">
        {t('mod_rollback_change_added', entry.beforeVersion || '?')}
      </span>
    );
  }
  return (
    <span className="mod-portal-dep-badge mod-portal-dep-badge--warn">
      {entry.beforeEnabled !== false
        ? t('mod_rollback_change_toggled_on')
        : t('mod_rollback_change_toggled_off')}
    </span>
  );
}

export function ModsRollbackModal({
  open,
  points,
  loading,
  restoring,
  clearing,
  serverBusy,
  onClose,
  onRestore,
  onClear,
  t,
}: ModsRollbackModalProps) {
  const [selectedId, setSelectedId] = useState('');

  useEffect(() => {
    if (!open) return;
    if (points.length > 0 && !points.some((p) => p.id === selectedId)) {
      setSelectedId(points[0].id);
    } else if (points.length === 0) {
      setSelectedId('');
    }
  }, [open, points, selectedId]);

  if (!open) return null;

  return (
    <ModalBackdrop open id="modsRollbackBackdrop" onClose={onClose}>
      <div
        className="fu-modal mods-rollback-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modsRollbackHeading"
      >
        <div className="fu-modal__header" id="modsRollbackHeading">
          <AppIcon name="restore" size={18} />
          <span>{t('mod_rollback_dialog_title')}</span>
        </div>

        <div className="fu-modal__body mods-rollback-modal__body">
          <p className="mods-rollback-modal__lead">
            {t('mod_rollback_dialog_lead')}
          </p>

          {loading ? (
            <div className="mods-rollback-modal__empty muted">
              {t('tab_data_loading')}
            </div>
          ) : points.length === 0 ? (
            <div className="mods-rollback-modal__empty muted">
              {t('mod_rollback_empty')}
            </div>
          ) : (
            <div className="mods-rollback-list" role="radiogroup">
              {points.map((pt) => {
                const isSelected = pt.id === selectedId;
                const triggerKey =
                  TRIGGER_I18N_KEY[pt.trigger] ||
                  'mod_rollback_trigger_update_all';
                const triggerText = t(triggerKey);
                const actorText = formatPanelActorDisplay(pt.actor, t);
                const createdLabel = formatPanelDateTime(
                  pt.created_at,
                  pt.created_at,
                );
                const detailLabel =
                  pt.trigger_detail && RAW_PANEL_TS_RE.test(pt.trigger_detail)
                    ? formatPanelDateTime(pt.trigger_detail, pt.trigger_detail)
                    : pt.trigger_detail;

                return (
                  <div
                    key={pt.id}
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={0}
                    className={
                      'mods-rollback-card' +
                      (isSelected ? ' mods-rollback-card--selected' : '')
                    }
                    onClick={() => setSelectedId(pt.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(pt.id);
                      }
                    }}
                  >
                    <div className="mods-rollback-card__head">
                      <div className="mods-rollback-card__title-row">
                        <span className="mods-rollback-card__radio" />
                        <span className="mods-rollback-card__trigger">
                          {triggerText}
                        </span>
                        {detailLabel ? (
                          <span className="mods-rollback-card__detail">
                            {detailLabel}
                          </span>
                        ) : null}
                      </div>
                      <span className="mods-rollback-card__meta">
                        {createdLabel}
                        {actorText ? ` · ${actorText}` : ''}
                      </span>
                    </div>

                    <div className="mods-rollback-card__diffs">
                      {pt.changes.length === 0 ? (
                        <span className="mods-rollback-card__config-only muted">
                          {t('mod_rollback_config_only_diff')}
                        </span>
                      ) : (
                        pt.changes.slice(0, 12).map((ch) => (
                          <div
                            key={ch.name}
                            className="mods-rollback-diff-item"
                          >
                            <span className="mods-rollback-diff-item__name">
                              {ch.name}
                            </span>
                            {renderDiffBadge(ch, t)}
                          </div>
                        ))
                      )}
                      {pt.changes.length > 12 ? (
                        <span className="mods-rollback-card__more muted">
                          {`+${pt.changes.length - 12}`}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="fcc-confirm-modal__callout">
            <ul className="fcc-confirm-modal__callout-list">
              <li>{t('mod_rollback_reversible_note')}</li>
            </ul>
          </div>
        </div>

        <div className="fu-modal__footer mods-rollback-modal__footer">
          {points.length > 0 ? (
            <button
              type="button"
              className="btn btn--danger btn--with-icon mods-rollback-modal__clear-btn"
              id="btnModRollbackClear"
              disabled={restoring || clearing || loading}
              onClick={onClear}
            >
              <AppIcon
                name={clearing ? 'refresh' : 'delete'}
                size={16}
                className={
                  clearing ? 'refresh-icon--spinning-infinite' : undefined
                }
              />
              {t('mod_rollback_clear_btn')}
            </button>
          ) : null}
          <CancelButton
            onClick={onClose}
            disabled={restoring || clearing}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            id="btnModRollbackConfirm"
            disabled={
              !selectedId ||
              restoring ||
              clearing ||
              loading ||
              serverBusy ||
              points.length === 0
            }
            onClick={() => onRestore(selectedId)}
          >
            <AppIcon
              name={restoring ? 'refresh' : 'restore'}
              size={16}
              className={
                restoring ? 'refresh-icon--spinning-infinite' : undefined
              }
            />
            {t('mod_rollback_confirm_btn')}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
