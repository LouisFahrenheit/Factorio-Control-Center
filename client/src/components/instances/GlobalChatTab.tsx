import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IconDeviceFloppy,
  IconDownload,
  IconMessageCircle,
  IconMessages,
  IconPlus,
  IconRotateClockwise,
  IconSend,
  IconServer,
  IconTrash,
  IconUsersGroup,
} from '@tabler/icons-react';
import { api } from '../../api/client';
import { FccSwitch } from '../FccSwitch';
import { TabLoadingPlaceholder } from '../TabLoadingPlaceholder';
import { notifyErr, notifyOk } from '../../lib/notify';
import { GlobalChatInstallModal } from './GlobalChatInstallModal';
import { GlobalChatModPromoBanner } from './GlobalChatModPromoBanner';
import type { InstanceItem } from '../../types/instance';
import {
  defaultGlobalChatDraft,
  type GlobalChatChannel,
  type GlobalChatConfig,
  type GlobalChatConfigResponse,
  type GlobalChatInstanceStatus,
  type GlobalChatServerMeta,
} from '../../types/globalChat';

interface GlobalChatFeedEntry {
  id: string;
  ts: string;
  channelId: string;
  channelName: string;
  chatColor: string;
  instanceId: string;
  tag: string;
  tagColor: string;
  author: string;
  message: string;
}

interface GlobalChatFeedResponse {
  ok: boolean;
  entries: GlobalChatFeedEntry[];
}

function formatFeedTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

interface GlobalChatTabProps {
  instances: InstanceItem[];
  t: (key: string, ...args: (string | number)[]) => string;
}

const DEFAULT_CHAT_COLOR = '#FF9F43';
const DEFAULT_TAG_PALETTE = [
  '#38BDF8',
  '#34D399',
  '#F472B6',
  '#FBBF24',
  '#A78BFA',
  '#2DD4BF',
  '#FB7185',
  '#60A5FA',
  '#A3E635',
  '#F59E0B',
  '#22D3EE',
  '#E879F9',
] as const;

function defaultTagColorByIndex(index: number): string {
  const safeIdx = index >= 0 ? index : 0;
  return DEFAULT_TAG_PALETTE[safeIdx % DEFAULT_TAG_PALETTE.length];
}

function makeChannelId(): string {
  return `ch_${Math.random().toString(36).slice(2, 10)}`;
}

export function GlobalChatTab({ instances, t }: GlobalChatTabProps) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<GlobalChatConfig | null>(null);
  const [dirty, setDirty] = useState(false);
  const [feedChannelFilter, setFeedChannelFilter] = useState('');
  const [sendChannelId, setSendChannelId] = useState('');
  const [sendText, setSendText] = useState('');
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const feedBoxRef = useRef<HTMLDivElement>(null);

  const { data, isLoading } = useQuery<GlobalChatConfigResponse>({
    queryKey: ['global-chat-config'],
    queryFn: () => api<GlobalChatConfigResponse>('/api/global-chat/config'),
    refetchInterval: 10_000,
  });

  const { data: feedData } = useQuery<GlobalChatFeedResponse>({
    queryKey: ['global-chat-feed', feedChannelFilter],
    queryFn: () =>
      api<GlobalChatFeedResponse>(
        feedChannelFilter
          ? `/api/global-chat/feed?channelId=${encodeURIComponent(feedChannelFilter)}`
          : '/api/global-chat/feed',
      ),
    refetchInterval: 3_000,
  });

  const savedEnabledChannels = useMemo(
    () => (data?.config.channels ?? []).filter((ch) => ch.enabled),
    [data],
  );

  const effectiveSendChannelId = useMemo(() => {
    if (feedChannelFilter) {
      return savedEnabledChannels.some((ch) => ch.id === feedChannelFilter)
        ? feedChannelFilter
        : '';
    }
    if (
      sendChannelId &&
      savedEnabledChannels.some((ch) => ch.id === sendChannelId)
    ) {
      return sendChannelId;
    }
    return savedEnabledChannels[0]?.id ?? '';
  }, [feedChannelFilter, sendChannelId, savedEnabledChannels]);

  const sendMutation = useMutation({
    mutationFn: (payload: { channelId: string; message: string }) =>
      api<{ ok: boolean; entry?: GlobalChatFeedEntry }>(
        '/api/global-chat/send',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: (res) => {
      setSendText('');
      const entry = res.entry;
      if (entry) {
        queryClient.setQueryData<GlobalChatFeedResponse>(
          ['global-chat-feed', feedChannelFilter],
          (prev) => {
            if (!prev) return { ok: true, entries: [entry] };
            if (feedChannelFilter && entry.channelId !== feedChannelFilter) {
              return prev;
            }
            return { ...prev, entries: [...prev.entries, entry] };
          },
        );
      }
      void queryClient.invalidateQueries({ queryKey: ['global-chat-feed'] });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErr(msg || t('global_chat_send_error'));
    },
  });

  const handlePanelSend = () => {
    const trimmed = sendText.trim();
    if (!trimmed || !effectiveSendChannelId || sendMutation.isPending) return;
    sendMutation.mutate({
      channelId: effectiveSendChannelId,
      message: trimmed,
    });
  };

  const feedEntries = feedData?.entries ?? [];

  useEffect(() => {
    const el = feedBoxRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [feedEntries.length]);

  useEffect(() => {
    if (data?.config && !dirty) {
      setDraft(data.config);
    }
  }, [data, dirty]);

  const statusByInstance = useMemo(() => {
    const map = new Map<string, GlobalChatInstanceStatus>();
    for (const s of data?.statuses ?? []) {
      map.set(s.instanceId, s);
    }
    return map;
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: (payload: GlobalChatConfig) =>
      api<GlobalChatConfigResponse>('/api/global-chat/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(['global-chat-config'], res);
      setDraft(res.config);
      setDirty(false);
      notifyOk(t('global_chat_saved'));
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErr(msg || t('global_chat_save_error'));
    },
  });

  const updateDraft = (
    updater: (prev: GlobalChatConfig) => GlobalChatConfig,
  ) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  };

  const addChannel = () => {
    updateDraft((prev) => ({
      ...prev,
      channels: [
        ...prev.channels,
        {
          id: makeChannelId(),
          name: `${t('global_chat_channel_default_name')} ${prev.channels.length + 1}`,
          enabled: true,
          chatColor: DEFAULT_CHAT_COLOR,
          instanceIds: [],
        },
      ],
    }));
  };

  const removeChannel = (channelId: string) => {
    updateDraft((prev) => ({
      ...prev,
      channels: prev.channels.filter((ch) => ch.id !== channelId),
    }));
  };

  const patchChannel = (
    channelId: string,
    patch: Partial<GlobalChatChannel>,
  ) => {
    updateDraft((prev) => ({
      ...prev,
      channels: prev.channels.map((ch) =>
        ch.id === channelId ? { ...ch, ...patch } : ch,
      ),
    }));
  };

  // Enforce 1 server <= 1 channel: adding a server removes it from any other channel
  const toggleChannelInstance = (channelId: string, instanceId: string) => {
    const target = draft?.channels.find((ch) => ch.id === channelId);
    const alreadyIn = target?.instanceIds.includes(instanceId) ?? false;
    const hasMod = statusByInstance.get(instanceId)?.state === 'installed';
    if (!alreadyIn && !hasMod) {
      const serverName =
        instances.find((i) => i.id === instanceId)?.name || instanceId;
      notifyErr(t('global_chat_mod_required_error', serverName));
      return;
    }
    updateDraft((prev) => {
      const target = prev.channels.find((ch) => ch.id === channelId);
      const alreadyIn = target?.instanceIds.includes(instanceId) ?? false;
      return {
        ...prev,
        channels: prev.channels.map((ch) => {
          if (ch.id === channelId) {
            return {
              ...ch,
              instanceIds: alreadyIn
                ? ch.instanceIds.filter((id) => id !== instanceId)
                : [...ch.instanceIds, instanceId],
            };
          }
          if (!alreadyIn && ch.instanceIds.includes(instanceId)) {
            return {
              ...ch,
              instanceIds: ch.instanceIds.filter((id) => id !== instanceId),
            };
          }
          return ch;
        }),
      };
    });
  };

  const patchServerMeta = (
    instanceId: string,
    fallbackColor: string,
    patch: Partial<GlobalChatServerMeta>,
  ) => {
    updateDraft((prev) => {
      const current = prev.serverMeta[instanceId] ?? {
        tag: '',
        color: fallbackColor,
      };
      return {
        ...prev,
        serverMeta: {
          ...prev.serverMeta,
          [instanceId]: { ...current, ...patch },
        },
      };
    });
  };

  const resetSettings = () => {
    if (!window.confirm(t('global_chat_reset_confirm'))) return;
    saveMutation.mutate({
      ...defaultGlobalChatDraft(),
      broadcasts: data?.config.broadcasts ?? [],
    });
  };

  if (isLoading || !draft) {
    return (
      <TabLoadingPlaceholder variant="form" label={t('tab_data_loading')} />
    );
  }

  return (
    <div
      id="settingsGlobalChatPanel"
      className="settings-sub-panel"
      role="tabpanel"
      aria-labelledby="settingsSubTabGlobalChatBtn"
    >
      <GlobalChatModPromoBanner
        statuses={data?.statuses}
        onInstallClick={() => setInstallModalOpen(true)}
        t={t}
      />
      <div className="settings-grid global-chat-grid">
        <div className="settings-col">
          {/* ── General & Mod Status ── */}
          <div className="settings-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconMessages size={18} />
                <span>{t('global_chat_general_title')}</span>
              </span>
            </div>
            <div className="settings-card__body">
              <div className="global-chat-toggles-grid">
                <div className="settings-toggle-row">
                  <label
                    htmlFor="chkGlobalChatEnabled"
                    className="settings-toggle-row__content"
                  >
                    <span className="settings-toggle-row__label">
                      {t('global_chat_enabled_label')}
                    </span>
                    <span className="settings-toggle-row__hint">
                      {t('global_chat_enabled_hint')}
                    </span>
                  </label>
                  <FccSwitch
                    id="chkGlobalChatEnabled"
                    checked={draft.enabled}
                    onChange={(checked) =>
                      updateDraft((prev) => ({ ...prev, enabled: checked }))
                    }
                  />
                </div>

                <div className="settings-toggle-row">
                  <label
                    htmlFor="chkGlobalChatAllowPm"
                    className="settings-toggle-row__content"
                  >
                    <span className="settings-toggle-row__label">
                      {t('global_chat_allow_pm_label')}
                    </span>
                    <span className="settings-toggle-row__hint">
                      {t('global_chat_allow_pm_hint')}
                    </span>
                  </label>
                  <FccSwitch
                    id="chkGlobalChatAllowPm"
                    checked={draft.allowPm}
                    onChange={(checked) =>
                      updateDraft((prev) => ({ ...prev, allowPm: checked }))
                    }
                  />
                </div>
              </div>

              <div className="global-chat-limits-grid">
                <div className="settings-field">
                  <label
                    htmlFor="inpGcRateMax"
                    className="settings-field__label"
                  >
                    {t('global_chat_rate_max_label')}
                  </label>
                  <input
                    id="inpGcRateMax"
                    type="number"
                    className="input"
                    min={1}
                    max={30}
                    value={draft.rateLimitMax}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        rateLimitMax: parseInt(e.target.value, 10) || 4,
                      }))
                    }
                  />
                </div>

                <div className="settings-field">
                  <label
                    htmlFor="inpGcRateWindow"
                    className="settings-field__label"
                  >
                    {t('global_chat_rate_window_label')}
                  </label>
                  <input
                    id="inpGcRateWindow"
                    type="number"
                    className="input"
                    min={1}
                    max={60}
                    value={draft.rateLimitWindowSec}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        rateLimitWindowSec: parseInt(e.target.value, 10) || 5,
                      }))
                    }
                  />
                </div>

                <div className="settings-field">
                  <label
                    htmlFor="inpGcMaxLen"
                    className="settings-field__label"
                  >
                    {t('global_chat_max_len_label')}
                  </label>
                  <input
                    id="inpGcMaxLen"
                    type="number"
                    className="input"
                    min={50}
                    max={350}
                    value={draft.maxMessageLength}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        maxMessageLength: parseInt(e.target.value, 10) || 300,
                      }))
                    }
                  />
                </div>

                <div className="settings-field">
                  <label
                    htmlFor="inpGcPanelTag"
                    className="settings-field__label"
                  >
                    {t('global_chat_panel_tag_label')}
                  </label>
                  <input
                    id="inpGcPanelTag"
                    type="text"
                    className="input"
                    maxLength={8}
                    placeholder="FCC"
                    value={draft.panelTag}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        panelTag: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
            </div>
            <div className="settings-card__footer">
              <div className="settings-card__footer-btns">
                <button
                  type="button"
                  id="btnInstallGlobalChatMod"
                  className="btn btn--secondary btn--with-icon"
                  disabled={instances.length === 0}
                  onClick={() => setInstallModalOpen(true)}
                >
                  <IconDownload size={16} />
                  <span>{t('global_chat_install_btn')}</span>
                </button>
                <button
                  type="button"
                  id="btnAddGlobalChatChannel"
                  className="btn btn--secondary btn--with-icon"
                  onClick={addChannel}
                >
                  <IconPlus size={16} />
                  <span>{t('global_chat_add_channel_btn')}</span>
                </button>
                <button
                  type="button"
                  id="btnResetGlobalChatSettings"
                  className="btn btn--secondary btn--with-icon"
                  disabled={saveMutation.isPending}
                  onClick={resetSettings}
                >
                  <IconRotateClockwise size={16} />
                  <span>{t('global_chat_reset_btn')}</span>
                </button>
                <button
                  type="button"
                  id="btnSaveGlobalChatSettings"
                  className={
                    'btn btn--with-icon' +
                    (dirty ? ' btn--update-available' : '')
                  }
                  disabled={saveMutation.isPending}
                  onClick={() => saveMutation.mutate(draft)}
                >
                  <IconDeviceFloppy size={16} />
                  <span>{t('global_chat_save_btn')}</span>
                </button>
              </div>
            </div>
          </div>

          {/* ── Channels ── */}
          <div className="settings-card global-chat-stretch-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconUsersGroup size={18} />
                <span>{t('global_chat_channels_title')}</span>
              </span>
            </div>
            <div className="settings-card__body">
              {draft.channels.length === 0 ? (
                <div className="global-chat-empty">
                  {t('global_chat_channels_empty')}
                </div>
              ) : (
                <div className="global-chat-channels-list">
                  {draft.channels.map((ch) => {
                    const sampleServerId = ch.instanceIds[0];
                    const sampleServerIdx = sampleServerId
                      ? instances.findIndex((i) => i.id === sampleServerId)
                      : 0;
                    const sampleMeta = sampleServerId
                      ? draft.serverMeta[sampleServerId]
                      : undefined;
                    const sampleTag = sampleMeta?.tag || 'SA';
                    const sampleTagColor =
                      sampleMeta?.color ||
                      defaultTagColorByIndex(sampleServerIdx);

                    return (
                      <div key={ch.id} className="global-chat-channel-card">
                        <div className="global-chat-channel-card__top">
                          <input
                            type="text"
                            className="input global-chat-channel-card__name"
                            maxLength={48}
                            value={ch.name}
                            placeholder={t(
                              'global_chat_channel_name_placeholder',
                            )}
                            onChange={(e) =>
                              patchChannel(ch.id, { name: e.target.value })
                            }
                          />

                          <label
                            className="global-chat-color-picker"
                            title={t('global_chat_color_label')}
                          >
                            <input
                              type="color"
                              value={ch.chatColor}
                              onChange={(e) =>
                                patchChannel(ch.id, {
                                  chatColor: e.target.value.toUpperCase(),
                                })
                              }
                            />
                            <span>{ch.chatColor}</span>
                          </label>

                          <FccSwitch
                            id={`chkGcChannel_${ch.id}`}
                            checked={ch.enabled}
                            onChange={(checked) =>
                              patchChannel(ch.id, { enabled: checked })
                            }
                          />

                          <button
                            type="button"
                            className="btn btn--danger btn--sm btn--icon"
                            title={t('global_chat_delete_channel_btn')}
                            onClick={() => removeChannel(ch.id)}
                          >
                            <IconTrash size={15} />
                          </button>
                        </div>

                        <div className="global-chat-preview">
                          <span style={{ color: sampleTagColor }}>
                            [{sampleTag}]
                          </span>{' '}
                          <span style={{ color: ch.chatColor }}>
                            Engineer: {t('global_chat_preview_sample')}
                          </span>
                        </div>

                        <div className="global-chat-channel-servers">
                          {instances.map((inst) => {
                            const selected = ch.instanceIds.includes(inst.id);
                            const hasMod =
                              statusByInstance.get(inst.id)?.state ===
                              'installed';
                            const otherCh = draft.channels.find(
                              (o) =>
                                o.id !== ch.id &&
                                o.instanceIds.includes(inst.id),
                            );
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
                                  (blocked
                                    ? ' global-chat-server-chip--no-mod'
                                    : '')
                                }
                                title={
                                  blocked
                                    ? t(
                                        'global_chat_mod_required_error',
                                        inst.name || inst.id,
                                      )
                                    : otherCh
                                      ? t(
                                          'global_chat_server_in_other_channel',
                                          otherCh.name,
                                        )
                                      : inst.name
                                }
                                onClick={() =>
                                  toggleChannelInstance(ch.id, inst.id)
                                }
                              >
                                <span>{inst.name}</span>
                                {otherCh ? (
                                  <span className="global-chat-server-chip__other">
                                    ({otherCh.name})
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="settings-col">
          {/* ── Global Chat Live Feed ── */}
          <div className="settings-card global-chat-stretch-card global-chat-feed-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconMessageCircle size={18} />
                <span>{t('global_chat_feed_title')}</span>
              </span>
              {draft.channels.length > 1 ? (
                <div className="settings-card__meta global-chat-feed-controls">
                  <select
                    className="input global-chat-feed-select"
                    value={feedChannelFilter}
                    onChange={(e) => setFeedChannelFilter(e.target.value)}
                  >
                    <option value="">
                      {t('global_chat_feed_all_channels')}
                    </option>
                    {draft.channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
            <div className="settings-card__body">
              <div ref={feedBoxRef} className="global-chat-feed-box">
                {feedEntries.length === 0 ? (
                  <div className="global-chat-feed-empty">
                    {t('global_chat_feed_empty')}
                  </div>
                ) : (
                  feedEntries.map((entry) => (
                    <div key={entry.id} className="global-chat-feed-line">
                      <span className="global-chat-feed-time">
                        {formatFeedTime(entry.ts)}
                      </span>{' '}
                      <span style={{ color: entry.tagColor }}>
                        [{entry.tag}]
                      </span>{' '}
                      <span style={{ color: entry.chatColor }}>
                        {entry.author}: {entry.message}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div className="global-chat-feed-compose">
                {savedEnabledChannels.length > 1 && !feedChannelFilter ? (
                  <select
                    className="input global-chat-feed-channel-pick"
                    value={effectiveSendChannelId}
                    onChange={(e) => setSendChannelId(e.target.value)}
                    disabled={!data?.config.enabled}
                  >
                    {savedEnabledChannels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <input
                  type="text"
                  className="input global-chat-feed-input"
                  maxLength={draft.maxMessageLength}
                  value={sendText}
                  disabled={
                    !data?.config.enabled ||
                    savedEnabledChannels.length === 0 ||
                    sendMutation.isPending
                  }
                  placeholder={
                    data?.config.enabled && savedEnabledChannels.length > 0
                      ? t('global_chat_send_placeholder')
                      : t('global_chat_send_disabled_placeholder')
                  }
                  onChange={(e) => setSendText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handlePanelSend();
                    }
                  }}
                />
                <button
                  type="button"
                  id="btnSendGlobalChatPanel"
                  className="btn btn--sm btn--with-icon"
                  disabled={
                    !data?.config.enabled ||
                    !effectiveSendChannelId ||
                    !sendText.trim() ||
                    sendMutation.isPending
                  }
                  onClick={handlePanelSend}
                >
                  <IconSend size={15} />
                  <span>{t('global_chat_send_btn')}</span>
                </button>
              </div>
            </div>
          </div>

          {/* ── Server Tags & Mod Status ── */}
          <div className="settings-card">
            <div className="settings-card__header">
              <span className="settings-card__title">
                <IconServer size={18} />
                <span>{t('global_chat_servers_title')}</span>
              </span>
            </div>
            <div className="settings-card__body">
              {instances.length === 0 ? (
                <div className="global-chat-empty">
                  {t('global_chat_no_servers')}
                </div>
              ) : (
                <div className="global-chat-servers-table">
                  {instances.map((inst, idx) => {
                    const defaultColor = defaultTagColorByIndex(idx);
                    const meta = draft.serverMeta[inst.id] ?? {
                      tag: '',
                      color: defaultColor,
                    };
                    const status = statusByInstance.get(inst.id);
                    const state = status?.state ?? 'missing';

                    return (
                      <div key={inst.id} className="global-chat-server-row">
                        <div className="global-chat-server-row__info">
                          <span className="global-chat-server-row__name">
                            {inst.name}
                          </span>
                          <span
                            className={`global-chat-mod-badge global-chat-mod-badge--${state}`}
                          >
                            {state === 'installed'
                              ? status?.modVersion
                                ? t(
                                    'global_chat_mod_installed',
                                    status.modVersion,
                                  )
                                : t('global_chat_mod_installed_no_ver')
                              : t('global_chat_mod_missing')}
                          </span>
                        </div>

                        <div className="global-chat-server-row__controls">
                          <input
                            type="text"
                            className="input global-chat-tag-input"
                            maxLength={8}
                            value={meta.tag}
                            placeholder={(inst.name || inst.id)
                              .slice(0, 6)
                              .toUpperCase()}
                            onChange={(e) =>
                              patchServerMeta(inst.id, defaultColor, {
                                tag: e.target.value,
                              })
                            }
                          />

                          <label className="global-chat-color-picker">
                            <input
                              type="color"
                              value={meta.color}
                              onChange={(e) =>
                                patchServerMeta(inst.id, defaultColor, {
                                  color: e.target.value.toUpperCase(),
                                })
                              }
                            />
                            <span>{meta.color}</span>
                          </label>

                          <span
                            className="global-chat-tag-preview"
                            style={{ color: meta.color }}
                          >
                            [
                            {meta.tag ||
                              (inst.name || inst.id).slice(0, 6).toUpperCase()}
                            ]
                          </span>
                        </div>
                      </div>
                    );
                  })}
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
