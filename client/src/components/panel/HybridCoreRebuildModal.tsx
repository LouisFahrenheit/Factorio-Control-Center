import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  IconChevronRight,
  IconInfoCircle,
  IconUpload,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import { RefreshButton } from '../RefreshButton';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import { resolveApiErrorMessage } from '../../lib/networkErrors';
import { notifyErr, notifyOk } from '../../lib/notify';
import { readPeExeVersion } from '../../lib/peVersion';

interface FsDirItem {
  name?: string;
  path?: string;
  isDir?: boolean;
}

interface WindowsClientCandidate {
  path: string;
  binDir: string;
  version: string;
  source: 'steam' | 'instance' | 'system' | 'custom' | 'zip';
  hasSteamApi: boolean;
  label?: string;
}

interface RebuildStatus {
  ok?: boolean;
  running: boolean;
  phase: string;
  download_cur: number;
  download_tot: number;
  error: string;
  error_args?: unknown[];
}

interface HybridCoreRebuildModalProps {
  open: boolean;
  instanceId: string;
  currentVersion: string;
  serverRunning: boolean;
  onClose: () => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function sourceLabel(
  cand: WindowsClientCandidate,
  t: HybridCoreRebuildModalProps['t'],
): string {
  if (cand.source === 'steam') return 'Steam';
  if (cand.source === 'instance') {
    return cand.label || t('instances_tab_servers');
  }
  return cand.label || t('hybrid_rebuild_source_local');
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function HybridCoreRebuildModal({
  open,
  instanceId,
  currentVersion,
  serverRunning,
  onClose,
  t,
}: HybridCoreRebuildModalProps) {
  const qc = useQueryClient();
  const [clients, setClients] = useState<WindowsClientCandidate[]>([]);
  const [blockHybridDowngrade, setBlockHybridDowngrade] = useState(true);
  const [showAllClients, setShowAllClients] = useState(false);
  const [loadingClients, setLoadingClients] = useState(false);
  const [selectedPath, setSelectedPath] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedFileVersion, setUploadedFileVersion] = useState('');
  const [status, setStatus] = useState<RebuildStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseCurrent, setBrowseCurrent] = useState('');
  const [browseParent, setBrowseParent] = useState('');
  const [browseItems, setBrowseItems] = useState<FsDirItem[]>([]);
  const [browseFactorioOk, setBrowseFactorioOk] = useState<boolean | null>(
    null,
  );
  const pollRef = useRef<number | null>(null);
  const finishedHandledRef = useRef(false);

  const loadBrowsePath = useCallback(
    async (rawPath: string) => {
      setBrowseLoading(true);
      try {
        const q = rawPath.trim();
        const url = q
          ? `/api/fs/dirs?path=${encodeURIComponent(q)}`
          : '/api/fs/dirs';
        const res = await api<{
          ok?: boolean;
          current?: string;
          parent?: string;
          items?: FsDirItem[];
          error?: string;
        }>(url);
        if (!res || res.ok === false) {
          throw new Error(String(res?.error || 'browse_failed'));
        }
        const cur = String(res.current || '');
        setBrowseCurrent(cur);
        setBrowseParent(String(res.parent || ''));
        setBrowseItems(Array.isArray(res.items) ? res.items : []);
        if (cur) {
          try {
            const info = await api<{
              ok?: boolean;
              is_factorio_server?: boolean;
              has_factorio_executable?: boolean;
            }>(`/api/fs/path-info?path=${encodeURIComponent(cur)}`);
            setBrowseFactorioOk(
              Boolean(
                info?.ok &&
                (info.is_factorio_server || info.has_factorio_executable),
              ),
            );
          } catch {
            setBrowseFactorioOk(false);
          }
        } else {
          setBrowseFactorioOk(null);
        }
      } catch (err: unknown) {
        notifyErr(
          t('instances_path_browser_title'),
          resolveApiErrorMessage(err, t),
        );
      } finally {
        setBrowseLoading(false);
      }
    },
    [t],
  );

  const openPathBrowser = useCallback(() => {
    setBrowseOpen(true);
    void loadBrowsePath(customPath.trim() || selectedPath);
  }, [customPath, loadBrowsePath, selectedPath]);

  const closePathBrowser = useCallback(() => {
    setBrowseOpen(false);
    setBrowseCurrent('');
    setBrowseParent('');
    setBrowseItems([]);
    setBrowseFactorioOk(null);
  }, []);

  const stopPoll = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const cleanCurVer = currentVersion.replace(/^v/i, '').trim();

  const loadClients = useCallback(async () => {
    if (!instanceId) return;
    setLoadingClients(true);
    try {
      const qs = new URLSearchParams({ excludeInstanceId: instanceId });
      const res = await api<{
        ok?: boolean;
        clients?: WindowsClientCandidate[];
        blockHybridDowngrade?: boolean;
      }>(`/api/factorio/update/hybrid-clients?${qs}`);
      const list = Array.isArray(res.clients) ? res.clients : [];
      setClients(list);
      setBlockHybridDowngrade(res.blockHybridDowngrade !== false);
      setSelectedPath((prev) => {
        if (prev && list.some((c) => c.path === prev)) return prev;
        const newer = cleanCurVer
          ? list.find((c) => compareVersions(c.version, cleanCurVer) > 0)
          : undefined;
        const preferred =
          newer ||
          list.find((c) => c.source === 'steam') ||
          list.find((c) => c.source === 'system') ||
          list[0];
        return preferred ? preferred.path : '';
      });
    } catch (err: unknown) {
      notifyErr(t('hybrid_rebuild_title'), resolveApiErrorMessage(err, t));
    } finally {
      setLoadingClients(false);
    }
  }, [cleanCurVer, instanceId, t]);

  const pollStatus = useCallback(async () => {
    try {
      const s = await api<RebuildStatus>(
        '/api/factorio/update/rebuild-hybrid/status',
      );
      setStatus(s);
      if (!s.running) {
        stopPoll();
        if (s.phase === 'done' && !finishedHandledRef.current) {
          finishedHandledRef.current = true;
          notifyOk(t('hybrid_rebuild_title'), t('hybrid_rebuild_done'));
          void Promise.all([
            qc.invalidateQueries({ queryKey: ['instances'] }),
            qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
          ]);
        }
      }
    } catch {
      /* keep polling briefly or ignore transient error */
    }
  }, [qc, stopPoll, t]);

  useEffect(() => {
    if (!uploadedFile) {
      setUploadedFileVersion('');
      return;
    }
    let cancelled = false;
    void readPeExeVersion(uploadedFile).then((ver) => {
      if (!cancelled) setUploadedFileVersion(ver);
    });
    return () => {
      cancelled = true;
    };
  }, [uploadedFile]);

  useEffect(() => {
    if (!open) {
      stopPoll();
      setBrowseOpen(false);
      setUploadedFile(null);
      setUploadedFileVersion('');
      return;
    }
    finishedHandledRef.current = false;
    setStatus(null);
    void loadClients();
    void (async () => {
      try {
        const s = await api<RebuildStatus>(
          '/api/factorio/update/rebuild-hybrid/status',
        );
        if (s.running) {
          setStatus(s);
          stopPoll();
          pollRef.current = window.setInterval(() => void pollStatus(), 900);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => stopPoll();
  }, [open, loadClients, pollStatus, stopPoll]);

  const visibleClients = useMemo(() => {
    if (showAllClients) return clients;
    const seenVersions = new Set<string>();
    const unique: WindowsClientCandidate[] = [];
    for (const c of clients) {
      if (seenVersions.has(c.version)) continue;
      seenVersions.add(c.version);
      unique.push(c);
    }
    return unique;
  }, [clients, showAllClients]);

  useEffect(() => {
    if (!visibleClients.length) return;
    if (visibleClients.some((c) => c.path === selectedPath)) return;
    const newer = cleanCurVer
      ? visibleClients.find((c) => compareVersions(c.version, cleanCurVer) > 0)
      : undefined;
    const preferred =
      newer ||
      visibleClients.find((c) => c.source === 'steam') ||
      visibleClients.find((c) => c.source === 'system') ||
      visibleClients[0];
    if (preferred) setSelectedPath(preferred.path);
  }, [cleanCurVer, selectedPath, visibleClients]);

  if (!open) return null;

  const isRunning = Boolean(status?.running);
  const phase = status?.phase || 'idle';
  const isProgressView =
    isRunning || phase === 'done' || phase === 'error' || phase === 'cancelled';

  const effectivePath = customPath.trim() || selectedPath;
  const hasSource = Boolean(uploadedFile || effectivePath);
  const selectedClient = clients.find((c) => c.path === selectedPath);
  const activeVersion = uploadedFile
    ? uploadedFileVersion
    : !customPath.trim()
      ? selectedClient?.version || ''
      : '';
  const isNewerSelected = Boolean(
    activeVersion &&
    cleanCurVer &&
    compareVersions(activeVersion, cleanCurVer) > 0,
  );
  const isSameVersionSelected = Boolean(
    activeVersion &&
    cleanCurVer &&
    compareVersions(activeVersion, cleanCurVer) === 0,
  );
  const isOlderSelected = Boolean(
    activeVersion &&
    cleanCurVer &&
    compareVersions(activeVersion, cleanCurVer) < 0,
  );
  const isBlockedVersion =
    isSameVersionSelected || (isOlderSelected && blockHybridDowngrade);

  const progressPct =
    phase === 'download' && status && status.download_tot > 0
      ? Math.min(
          100,
          Math.round((status.download_cur / status.download_tot) * 100),
        )
      : phase === 'done'
        ? 100
        : phase === 'apply'
          ? 92
          : phase === 'verify'
            ? 84
            : phase === 'extract'
              ? 68
              : 15;

  function phaseLabel(): string {
    switch (phase) {
      case 'prepare':
        return t('hybrid_rebuild_phase_prepare');
      case 'download':
        return status && status.download_tot > 0
          ? t(
              'hybrid_rebuild_phase_download_pct',
              progressPct,
              formatBytes(status.download_cur),
              formatBytes(status.download_tot),
            )
          : t('hybrid_rebuild_phase_download');
      case 'extract':
        return t('hybrid_rebuild_phase_extract');
      case 'verify':
        return t('hybrid_rebuild_phase_verify');
      case 'apply':
        return t('hybrid_rebuild_phase_apply');
      case 'done':
        return t('hybrid_rebuild_done');
      case 'cancelled':
        return t('hybrid_rebuild_cancelled');
      case 'error':
        return status?.error
          ? t(
              status.error,
              ...((status.error_args || []) as (string | number)[]),
            )
          : t('hybrid_rebuild_failed');
      default:
        return '';
    }
  }

  async function handleStart() {
    if (starting || serverRunning || !hasSource || isBlockedVersion) return;
    setStarting(true);
    finishedHandledRef.current = false;
    try {
      let res: { ok?: boolean; error?: string };
      if (uploadedFile) {
        const form = new FormData();
        form.append('file', uploadedFile);
        form.append('instanceId', instanceId);
        res = await api<{ ok?: boolean; error?: string }>(
          '/api/factorio/update/rebuild-hybrid/upload',
          {
            method: 'POST',
            body: form,
          },
        );
      } else {
        res = await api<{ ok?: boolean; error?: string }>(
          '/api/factorio/update/rebuild-hybrid',
          {
            method: 'POST',
            body: JSON.stringify({
              instanceId,
              hybridClientPath: effectivePath,
            }),
          },
        );
      }
      if (res.ok === false) {
        notifyErr(
          t('hybrid_rebuild_title'),
          res.error ? t(res.error) : t('hybrid_rebuild_failed'),
        );
        return;
      }
      setUploadedFile(null);
      setStatus({
        running: true,
        phase: 'prepare',
        download_cur: 0,
        download_tot: 0,
        error: '',
      });
      stopPoll();
      pollRef.current = window.setInterval(() => void pollStatus(), 900);
    } catch (err: unknown) {
      notifyErr(t('hybrid_rebuild_title'), resolveApiErrorMessage(err, t));
    } finally {
      setStarting(false);
    }
  }

  async function handleStop() {
    try {
      await api('/api/factorio/update/rebuild-hybrid/stop', { method: 'POST' });
    } catch {
      /* ignore */
    }
  }

  return (
    <>
      <ModalBackdrop
        open={open}
        id="hybridRebuildBackdrop"
        onClose={isRunning ? () => {} : onClose}
      >
        <div
          className="fu-modal server-update-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hybridRebuildTitle"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mod-install-dialog__header">
            <div className="mod-install-dialog__header-main">
              <div
                className="mod-install-dialog__header-icon-wrap"
                aria-hidden="true"
              >
                <AppIcon name="update" size={18} />
              </div>
              <div className="mod-install-dialog__header-titles">
                <h2
                  className="mod-install-dialog__title"
                  id="hybridRebuildTitle"
                >
                  {t('hybrid_rebuild_title')}
                </h2>
              </div>
            </div>
            {cleanCurVer ? (
              <span className="server-update-dialog__header-badge">
                v{cleanCurVer}
              </span>
            ) : null}
          </div>

          <div className="fu-modal__body server-update-dialog__body">
            {!isProgressView ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    gap: '10px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border:
                      '1px solid color-mix(in srgb, var(--accent) 32%, var(--border-dark))',
                    background:
                      'color-mix(in srgb, var(--accent) 8%, var(--bg-input))',
                    fontSize: '0.82rem',
                    lineHeight: 1.5,
                    color: 'var(--text)',
                  }}
                >
                  <IconInfoCircle
                    size={18}
                    style={{
                      flexShrink: 0,
                      marginTop: 2,
                      color: 'var(--accent)',
                    }}
                    aria-hidden="true"
                  />
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <span>{t('hybrid_rebuild_desc')}</span>
                    <span
                      style={{
                        color: 'var(--text-muted)',
                        whiteSpace: 'pre-line',
                      }}
                    >
                      {t('hybrid_rebuild_steam_hint')}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {t('hybrid_rebuild_preserve_hint')}
                    </span>
                  </div>
                </div>

                {serverRunning ? (
                  <div
                    role="alert"
                    style={{
                      padding: '9px 12px',
                      borderRadius: '8px',
                      border:
                        '1px solid color-mix(in srgb, var(--error) 45%, var(--border-dark))',
                      background:
                        'color-mix(in srgb, var(--error) 12%, var(--bg-input))',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      color:
                        'color-mix(in srgb, var(--error) 88%, var(--text))',
                    }}
                  >
                    {t('hybrid_rebuild_stop_server_first')}
                  </div>
                ) : null}

                <div className="server-update-dialog__card">
                  <div
                    className="server-update-dialog__card-head"
                    style={{
                      justifyContent: 'space-between',
                      gap: '10px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span className="server-update-dialog__card-head-title">
                      {t('hybrid_rebuild_select_client')}
                    </span>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                      }}
                    >
                      <FccSwitch
                        id="hybridShowAllClients"
                        checked={showAllClients}
                        onChange={setShowAllClients}
                        label={t('hybrid_rebuild_show_all_clients')}
                      />
                      <RefreshButton
                        className="access-users-bar__refresh-btn"
                        size={18}
                        loading={loadingClients}
                        title={t('update_list_btn')}
                        aria-label={t('update_list_btn')}
                        onClick={() => void loadClients()}
                      />
                    </div>
                  </div>

                  {loadingClients && !visibleClients.length ? (
                    <p
                      className="muted"
                      style={{ margin: 0, fontSize: '0.82rem' }}
                    >
                      {t('tab_data_loading')}
                    </p>
                  ) : visibleClients.length === 0 ? (
                    <p
                      className="muted"
                      style={{ margin: 0, fontSize: '0.82rem' }}
                    >
                      {t('instance_hybrid_client_not_found')}
                    </p>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        maxHeight: '220px',
                        overflowY: 'auto',
                      }}
                    >
                      {visibleClients.map((c) => {
                        const active =
                          !uploadedFile &&
                          !customPath.trim() &&
                          selectedPath === c.path;
                        const newer =
                          cleanCurVer &&
                          compareVersions(c.version, cleanCurVer) > 0;
                        return (
                          <button
                            key={c.path}
                            type="button"
                            onClick={() => {
                              setUploadedFile(null);
                              setCustomPath('');
                              setSelectedPath(c.path);
                            }}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              gap: '3px',
                              width: '100%',
                              padding: '8px 10px',
                              borderRadius: '8px',
                              border: active
                                ? '1px solid var(--accent)'
                                : '1px solid var(--border-dark)',
                              background: active
                                ? 'color-mix(in srgb, var(--accent) 12%, var(--bg-input))'
                                : 'color-mix(in srgb, var(--bg-input) 45%, transparent)',
                              color: 'var(--text)',
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                width: '100%',
                                gap: '8px',
                              }}
                            >
                              <span
                                style={{ fontWeight: 700, fontSize: '0.84rem' }}
                              >
                                {sourceLabel(c, t)}
                              </span>
                              <span
                                style={{
                                  fontFamily: 'monospace',
                                  fontSize: '0.78rem',
                                  fontWeight: 700,
                                  color: newer
                                    ? 'var(--running)'
                                    : 'var(--accent)',
                                }}
                              >
                                v{c.version}
                              </span>
                            </div>
                            <span
                              style={{
                                fontSize: '0.73rem',
                                color: 'var(--text-muted)',
                                wordBreak: 'break-all',
                              }}
                            >
                              {c.path}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      marginTop: '4px',
                    }}
                  >
                    <label
                      className="instance-editor-field__label"
                      htmlFor="hybridCustomClientPath"
                    >
                      {t('hybrid_rebuild_custom_path_label')}
                    </label>
                    <span className="instance-path-edit instance-editor-path-edit">
                      <input
                        id="hybridCustomClientPath"
                        type="text"
                        className="input instance-editor-field__input"
                        value={customPath}
                        placeholder="C:\Program Files (x86)\Steam\steamapps\common\Factorio"
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(e) => {
                          setUploadedFile(null);
                          setCustomPath(e.target.value);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn--compact btn--with-icon instance-editor-path-edit__btn"
                        onClick={openPathBrowser}
                      >
                        <AppIcon name="folder_open" size={16} />
                        {t('instances_path_browse_btn')}
                      </button>
                      <button
                        type="button"
                        className="btn btn--compact btn--with-icon instance-editor-path-edit__btn"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <IconUpload size={16} aria-hidden="true" />
                        {t('hybrid_rebuild_upload_exe_btn')}
                      </button>
                    </span>
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".exe"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      e.target.value = '';
                      if (!f) return;
                      if (!f.name.toLowerCase().endsWith('.exe')) {
                        notifyErr(
                          t('hybrid_rebuild_title'),
                          t('hybrid_rebuild_upload_exe_only'),
                        );
                        return;
                      }
                      setCustomPath('');
                      setUploadedFile(f);
                    }}
                  />

                  {uploadedFile ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid var(--accent)',
                        background:
                          'color-mix(in srgb, var(--accent) 12%, var(--bg-input))',
                        fontSize: '0.82rem',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          minWidth: 0,
                        }}
                      >
                        <IconUpload
                          size={16}
                          style={{ flexShrink: 0, color: 'var(--accent)' }}
                          aria-hidden="true"
                        />
                        <span
                          style={{
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {uploadedFile.name}
                        </span>
                        {uploadedFileVersion ? (
                          <span
                            style={{
                              fontFamily: 'monospace',
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              flexShrink: 0,
                              color:
                                cleanCurVer &&
                                compareVersions(
                                  uploadedFileVersion,
                                  cleanCurVer,
                                ) > 0
                                  ? 'var(--running)'
                                  : 'var(--accent)',
                            }}
                          >
                            v{uploadedFileVersion}
                          </span>
                        ) : null}
                        <span
                          className="muted"
                          style={{ flexShrink: 0, fontSize: '0.76rem' }}
                        >
                          ({formatBytes(uploadedFile.size)})
                        </span>
                      </div>
                      <button
                        type="button"
                        className="instance-peek-modal__close-btn"
                        aria-label={t('common_close')}
                        onClick={() => setUploadedFile(null)}
                      >
                        <AppIcon name="close" size={14} />
                      </button>
                    </div>
                  ) : null}

                  {isNewerSelected && activeVersion ? (
                    <p
                      style={{
                        margin: 0,
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        color: 'var(--running)',
                      }}
                    >
                      {t(
                        'hybrid_rebuild_ready_upgrade',
                        cleanCurVer,
                        activeVersion,
                      )}
                    </p>
                  ) : isSameVersionSelected ? (
                    <p
                      className="muted"
                      style={{
                        margin: 0,
                        fontSize: '0.8rem',
                      }}
                    >
                      {t('hybrid_rebuild_same_version', cleanCurVer)}
                    </p>
                  ) : isOlderSelected && activeVersion ? (
                    <p
                      style={{
                        margin: 0,
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        whiteSpace: 'pre-line',
                        color: blockHybridDowngrade
                          ? 'color-mix(in srgb, var(--error) 88%, var(--text))'
                          : 'var(--accent)',
                      }}
                    >
                      {t(
                        blockHybridDowngrade
                          ? 'hybrid_rebuild_downgrade_blocked'
                          : 'hybrid_rebuild_downgrade_warn',
                        cleanCurVer,
                        activeVersion,
                      )}
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="server-update-dialog__progress">
                <div
                  className={
                    'server-update-dialog__status-card server-update-dialog__status-card--' +
                    (phase === 'error'
                      ? 'err'
                      : phase === 'done'
                        ? 'ok'
                        : 'work')
                  }
                >
                  <span className="server-update-dialog__status-text">
                    {phaseLabel()}
                  </span>
                </div>
                <div className="server-update-dialog__progress-block">
                  <div
                    className="server-update-dialog__progress-track fu-progress"
                    aria-hidden="true"
                  >
                    <div
                      className={
                        'fu-progress__bar' +
                        (phase === 'done'
                          ? ' fu-progress__bar--ok'
                          : phase === 'error'
                            ? ' fu-progress__bar--err'
                            : '')
                      }
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="fu-modal__footer server-update-dialog__footer">
            {!isProgressView ? (
              <>
                <CancelButton onClick={onClose} t={t} />
                <button
                  type="button"
                  className="btn btn--primary btn--with-icon"
                  disabled={
                    starting || serverRunning || !hasSource || isBlockedVersion
                  }
                  onClick={() => void handleStart()}
                >
                  <AppIcon name="update" size={16} />
                  {starting && uploadedFile
                    ? t('hybrid_rebuild_uploading')
                    : t('hybrid_rebuild_btn')}
                </button>
              </>
            ) : isRunning ? (
              <button
                type="button"
                className="btn btn--danger btn--with-icon"
                onClick={() => void handleStop()}
              >
                <AppIcon name="stop" size={16} />
                {t('about_factorio_update_dialog_stop')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--with-icon"
                onClick={onClose}
              >
                <AppIcon name="close" size={16} />
                {t('common_close')}
              </button>
            )}
          </div>
        </div>
      </ModalBackdrop>

      <ModalBackdrop
        open={browseOpen}
        id="hybridPathBrowseBackdrop"
        backdropClassName="fu-modal-backdrop--stacked"
        closeOnBackdropClick={false}
        onClose={closePathBrowser}
      >
        <div
          className="fu-modal instance-path-browse-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hybridPathBrowseHeading"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mod-install-dialog__header">
            <div className="mod-install-dialog__header-main">
              <div
                className="mod-install-dialog__header-icon-wrap"
                aria-hidden="true"
              >
                <AppIcon name="folder_open" size={18} />
              </div>
              <div className="mod-install-dialog__header-titles">
                <h2
                  className="mod-install-dialog__title"
                  id="hybridPathBrowseHeading"
                >
                  {t('instances_path_browser_title')}
                </h2>
              </div>
            </div>
          </div>

          <div className="fu-modal__body instance-path-browse-dialog__body">
            <div className="instance-path-browse-nav-card">
              <div className="instance-path-browse-toolbar">
                <button
                  type="button"
                  className="btn btn--secondary btn--compact btn--with-icon"
                  disabled={!browseParent || browseLoading}
                  onClick={() => void loadBrowsePath(browseParent)}
                >
                  <AppIcon name="arrow_upward" size={16} />
                  {t('instances_path_up_btn')}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--compact btn--with-icon"
                  disabled={browseLoading}
                  onClick={() => void loadBrowsePath('')}
                >
                  <AppIcon name="disk" size={16} />
                  {t('instances_path_disks_btn')}
                </button>
              </div>

              <div
                className={
                  'instance-path-browse-current' +
                  (browseFactorioOk === true
                    ? ' instance-path-browse-current--factorio'
                    : '')
                }
              >
                <AppIcon
                  name={
                    browseFactorioOk === true
                      ? 'folder_check'
                      : browseCurrent
                        ? 'folder_open'
                        : 'disk'
                  }
                  size={18}
                  className="instance-path-browse-current__icon"
                />
                <span className="instance-path-browse-current__path">
                  {browseCurrent || t('instances_path_locations')}
                </span>
                {browseFactorioOk === true ? (
                  <span className="instance-path-browse-current__badge">
                    {t('instances_path_factorio_ok')}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="instance-path-browse-list">
              {browseLoading ? (
                <div className="instance-path-browse-empty">
                  <AppIcon
                    name="folder"
                    size={28}
                    className="instance-path-browse-empty__icon"
                  />
                  <span>{t('tab_data_loading')}</span>
                </div>
              ) : !browseItems.length ? (
                <div className="instance-path-browse-empty">
                  <AppIcon
                    name="folder_open"
                    size={28}
                    className="instance-path-browse-empty__icon"
                  />
                  <span>{t('instances_path_empty')}</span>
                </div>
              ) : (
                browseItems.map((it, idx) => {
                  const path = String(it.path || '');
                  const name = String(it.name || path);
                  if (!path) return null;
                  return (
                    <button
                      key={path + idx}
                      type="button"
                      className="instance-path-browse-item"
                      onClick={() => void loadBrowsePath(path)}
                    >
                      <AppIcon
                        name={!browseCurrent ? 'disk' : 'folder'}
                        size={18}
                        className="instance-path-browse-item__icon"
                      />
                      <span className="instance-path-browse-item__label">
                        {name || path}
                      </span>
                      <IconChevronRight
                        size={16}
                        stroke={1.9}
                        className="instance-path-browse-item__chevron"
                        aria-hidden="true"
                      />
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="fu-modal__footer instance-path-browse-dialog__footer">
            <span
              className="instance-path-browse-dialog__footer-spacer"
              aria-hidden="true"
            />
            <CancelButton onClick={closePathBrowser} t={t} />
            <button
              type="button"
              className="btn btn--with-icon btn--primary"
              disabled={!browseCurrent}
              onClick={() => {
                setUploadedFile(null);
                setCustomPath(browseCurrent);
                closePathBrowser();
              }}
            >
              <AppIcon name="folder_check" size={16} />
              {t('instances_path_select_btn')}
            </button>
          </div>
        </div>
      </ModalBackdrop>
    </>
  );
}
