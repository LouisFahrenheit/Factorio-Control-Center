import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCloudDownload,
  IconExternalLink,
  IconInfoCircle,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { notifyOk } from '../../lib/notify';
import { AppIcon } from '../AppIcon';
import { ModalBackdrop } from './ModalBackdrop';

export interface PanelUpdateStatusResponse {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseName: string;
  releaseNotes?: string;
  publishedAt: string;
  canSelfUpdate: boolean;
  ineligibleReason:
    | 'docker'
    | 'source_checkout'
    | 'missing_script'
    | 'unsupported_os'
    | null;
  state: 'idle' | 'downloading' | 'verifying' | 'applying' | 'error';
  progressText: string;
  lastError: string;
  checkedAt: number;
}

interface PanelUpdateModalProps {
  open: boolean;
  currentVersion: string;
  onClose: () => void;
  onStatusUpdated?: (status: PanelUpdateStatusResponse) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

const UPDATE_REASON_KEY_MAP: Record<string, string> = {
  docker: 'web_panel_update_reason_docker',
  source_checkout: 'web_panel_update_reason_source',
  missing_script: 'web_panel_update_reason_unsupported',
  unsupported_os: 'web_panel_update_reason_unsupported',
};

function renderInlineMarkdown(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={`b-${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(<code key={`c-${keyIdx++}`}>{token.slice(1, -1)}</code>);
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts;
}

function renderReleaseNotes(markdown: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const lines = markdown.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (/^#{1,2}\s+/.test(trimmed)) {
      nodes.push(
        <h4 key={`h2-${i}`} className="about-update-modal__notes-h2">
          {renderInlineMarkdown(trimmed.replace(/^#{1,2}\s+/, ''))}
        </h4>,
      );
      continue;
    }

    if (/^#{3,6}\s+/.test(trimmed)) {
      nodes.push(
        <h5 key={`h3-${i}`} className="about-update-modal__notes-h3">
          {renderInlineMarkdown(trimmed.replace(/^#{3,6}\s+/, ''))}
        </h5>,
      );
      continue;
    }

    const bulletMatch = /^(\s*)[*-]\s+(.+)$/.exec(raw);
    if (bulletMatch) {
      const nested = bulletMatch[1].length >= 2;
      nodes.push(
        <div
          key={`li-${i}`}
          className={`about-update-modal__notes-li${nested ? ' about-update-modal__notes-li--nested' : ''}`}
        >
          <span className="about-update-modal__notes-bullet" aria-hidden="true">
            {nested ? '◦' : '•'}
          </span>
          <span>{renderInlineMarkdown(bulletMatch[2])}</span>
        </div>,
      );
      continue;
    }

    nodes.push(
      <p key={`p-${i}`} className="about-update-modal__notes-p">
        {renderInlineMarkdown(trimmed)}
      </p>,
    );
  }

  return nodes;
}

export function PanelUpdateModal({
  open,
  currentVersion,
  onClose,
  onStatusUpdated,
  t,
}: PanelUpdateModalProps) {
  const [status, setStatus] = useState<PanelUpdateStatusResponse | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [waitingReconnect, setWaitingReconnect] = useState(false);
  const pollRef = useRef<number | null>(null);
  const prevVersionRef = useRef('');

  const clearPoll = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const fetchStatus = useCallback(
    async (force = false) => {
      setError('');
      try {
        const res = await api<PanelUpdateStatusResponse>(
          `/api/system/panel-update${force ? '?force=1' : ''}`,
        );
        setStatus(res);
        onStatusUpdated?.(res);
        return res;
      } catch {
        setError(t('web_panel_update_err_load'));
        return null;
      }
    },
    [onStatusUpdated, t],
  );

  useEffect(() => {
    if (!open) {
      setConfirming(false);
      setError('');
      setWaitingReconnect(false);
      clearPoll();
      return;
    }
    void fetchStatus(true);
    return () => clearPoll();
  }, [clearPoll, fetchStatus, open]);

  const startHealthReconnectPoll = useCallback(() => {
    clearPoll();
    setWaitingReconnect(true);
    pollRef.current = window.setInterval(() => {
      void fetch('/api/health', { cache: 'no-store' })
        .then(async (res) => {
          if (!res.ok) return;
          const json = (await res.json()) as { ok?: boolean; version?: string };
          if (!json.ok) return;
          const prev = prevVersionRef.current;
          if (!prev || (json.version && json.version !== prev)) {
            clearPoll();
            notifyOk(
              t('web_panel_update_title'),
              t('web_panel_update_completed'),
            );
            window.location.reload();
          }
        })
        .catch(() => {
          /* panel is still restarting */
        });
    }, 2500);
  }, [clearPoll, t]);

  const startProgressPoll = useCallback(() => {
    clearPoll();
    pollRef.current = window.setInterval(() => {
      void api<PanelUpdateStatusResponse>('/api/system/panel-update')
        .then((res) => {
          setStatus(res);
          onStatusUpdated?.(res);
          if (res.state === 'applying') {
            startHealthReconnectPoll();
          } else if (res.state === 'error' || res.state === 'idle') {
            clearPoll();
          }
        })
        .catch(() => {
          startHealthReconnectPoll();
        });
    }, 1500);
  }, [clearPoll, onStatusUpdated, startHealthReconnectPoll]);

  const handleApply = useCallback(async () => {
    setConfirming(false);
    setError('');
    prevVersionRef.current = status?.currentVersion || currentVersion || '';
    try {
      await api('/api/system/panel-update/apply', { method: 'POST' });
      await fetchStatus(false);
      startProgressPoll();
    } catch {
      setError(t('web_panel_update_err_apply'));
    }
  }, [
    currentVersion,
    fetchStatus,
    startProgressPoll,
    status?.currentVersion,
    t,
  ]);

  const isBusy =
    waitingReconnect ||
    status?.state === 'downloading' ||
    status?.state === 'verifying' ||
    status?.state === 'applying';

  const reasonKey = status?.ineligibleReason
    ? UPDATE_REASON_KEY_MAP[status.ineligibleReason]
    : undefined;

  const displayCurrent = status?.currentVersion || currentVersion || '—';
  const targetVer = status?.latestVersion
    ? `v${status.latestVersion}`
    : 'latest';

  return (
    <ModalBackdrop
      open={open}
      onClose={isBusy ? () => {} : onClose}
      closeOnBackdropClick={!isBusy}
      closeOnEscape={!isBusy}
      id="panelUpdateModalBackdrop"
      backdropClassName="about-update-modal-backdrop"
    >
      <div
        className="fu-modal about-update-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="panelUpdateModalTitle"
      >
        <div className="about-modal__header" id="panelUpdateModalTitle">
          <div className="about-modal__header-tag-group">
            <IconCloudDownload size={15} />
            <span className="about-modal__header-tag">
              {t('web_panel_update_title')}
            </span>
          </div>
          <button
            type="button"
            className="about-modal__close"
            onClick={onClose}
            disabled={isBusy}
            aria-label={t('common_close')}
          >
            <AppIcon name="close" size={16} />
          </button>
        </div>

        <div className="about-update-modal__body">
          <div className="about-update-modal__versions">
            <div className="about-update-modal__ver-box">
              <span className="about-modal__telemetry-label">
                {t('about_version_label')}
              </span>
              <code className="about-update-modal__ver-val">
                {displayCurrent === '—' ? '—' : `v${displayCurrent}`}
              </code>
            </div>

            <div className="about-update-modal__ver-box">
              <span className="about-modal__telemetry-label">
                {t('web_panel_update_latest_label')}
              </span>
              <div className="about-update-modal__ver-row">
                <code className="about-update-modal__ver-val">
                  {status?.latestVersion ? `v${status.latestVersion}` : '—'}
                </code>
                {status?.latestVersion ? (
                  <span
                    className={`about-modal__update-badge about-modal__update-badge--${
                      status.updateAvailable ? 'warn' : 'ok'
                    }`}
                  >
                    {status.updateAvailable
                      ? t('web_panel_update_available')
                      : t('web_panel_update_up_to_date')}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {error ? (
            <div className="about-modal__update-notice about-modal__update-notice--warn">
              <IconAlertTriangle size={15} />
              <span>{error}</span>
            </div>
          ) : null}

          {isBusy ? (
            <div className="about-modal__update-notice about-modal__update-notice--info">
              <IconInfoCircle size={15} />
              <span>
                {waitingReconnect
                  ? t('web_panel_update_restarting')
                  : status?.progressText || t('web_panel_update_restarting')}
              </span>
            </div>
          ) : null}

          {status?.state === 'error' && status.lastError ? (
            <div className="about-modal__update-notice about-modal__update-notice--warn">
              <IconAlertTriangle size={15} />
              <span>{status.lastError}</span>
            </div>
          ) : null}

          {status && !status.canSelfUpdate && reasonKey ? (
            <div className="about-modal__update-notice about-modal__update-notice--info">
              <IconInfoCircle size={15} />
              <span>{t(reasonKey)}</span>
            </div>
          ) : null}

          {status?.canSelfUpdate &&
          !status.updateAvailable &&
          !isBusy &&
          status.latestVersion ? (
            <div className="about-modal__update-notice about-modal__update-notice--ok">
              <IconCircleCheck size={15} />
              <span>{t('web_panel_update_up_to_date')}</span>
            </div>
          ) : null}

          {status?.releaseNotes ? (
            <div className="about-update-modal__notes-wrap">
              <div className="about-update-modal__notes-head">
                <span className="about-modal__telemetry-label">
                  {t('web_panel_update_release_notes')}
                </span>
                {status.releaseUrl ? (
                  <a
                    className="about-update-modal__notes-tag"
                    href={status.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span>
                      {status.releaseName ||
                        (status.latestVersion
                          ? `v${status.latestVersion}`
                          : 'GitHub')}
                    </span>
                    <IconExternalLink size={12} stroke={2} />
                  </a>
                ) : status.releaseName ? (
                  <span className="about-update-modal__notes-tag">
                    {status.releaseName}
                  </span>
                ) : null}
              </div>
              <div
                className="about-update-modal__notes"
                id="aboutPanelReleaseNotes"
              >
                {renderReleaseNotes(status.releaseNotes)}
              </div>
            </div>
          ) : null}

          {confirming ? (
            <div className="about-update-modal__confirm">
              <div className="about-update-modal__confirm-title">
                {t('web_panel_update_confirm_title')}
              </div>
              <p className="about-update-modal__confirm-msg">
                {t('web_panel_update_confirm_msg', targetVer)}
              </p>
              <div className="about-update-modal__confirm-btns">
                <button
                  type="button"
                  className="btn btn-primary btn--with-icon"
                  id="btnConfirmPanelUpdate"
                  onClick={() => void handleApply()}
                  disabled={isBusy}
                >
                  <IconCloudDownload size={15} />
                  <span>{t('web_panel_update_apply_btn')}</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setConfirming(false)}
                  disabled={isBusy}
                >
                  {t('cancel_btn')}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {status?.canSelfUpdate && status.updateAvailable && !confirming ? (
          <div className="about-update-modal__footer">
            <button
              type="button"
              className="btn btn-primary btn--sm btn--with-icon"
              id="aboutApplyPanelUpdateBtn"
              onClick={() => setConfirming(true)}
              disabled={isBusy}
            >
              <IconCloudDownload size={14} />
              <span>{t('web_panel_update_apply_btn')}</span>
            </button>
          </div>
        ) : null}
      </div>
    </ModalBackdrop>
  );
}
