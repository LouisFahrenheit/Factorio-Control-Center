import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Modal } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  IconAlertCircle,
  IconDownload,
  IconExternalLink,
  IconRefresh,
  IconServer,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { notifyErr, notifyOk } from '../../lib/notify';
import { getModPortalUrl } from '../../lib/modUtils';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import type { InstanceItem } from '../../types/instance';
import type {
  GlobalChatConfigResponse,
  GlobalChatInstallResponse,
  GlobalChatInstallResultItem,
  GlobalChatInstanceStatus,
} from '../../types/globalChat';

interface GlobalChatInstallModalProps {
  opened: boolean;
  onClose: () => void;
  instances: InstanceItem[];
  statuses?: GlobalChatInstanceStatus[];
  t: (key: string, ...args: (string | number)[]) => string;
}

const MOD_PORTAL_URL = getModPortalUrl('fcc-global-chat');

export function GlobalChatInstallModal({
  opened,
  onClose,
  instances,
  statuses,
  t,
}: GlobalChatInstallModalProps) {
  const queryClient = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [restartRunning, setRestartRunning] = useState(false);
  const [openCycle, setOpenCycle] = useState(0);
  const wasOpenedRef = useRef(false);
  const [results, setResults] = useState<GlobalChatInstallResultItem[] | null>(
    null,
  );
  const [requestError, setRequestError] = useState<string | null>(null);

  const statusByInstance = useMemo(() => {
    const map = new Map<string, GlobalChatInstanceStatus>();
    for (const s of statuses ?? []) {
      map.set(s.instanceId, s);
    }
    return map;
  }, [statuses]);

  const eligibleIds = useMemo(
    () =>
      instances
        .filter((inst) => {
          const st = statusByInstance.get(inst.id);
          return st?.state !== 'installed' && Boolean(st?.portalAuthorized);
        })
        .map((inst) => inst.id),
    [instances, statusByInstance],
  );

  useEffect(() => {
    if (opened && !wasOpenedRef.current) {
      setSelectedIds(eligibleIds);
      setRestartRunning(false);
      setResults(null);
      setRequestError(null);
      setOpenCycle((prev) => prev + 1);
    }
    wasOpenedRef.current = opened;
  }, [opened, eligibleIds]);

  const selectedRunningCount = useMemo(
    () =>
      selectedIds.filter((id) => Boolean(statusByInstance.get(id)?.running))
        .length,
    [selectedIds, statusByInstance],
  );

  const installMutation = useMutation({
    mutationFn: (payload: { instanceIds: string[]; restartRunning: boolean }) =>
      api<GlobalChatInstallResponse>('/api/global-chat/install-mod', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: (res) => {
      setRequestError(null);
      setResults(res.results ?? []);
      if (res.statuses) {
        queryClient.setQueryData<GlobalChatConfigResponse>(
          ['global-chat-config'],
          (prev) => (prev ? { ...prev, statuses: res.statuses } : prev),
        );
      }
      void queryClient.invalidateQueries({ queryKey: ['global-chat-config'] });

      const items = res.results ?? [];
      const okCount = items.filter((item) => item.ok).length;
      const failCount = items.length - okCount;
      if (failCount === 0 && okCount > 0) {
        notifyOk(t('global_chat_install_done', okCount));
        onClose();
      } else if (failCount > 0) {
        notifyErr(t('global_chat_install_partial_error', failCount));
      }
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      setRequestError(msg || t('global_chat_install_error'));
      notifyErr(msg || t('global_chat_install_error'));
    },
  });

  const toggleServer = (instanceId: string) => {
    setSelectedIds((prev) =>
      prev.includes(instanceId)
        ? prev.filter((id) => id !== instanceId)
        : [...prev, instanceId],
    );
  };

  const toggleAllEligible = () => {
    if (selectedIds.length === eligibleIds.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(eligibleIds);
    }
  };

  const handleConfirm = () => {
    if (selectedIds.length === 0 || installMutation.isPending) return;
    setRequestError(null);
    setResults(null);
    installMutation.mutate({
      instanceIds: selectedIds,
      restartRunning: restartRunning && selectedRunningCount > 0,
    });
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!installMutation.isPending) onClose();
      }}
      centered
      size={580}
      withCloseButton={false}
      closeOnClickOutside={!installMutation.isPending}
      closeOnEscape={!installMutation.isPending}
      title={
        <div className="global-chat-install-modal__head">
          <span className="global-chat-install-modal__title">
            <IconDownload size={19} />
            <span>{t('global_chat_install_modal_title')}</span>
          </span>
          <a
            href={MOD_PORTAL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="global-chat-install-modal__portal-link"
            title={t('global_chat_mod_promo_tip')}
          >
            <span>{t('global_chat_install_portal_link')}</span>
            <IconExternalLink size={13} />
          </a>
        </div>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header global-chat-install-modal__header',
        body: 'backup-modal__body',
      }}
    >
      <div className="global-chat-install-modal__body">
        <p className="global-chat-install-modal__desc">
          {t('global_chat_install_modal_desc')}
        </p>

        {eligibleIds.length > 1 ? (
          <div className="global-chat-install-modal__toolbar">
            <button
              type="button"
              className="btn btn--sm btn--secondary"
              disabled={installMutation.isPending}
              onClick={toggleAllEligible}
            >
              {selectedIds.length === eligibleIds.length
                ? t('global_chat_install_clear_all')
                : t('global_chat_install_select_all')}
            </button>
          </div>
        ) : null}

        <div className="global-chat-install-list">
          {instances.length === 0 ? (
            <div className="global-chat-empty">
              {t('global_chat_no_servers')}
            </div>
          ) : (
            (() => {
              let readyOrder = 0;
              return instances.map((inst) => {
                const status = statusByInstance.get(inst.id);
                const isInstalled = status?.state === 'installed';
                const hasAuth = Boolean(status?.portalAuthorized);
                const isRunning = Boolean(status?.running);
                const canSelect = !isInstalled && hasAuth;
                const isSelected = canSelect && selectedIds.includes(inst.id);
                const checkOrder = canSelect ? readyOrder++ : 0;
                const checkDelayStyle = {
                  '--gc-check-delay': `${Math.min(checkOrder, 15) * 90}ms`,
                } as CSSProperties;

                return (
                  <div
                    key={inst.id}
                    role={canSelect ? 'button' : undefined}
                    tabIndex={canSelect ? 0 : undefined}
                    onClick={() => {
                      if (canSelect && !installMutation.isPending) {
                        toggleServer(inst.id);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (
                        canSelect &&
                        !installMutation.isPending &&
                        (e.key === 'Enter' || e.key === ' ')
                      ) {
                        e.preventDefault();
                        toggleServer(inst.id);
                      }
                    }}
                    className={
                      'global-chat-install-row' +
                      (isSelected ? ' global-chat-install-row--selected' : '') +
                      (!canSelect || installMutation.isPending
                        ? ' global-chat-install-row--disabled'
                        : '')
                    }
                  >
                    <div
                      className="global-chat-install-switch"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <FccSwitch
                        id={`chkGcInstall_${inst.id}`}
                        checked={isSelected}
                        disabled={!canSelect || installMutation.isPending}
                        onChange={() => {
                          if (canSelect) toggleServer(inst.id);
                        }}
                      />
                    </div>

                    <span className="global-chat-install-row__main">
                      <span className="global-chat-install-row__name">
                        <IconServer size={14} />
                        <span>{inst.name || inst.id}</span>
                      </span>
                      {isRunning ? (
                        <span className="global-chat-install-running-pill">
                          {t('global_chat_install_running_badge')}
                        </span>
                      ) : null}
                    </span>

                    <span
                      className={
                        'global-chat-install-row__status ' +
                        (isInstalled
                          ? 'global-chat-install-row__status--ok'
                          : hasAuth
                            ? 'global-chat-install-row__status--ready'
                            : 'global-chat-install-row__status--locked')
                      }
                      title={
                        !isInstalled && hasAuth
                          ? t('global_chat_install_status_ready')
                          : undefined
                      }
                      aria-label={
                        !isInstalled && hasAuth
                          ? t('global_chat_install_status_ready')
                          : undefined
                      }
                    >
                      {isInstalled ? (
                        status?.modVersion ? (
                          t('global_chat_mod_installed', status.modVersion)
                        ) : (
                          t('global_chat_mod_installed_no_ver')
                        )
                      ) : hasAuth ? (
                        <svg
                          key={`check-${openCycle}-${inst.id}`}
                          className="global-chat-install-check-svg"
                          style={checkDelayStyle}
                          width="17"
                          height="17"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path pathLength={1} d="M5 12.5l4.5 4.5l9.5 -9.5" />
                        </svg>
                      ) : (
                        t('global_chat_install_status_no_auth')
                      )}
                    </span>
                  </div>
                );
              });
            })()
          )}
        </div>

        <div className="global-chat-install-restart-box">
          <div className="global-chat-install-restart-box__row">
            <label
              htmlFor="chkGcInstallRestartRunning"
              className="global-chat-install-restart-box__label"
            >
              <IconRefresh size={15} />
              <span>{t('global_chat_install_restart_label')}</span>
            </label>
            <FccSwitch
              id="chkGcInstallRestartRunning"
              checked={restartRunning && selectedRunningCount > 0}
              disabled={installMutation.isPending || selectedRunningCount === 0}
              onChange={setRestartRunning}
            />
          </div>
          {selectedRunningCount > 0 && !restartRunning ? (
            <div className="global-chat-install-restart-box__hint">
              {t('global_chat_install_restart_hint')}
            </div>
          ) : null}
        </div>

        {requestError ? (
          <div className="global-chat-install-errors">
            <div className="global-chat-install-errors__item">
              <IconAlertCircle size={15} />
              <span>{requestError}</span>
            </div>
          </div>
        ) : null}

        {results && results.length > 0 ? (
          <div className="global-chat-install-results">
            {results.map((item) => (
              <div
                key={item.instanceId}
                className={
                  'global-chat-install-results__row ' +
                  (item.ok
                    ? 'global-chat-install-results__row--ok'
                    : 'global-chat-install-results__row--err')
                }
              >
                <span className="global-chat-install-results__name">
                  {item.instanceName}
                </span>
                <span className="global-chat-install-results__msg">
                  {item.ok
                    ? `${
                        item.version
                          ? t('global_chat_mod_installed', item.version)
                          : t('global_chat_mod_installed_no_ver')
                      }${
                        item.restarted
                          ? ` · ${t('global_chat_install_restarted_suffix')}`
                          : item.restartError
                            ? ` · ${item.restartError}`
                            : ''
                      }`
                    : item.error || t('global_chat_install_error')}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="global-chat-install-modal__footer">
          <CancelButton
            id="btnCancelInstallGlobalChatMod"
            onClick={onClose}
            disabled={installMutation.isPending}
            t={t}
          />
          <button
            type="button"
            id="btnConfirmInstallGlobalChatMod"
            className="btn btn--with-icon btn--primary"
            disabled={selectedIds.length === 0 || installMutation.isPending}
            onClick={handleConfirm}
          >
            <IconDownload size={16} />
            <span>
              {installMutation.isPending
                ? t('global_chat_install_installing_btn')
                : t('global_chat_install_confirm_btn', selectedIds.length)}
            </span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
