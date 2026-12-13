import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IconListCheck,
  IconDeviceFloppy,
  IconMessageCircle,
  IconPencil,
  IconSend,
  IconSpeakerphone,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { FccSwitch } from '../FccSwitch';
import { TabLoadingPlaceholder } from '../TabLoadingPlaceholder';
import { notifyErr, notifyOk } from '../../lib/notify';
import { GlobalChatInstallModal } from './GlobalChatInstallModal';
import { GlobalChatModPromoBanner } from './GlobalChatModPromoBanner';
import type { InstanceItem } from '../../types/instance';
import {
  DEFAULT_BROADCAST_COLOR,
  defaultGlobalChatDraft,
  type GlobalChatBroadcastLevel,
  type GlobalChatBroadcastPreset,
  type GlobalChatConfigResponse,
  type GlobalChatInstanceStatus,
} from '../../types/globalChat';

interface AnnouncementsTabProps {
  instances: InstanceItem[];
  t: (key: string, ...args: (string | number)[]) => string;
}

function makeBroadcastId(): string {
  return `bc_${Math.random().toString(36).slice(2, 10)}`;
}

export function AnnouncementsTab({ instances, t }: AnnouncementsTabProps) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [level, setLevel] = useState<GlobalChatBroadcastLevel>('warn');
  const [textColor, setTextColor] = useState(DEFAULT_BROADCAST_COLOR);
  const [ttlSec, setTtlSec] = useState(20);
  const colorSaveTimerRef = useRef<number | null>(null);
  const [target, setTarget] = useState('all');
  const [showBanner, setShowBanner] = useState(true);
  const [sendChat, setSendChat] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [presets, setPresets] = useState<GlobalChatBroadcastPreset[] | null>(
    null,
  );

  const { data, isLoading } = useQuery<GlobalChatConfigResponse>({
    queryKey: ['global-chat-config'],
    queryFn: () => api<GlobalChatConfigResponse>('/api/global-chat/config'),
    refetchInterval: 10_000,
  });

  useEffect(() => {
    return () => {
      if (colorSaveTimerRef.current !== null) {
        window.clearTimeout(colorSaveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (data?.config) {
      setPresets(data.config.broadcasts ?? []);
    }
  }, [data]);

  const broadcastMutation = useMutation({
    mutationFn: (payload: {
      title: string;
      message: string;
      level: GlobalChatBroadcastLevel;
      textColor: string;
      ttlSec: number;
      target: string;
      showBanner: boolean;
      sendChat: boolean;
    }) =>
      api<{ ok: boolean; deliveredCount: number }>(
        '/api/global-chat/broadcast',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: (res) => {
      notifyOk(
        t('global_chat_broadcast_sent', String(res.deliveredCount ?? 0)),
      );
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErr(msg || t('global_chat_broadcast_send_error'));
    },
  });

  const savePresetsMutation = useMutation({
    mutationFn: async (vars: {
      broadcasts: GlobalChatBroadcastPreset[];
      toast?: boolean;
    }) => {
      const base = data?.config ?? defaultGlobalChatDraft();
      return api<GlobalChatConfigResponse>('/api/global-chat/config', {
        method: 'PUT',
        body: JSON.stringify({
          ...base,
          broadcasts: vars.broadcasts,
        }),
      });
    },
    onSuccess: (res, vars) => {
      queryClient.setQueryData(['global-chat-config'], res);
      setPresets(res.config.broadcasts ?? []);
      if (vars.toast) {
        notifyOk(t('global_chat_broadcast_saved'));
      }
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErr(msg || t('global_chat_save_error'));
      if (data?.config) {
        setPresets(data.config.broadcasts ?? []);
      }
    },
  });

  const handleSendNow = () => {
    const cleanMsg = message.trim();
    if (
      !cleanMsg ||
      (!showBanner && !sendChat) ||
      broadcastMutation.isPending
    ) {
      return;
    }
    broadcastMutation.mutate({
      title: title.trim(),
      message: cleanMsg,
      level,
      textColor,
      ttlSec,
      target,
      showBanner,
      sendChat,
    });
  };

  const resetComposer = () => {
    setEditingId(null);
    setTitle('');
    setMessage('');
    setLevel('warn');
    setTextColor(DEFAULT_BROADCAST_COLOR);
    setTtlSec(20);
    setTarget('all');
    setShowBanner(true);
    setSendChat(true);
  };

  const startEditPreset = (preset: GlobalChatBroadcastPreset) => {
    setEditingId(preset.id);
    setTitle(preset.title);
    setMessage(preset.message);
    setLevel(preset.level);
    setTextColor(preset.textColor || DEFAULT_BROADCAST_COLOR);
    setTtlSec(preset.ttlSec);
    setTarget(preset.target || 'all');
    setShowBanner(preset.showBanner ?? true);
    setSendChat(preset.sendChat ?? true);
  };

  const handleSavePreset = () => {
    const cleanMsg = message.trim();
    if (
      !cleanMsg ||
      (!showBanner && !sendChat) ||
      savePresetsMutation.isPending
    ) {
      return;
    }
    const current = presets ?? [];
    const exists = editingId && current.some((b) => b.id === editingId);
    const nextBroadcasts: GlobalChatBroadcastPreset[] = exists
      ? current.map((b) =>
          b.id === editingId
            ? {
                ...b,
                title: title.trim(),
                message: cleanMsg,
                level,
                textColor,
                ttlSec,
                target,
                showBanner,
                sendChat,
              }
            : b,
        )
      : [
          ...current,
          {
            id: makeBroadcastId(),
            title: title.trim(),
            message: cleanMsg,
            level,
            textColor,
            ttlSec,
            target,
            showBanner,
            sendChat,
            autoRepeat: false,
            intervalMinutes: 60,
            skipWhenNoPlayers: true,
            lastAutoSentAt: 0,
          },
        ];
    setPresets(nextBroadcasts);
    if (exists) {
      resetComposer();
    }
    savePresetsMutation.mutate({ broadcasts: nextBroadcasts, toast: true });
  };

  const patchPreset = (
    id: string,
    patch: Partial<GlobalChatBroadcastPreset>,
    persist = false,
  ) => {
    const current = presets ?? [];
    const nextBroadcasts = current.map((b) =>
      b.id === id ? { ...b, ...patch } : b,
    );
    setPresets(nextBroadcasts);
    if (persist) {
      savePresetsMutation.mutate({ broadcasts: nextBroadcasts });
    }
  };

  const removePreset = (id: string) => {
    if (savePresetsMutation.isPending) return;
    const current = presets ?? [];
    const nextBroadcasts = current.filter((b) => b.id !== id);
    setPresets(nextBroadcasts);
    if (editingId === id) {
      resetComposer();
    }
    savePresetsMutation.mutate({ broadcasts: nextBroadcasts });
  };

  const channels = data?.config.channels ?? [];
  const activePresets = presets ?? [];

  const statusByInstance = useMemo(() => {
    const map = new Map<string, GlobalChatInstanceStatus>();
    for (const s of data?.statuses ?? []) {
      map.set(s.instanceId, s);
    }
    return map;
  }, [data]);

  const selectedServerIds = (() => {
    if (target.startsWith('instance:')) {
      const id = target.slice('instance:'.length).trim();
      return id ? [id] : [];
    }
    if (target.startsWith('instances:')) {
      return target
        .slice('instances:'.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [];
  })();

  const toggleServerTarget = (instanceId: string) => {
    const exists = selectedServerIds.includes(instanceId);
    const hasMod = statusByInstance.get(instanceId)?.state === 'installed';
    if (!exists && !hasMod) {
      const serverName =
        instances.find((i) => i.id === instanceId)?.name || instanceId;
      notifyErr(t('global_chat_mod_required_error', serverName));
      return;
    }
    if (target === 'all' || target.startsWith('channel:')) {
      setTarget(`instance:${instanceId}`);
      return;
    }
    const next = exists
      ? selectedServerIds.filter((id) => id !== instanceId)
      : [...selectedServerIds, instanceId];
    if (next.length === 0) {
      setTarget('all');
    } else if (next.length === 1) {
      setTarget(`instance:${next[0]}`);
    } else {
      setTarget(`instances:${next.join(',')}`);
    }
  };

  const formatTargetLabel = (tgt: string): string => {
    if (tgt.startsWith('channel:')) {
      const chId = tgt.slice('channel:'.length);
      const ch = channels.find((c) => c.id === chId);
      return t('global_chat_broadcast_target_channel', ch ? ch.name : chId);
    }
    if (tgt.startsWith('instances:')) {
      const ids = tgt
        .slice('instances:'.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const names = ids.map((id) => {
        const inst = instances.find((i) => i.id === id);
        return inst ? inst.name || id : id;
      });
      if (names.length <= 2) return names.join(', ');
      return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
    }
    if (tgt.startsWith('instance:')) {
      const iid = tgt.slice('instance:'.length);
      const inst = instances.find((i) => i.id === iid);
      return inst ? inst.name || iid : iid;
    }
    return t('global_chat_broadcast_target_all');
  };

  const formatTargetTooltip = (tgt: string): string | undefined => {
    if (!tgt.startsWith('instances:')) return undefined;
    return tgt
      .slice('instances:'.length)
      .split(',')
      .map((id) => {
        const clean = id.trim();
        const inst = instances.find((i) => i.id === clean);
        return inst ? inst.name || clean : clean;
      })
      .join(', ');
  };

  if (isLoading || presets === null) {
    return (
      <TabLoadingPlaceholder variant="form" label={t('tab_data_loading')} />
    );
  }

  return (
    <div
      id="settingsAnnouncementsPanel"
      className="settings-sub-panel"
      role="tabpanel"
      aria-labelledby="settingsSubTabAnnouncementsBtn"
    >
      <GlobalChatModPromoBanner
        statuses={data?.statuses}
        onInstallClick={() => setInstallModalOpen(true)}
        t={t}
      />
      <div className="settings-grid global-chat-grid announcements-grid">
        {/* ── Composer Card ── */}
        <div className="settings-col">
          <div className="settings-card announcements-composer-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconSpeakerphone size={18} />
                <span>
                  {editingId
                    ? t('global_chat_broadcast_edit_title')
                    : t('global_chat_broadcast_composer_title')}
                </span>
              </span>
            </div>
            <div className="settings-card__body">
              <div className="global-chat-bc-form">
                <div className="global-chat-bc-row">
                  <input
                    type="text"
                    className="input global-chat-bc-title"
                    maxLength={80}
                    value={title}
                    placeholder={t('global_chat_broadcast_title_placeholder')}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <select
                    className="input global-chat-bc-select"
                    value={level}
                    onChange={(e) =>
                      setLevel(e.target.value as GlobalChatBroadcastLevel)
                    }
                  >
                    <option value="info">
                      {t('global_chat_broadcast_level_info')}
                    </option>
                    <option value="warn">
                      {t('global_chat_broadcast_level_warn')}
                    </option>
                    <option value="critical">
                      {t('global_chat_broadcast_level_critical')}
                    </option>
                  </select>
                  <select
                    className="input global-chat-bc-select"
                    value={ttlSec}
                    disabled={!showBanner}
                    onChange={(e) =>
                      setTtlSec(parseInt(e.target.value, 10) || 0)
                    }
                  >
                    <option value={10}>10s</option>
                    <option value={20}>20s</option>
                    <option value={30}>30s</option>
                    <option value={60}>60s</option>
                    <option value={0}>
                      {t('global_chat_broadcast_ttl_sticky')}
                    </option>
                  </select>
                  <label
                    className="global-chat-color-picker global-chat-bc-color-picker"
                    title={t('global_chat_broadcast_color_label')}
                  >
                    <input
                      type="color"
                      id="inpGcBcTextColor"
                      value={textColor}
                      onChange={(e) =>
                        setTextColor(e.target.value.toUpperCase())
                      }
                    />
                    <span>{textColor}</span>
                  </label>
                </div>

                <div className="global-chat-bc-targets">
                  <span className="global-chat-bc-targets__label">
                    {t('global_chat_broadcast_delivery_label')}:
                  </span>
                  <div className="global-chat-bc-mode-pills">
                    <button
                      type="button"
                      id="btnGcBcComposerBanner"
                      aria-pressed={showBanner}
                      className={
                        'global-chat-bc-mode-pill' +
                        (showBanner ? ' global-chat-bc-mode-pill--active' : '')
                      }
                      onClick={() => {
                        const next = !showBanner;
                        setShowBanner(next);
                        if (!next && !sendChat) setSendChat(true);
                      }}
                    >
                      <IconSpeakerphone size={14} />
                      <span>{t('global_chat_broadcast_banner_toggle')}</span>
                    </button>
                    <button
                      type="button"
                      id="btnGcBcComposerChat"
                      aria-pressed={sendChat}
                      className={
                        'global-chat-bc-mode-pill' +
                        (sendChat ? ' global-chat-bc-mode-pill--active' : '')
                      }
                      onClick={() => {
                        const next = !sendChat;
                        setSendChat(next);
                        if (!next && !showBanner) setShowBanner(true);
                      }}
                    >
                      <IconMessageCircle size={14} />
                      <span>{t('global_chat_broadcast_chat_toggle')}</span>
                    </button>
                  </div>
                </div>

                <div className="global-chat-bc-targets">
                  <span className="global-chat-bc-targets__label">
                    {t('global_chat_broadcast_targets_label')}:
                  </span>
                  <div className="global-chat-channel-servers">
                    <button
                      type="button"
                      className={
                        'global-chat-server-chip' +
                        (target === 'all'
                          ? ' global-chat-server-chip--selected'
                          : '')
                      }
                      onClick={() => setTarget('all')}
                    >
                      {t('global_chat_broadcast_target_all')}
                    </button>
                    {channels.map((ch) => {
                      const chTarget = `channel:${ch.id}`;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          className={
                            'global-chat-server-chip' +
                            (target === chTarget
                              ? ' global-chat-server-chip--selected'
                              : '')
                          }
                          onClick={() => setTarget(chTarget)}
                        >
                          {t('global_chat_broadcast_target_channel', ch.name)}
                        </button>
                      );
                    })}
                    {instances.map((inst) => {
                      const selected = selectedServerIds.includes(inst.id);
                      const hasMod =
                        statusByInstance.get(inst.id)?.state === 'installed';
                      const blocked = !hasMod && !selected;
                      return (
                        <button
                          key={inst.id}
                          type="button"
                          aria-disabled={blocked}
                          className={
                            'global-chat-server-chip' +
                            (selected
                              ? ' global-chat-server-chip--selected'
                              : '') +
                            (blocked ? ' global-chat-server-chip--no-mod' : '')
                          }
                          title={
                            blocked
                              ? t(
                                  'global_chat_mod_required_error',
                                  inst.name || inst.id,
                                )
                              : inst.name
                          }
                          onClick={() => toggleServerTarget(inst.id)}
                        >
                          {inst.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <textarea
                  className="input global-chat-bc-textarea global-chat-bc-textarea--tall"
                  rows={5}
                  maxLength={500}
                  value={message}
                  placeholder={t('global_chat_broadcast_message_placeholder')}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </div>
            </div>
            <div className="settings-card__footer">
              <div className="settings-card__footer-btns">
                {editingId ? (
                  <button
                    type="button"
                    id="btnCancelBroadcastEdit"
                    className="btn btn--secondary btn--with-icon"
                    onClick={resetComposer}
                  >
                    <IconX size={16} />
                    <span>{t('common_cancel')}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  id="btnSendGlobalBroadcast"
                  className="btn btn--with-icon"
                  disabled={
                    !message.trim() ||
                    (!showBanner && !sendChat) ||
                    broadcastMutation.isPending
                  }
                  onClick={handleSendNow}
                >
                  <IconSend size={16} />
                  <span>{t('global_chat_broadcast_send_btn')}</span>
                </button>
                <button
                  type="button"
                  id="btnSaveBroadcastPreset"
                  className="btn btn--secondary btn--with-icon"
                  disabled={
                    !message.trim() ||
                    (!showBanner && !sendChat) ||
                    savePresetsMutation.isPending
                  }
                  onClick={handleSavePreset}
                >
                  <IconDeviceFloppy size={16} />
                  <span>{t('global_chat_broadcast_save_preset_btn')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ── Saved & Scheduled Announcements Card ── */}
        <div className="settings-col announcements-list-col">
          <div className="settings-card announcements-list-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconListCheck size={18} />
                <span>{t('global_chat_broadcast_title')}</span>
              </span>
              <div className="settings-card__meta">
                <span className="global-chat-bc-presets-count">
                  {activePresets.length}
                </span>
              </div>
            </div>
            <div className="settings-card__body">
              {activePresets.length === 0 ? (
                <div className="global-chat-bc-presets-empty">
                  {t('global_chat_broadcast_presets_empty')}
                </div>
              ) : (
                <div className="global-chat-bc-presets global-chat-bc-presets--tab">
                  {activePresets.map((preset) => (
                    <div
                      key={preset.id}
                      className={
                        'global-chat-bc-preset' +
                        (editingId === preset.id
                          ? ' global-chat-bc-preset--editing'
                          : '')
                      }
                    >
                      <div className="global-chat-bc-preset__top">
                        <span
                          className={`global-chat-bc-dot global-chat-bc-dot--${preset.level}`}
                        />
                        <span className="global-chat-bc-preset__title">
                          {preset.title ||
                            preset.message.slice(0, 48) ||
                            t('global_chat_broadcast_untitled')}
                        </span>
                        <span
                          className="global-chat-bc-preset__target"
                          title={formatTargetTooltip(preset.target)}
                        >
                          {formatTargetLabel(preset.target)}
                        </span>
                        <button
                          type="button"
                          className="btn btn--sm btn--icon"
                          title={t('global_chat_broadcast_edit_btn')}
                          disabled={savePresetsMutation.isPending}
                          onClick={() => startEditPreset(preset)}
                        >
                          <IconPencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm btn--icon"
                          title={t('global_chat_broadcast_send_btn')}
                          disabled={
                            !preset.message.trim() ||
                            broadcastMutation.isPending
                          }
                          onClick={() =>
                            broadcastMutation.mutate({
                              title: preset.title,
                              message: preset.message,
                              level: preset.level,
                              textColor:
                                preset.textColor || DEFAULT_BROADCAST_COLOR,
                              ttlSec: preset.ttlSec,
                              target: preset.target,
                              showBanner: preset.showBanner ?? true,
                              sendChat: preset.sendChat ?? true,
                            })
                          }
                        >
                          <IconSend size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn--danger btn--sm btn--icon"
                          title={t('global_chat_broadcast_delete_btn')}
                          disabled={savePresetsMutation.isPending}
                          onClick={() => removePreset(preset.id)}
                        >
                          <IconTrash size={14} />
                        </button>
                      </div>

                      {preset.title ? (
                        <div
                          className="global-chat-bc-preset__msg"
                          style={{
                            color: preset.textColor || DEFAULT_BROADCAST_COLOR,
                          }}
                        >
                          {preset.message}
                        </div>
                      ) : null}

                      <div className="global-chat-bc-preset__controls">
                        <div className="global-chat-bc-mode-pills">
                          <button
                            type="button"
                            id={`btnGcBcBanner_${preset.id}`}
                            aria-pressed={preset.showBanner ?? true}
                            disabled={savePresetsMutation.isPending}
                            className={
                              'global-chat-bc-mode-pill global-chat-bc-mode-pill--sm' +
                              ((preset.showBanner ?? true)
                                ? ' global-chat-bc-mode-pill--active'
                                : '')
                            }
                            onClick={() => {
                              const nextBanner = !(preset.showBanner ?? true);
                              const currentChat = preset.sendChat ?? true;
                              patchPreset(
                                preset.id,
                                {
                                  showBanner: nextBanner,
                                  ...(nextBanner || currentChat
                                    ? {}
                                    : { sendChat: true }),
                                },
                                true,
                              );
                            }}
                          >
                            <IconSpeakerphone size={13} />
                            <span>
                              {t('global_chat_broadcast_banner_toggle')}
                            </span>
                          </button>
                          <button
                            type="button"
                            id={`btnGcBcChat_${preset.id}`}
                            aria-pressed={preset.sendChat ?? true}
                            disabled={savePresetsMutation.isPending}
                            className={
                              'global-chat-bc-mode-pill global-chat-bc-mode-pill--sm' +
                              ((preset.sendChat ?? true)
                                ? ' global-chat-bc-mode-pill--active'
                                : '')
                            }
                            onClick={() => {
                              const nextChat = !(preset.sendChat ?? true);
                              const currentBanner = preset.showBanner ?? true;
                              patchPreset(
                                preset.id,
                                {
                                  sendChat: nextChat,
                                  ...(nextChat || currentBanner
                                    ? {}
                                    : { showBanner: true }),
                                },
                                true,
                              );
                            }}
                          >
                            <IconMessageCircle size={13} />
                            <span>
                              {t('global_chat_broadcast_chat_toggle')}
                            </span>
                          </button>
                          <label
                            className="global-chat-color-picker global-chat-color-picker--sm"
                            title={t('global_chat_broadcast_color_label')}
                          >
                            <input
                              type="color"
                              id={`inpGcBcColor_${preset.id}`}
                              value={
                                preset.textColor || DEFAULT_BROADCAST_COLOR
                              }
                              onChange={(e) => {
                                const nextHex = e.target.value.toUpperCase();
                                const nextList = (presets ?? []).map((b) =>
                                  b.id === preset.id
                                    ? { ...b, textColor: nextHex }
                                    : b,
                                );
                                setPresets(nextList);
                                if (colorSaveTimerRef.current !== null) {
                                  window.clearTimeout(
                                    colorSaveTimerRef.current,
                                  );
                                }
                                colorSaveTimerRef.current = window.setTimeout(
                                  () => {
                                    colorSaveTimerRef.current = null;
                                    savePresetsMutation.mutate({
                                      broadcasts: nextList,
                                    });
                                  },
                                  350,
                                );
                              }}
                            />
                            <span>
                              {preset.textColor || DEFAULT_BROADCAST_COLOR}
                            </span>
                          </label>
                        </div>

                        <div className="global-chat-bc-preset__sched">
                          <label className="global-chat-bc-sched-toggle">
                            <FccSwitch
                              id={`chkGcBcRepeat_${preset.id}`}
                              checked={preset.autoRepeat}
                              disabled={savePresetsMutation.isPending}
                              onChange={(checked) =>
                                patchPreset(
                                  preset.id,
                                  {
                                    autoRepeat: checked,
                                    lastAutoSentAt: Date.now(),
                                  },
                                  true,
                                )
                              }
                            />
                            <span>
                              {t('global_chat_broadcast_repeat_label')}
                            </span>
                          </label>
                          <input
                            type="number"
                            className="input global-chat-bc-interval"
                            min={1}
                            max={1440}
                            disabled={!preset.autoRepeat}
                            value={preset.intervalMinutes}
                            onChange={(e) =>
                              patchPreset(preset.id, {
                                intervalMinutes: Math.max(
                                  1,
                                  Math.min(
                                    1440,
                                    parseInt(e.target.value, 10) || 60,
                                  ),
                                ),
                                lastAutoSentAt: Date.now(),
                              })
                            }
                            onBlur={() =>
                              savePresetsMutation.mutate({
                                broadcasts: activePresets,
                              })
                            }
                          />
                          <span className="global-chat-bc-sched-unit">
                            {t('global_chat_broadcast_min_suffix')}
                          </span>
                          <label className="global-chat-bc-sched-toggle">
                            <FccSwitch
                              id={`chkGcBcSkipEmpty_${preset.id}`}
                              checked={preset.skipWhenNoPlayers}
                              disabled={
                                !preset.autoRepeat ||
                                savePresetsMutation.isPending
                              }
                              onChange={(checked) =>
                                patchPreset(
                                  preset.id,
                                  {
                                    skipWhenNoPlayers: checked,
                                  },
                                  true,
                                )
                              }
                            />
                            <span>{t('global_chat_broadcast_skip_empty')}</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <GlobalChatInstallModal
        opened={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        instances={instances}
        statuses={data?.statuses}
        t={t}
      />
    </div>
  );
}
