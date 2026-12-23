import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { openFccConfirmModal } from '../lib/fccConfirmModal';
import { canEditServerAdminList } from '../lib/permissions';
import {
  localizeBanApiError,
  localizePlayersChatApiError,
} from '../lib/playerUtils';
import {
  isNetworkFetchError,
  notifyNetworkFetchError,
} from '../lib/networkErrors';
import { notifyErr, notifyWarn } from '../lib/notify';
import { isSocketConnected } from '../api/socket';
import { isDemoModeEnabled } from '../lib/demoMode';
import { useSocketChatLines } from './useSocket';
import type { AuthUser } from '../types/instance';
import type { PlayersSummary } from '../types/players';

export function usePlayers(
  enabled: boolean,
  user: AuthUser | null | undefined,
  t: (key: string, ...args: (string | number)[]) => string,
  options?: { historyOnly?: boolean; instanceId?: string },
) {
  const qc = useQueryClient();
  const historyOnly = options?.historyOnly === true;
  const iid = String(options?.instanceId || '').trim();
  const summaryKey = useMemo(
    () =>
      iid
        ? (['players', 'summary', iid] as const)
        : (['players', 'summary'] as const),
    [iid],
  );
  const chatKey = useMemo(
    () =>
      iid
        ? (['players', 'chat', iid] as const)
        : (['players', 'chat'] as const),
    [iid],
  );
  const [moderationPlayer, setModerationPlayer] = useState('');
  const [moderationPlayerBlink, setModerationPlayerBlink] = useState(false);
  const [moderationReason, setModerationReason] = useState('');
  const [banPlayer, setBanPlayer] = useState('');
  const [whitelistPlayer, setWhitelistPlayer] = useState('');
  const [chatMessage, setChatMessage] = useState('');
  const [adminNew, setAdminNew] = useState('');
  const pendingChatLinesRef = useRef<string[]>([]);
  const chatFlushRafRef = useRef<number | null>(null);

  const canEditAdmins = canEditServerAdminList(user);

  const wsActive = isSocketConnected();
  const accessPollMs =
    enabled && !historyOnly ? (wsActive ? 15_000 : 2000) : false;

  const summaryQuery = useQuery({
    queryKey: summaryKey,
    queryFn: () => api<PlayersSummary>('/api/players/summary'),
    enabled,
    refetchInterval: accessPollMs ?? (enabled ? 3000 : false),
    refetchIntervalInBackground: true,
  });

  const chatQuery = useQuery({
    queryKey: chatKey,
    queryFn: () => api<{ lines?: string[] }>('/api/chat-log?tail=500'),
    enabled: enabled && !historyOnly,
    refetchInterval: accessPollMs,
    refetchIntervalInBackground: true,
  });

  useEffect(() => {
    pendingChatLinesRef.current = [];
    if (chatFlushRafRef.current !== null) {
      window.cancelAnimationFrame(chatFlushRafRef.current);
      chatFlushRafRef.current = null;
    }
  }, [chatKey, enabled, historyOnly]);

  useEffect(() => {
    return () => {
      pendingChatLinesRef.current = [];
      if (chatFlushRafRef.current !== null) {
        window.cancelAnimationFrame(chatFlushRafRef.current);
        chatFlushRafRef.current = null;
      }
    };
  }, []);

  const appendWsChatLine = useCallback(
    (line: string) => {
      if (isDemoModeEnabled()) return;
      pendingChatLinesRef.current.push(line);
      if (chatFlushRafRef.current !== null) return;
      chatFlushRafRef.current = window.requestAnimationFrame(() => {
        chatFlushRafRef.current = null;
        const batch = pendingChatLinesRef.current;
        if (!batch.length) return;
        pendingChatLinesRef.current = [];
        qc.setQueryData<{ lines?: string[] }>(chatKey, (old) => {
          const prev = Array.isArray(old?.lines) ? old.lines : [];
          const next = prev.concat(batch);
          return { lines: next.length > 500 ? next.slice(-500) : next };
        });
      });
    },
    [chatKey, qc],
  );

  useSocketChatLines(enabled && !historyOnly, appendWsChatLine);

  const summary = summaryQuery.data;
  const admins = (summary?.admins ?? []).map((x) => String(x));

  const playersTitle = t('players_btn');

  useEffect(() => {
    if (!enabled || !chatQuery.isError) return;
    notifyNetworkFetchError(playersTitle, chatQuery.error, t);
  }, [enabled, chatQuery.isError, chatQuery.error, playersTitle, t]);

  const chatText = chatQuery.isError
    ? isNetworkFetchError(chatQuery.error)
      ? ''
      : t(
          'chat_log_reload_failed',
          chatQuery.error instanceof Error
            ? chatQuery.error.message
            : String(chatQuery.error),
        )
    : (chatQuery.data?.lines || []).join('\n');

  const reload = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['players'] }),
      qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
    ]);
  }, [qc]);

  const handleModError = useCallback(
    (e: unknown) => {
      if (notifyNetworkFetchError(playersTitle, e, t)) return;
      const raw = e instanceof Error ? e.message : String(e);
      notifyErr(playersTitle, localizeBanApiError(raw, t));
    },
    [playersTitle, t],
  );

  const blinkModerationPlayer = useCallback(() => {
    setModerationPlayerBlink(false);
    requestAnimationFrame(() => {
      setModerationPlayerBlink(true);
      document.getElementById('moderationPlayer')?.focus();
    });
    window.setTimeout(() => setModerationPlayerBlink(false), 1200);
  }, []);

  useEffect(() => {
    if (moderationPlayer.trim()) setModerationPlayerBlink(false);
  }, [moderationPlayer]);

  const moderation = useCallback(
    async (
      endpoint: string,
      body: Record<string, unknown>,
      clearFields = true,
    ) => {
      try {
        await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
        if (clearFields) {
          setModerationPlayer('');
          setModerationReason('');
        }
        await reload();
      } catch (e) {
        handleModError(e);
      }
    },
    [handleModError, reload],
  );

  const kick = useCallback(
    (targetPlayer?: string, reason?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      const r = (reason !== undefined ? reason : moderationReason).trim();
      void moderation('/api/moderation/kick', { player, reason: r });
    },
    [blinkModerationPlayer, moderation, moderationPlayer, moderationReason],
  );

  const ban = useCallback(
    (targetPlayer?: string, reason?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      const r = (reason !== undefined ? reason : moderationReason).trim();
      void moderation('/api/bans/ban', { player, reason: r });
    },
    [blinkModerationPlayer, moderation, moderationPlayer, moderationReason],
  );

  const unban = useCallback(
    (targetPlayer?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      void moderation('/api/bans/unban', { player }, true);
    },
    [blinkModerationPlayer, moderation, moderationPlayer],
  );

  const mute = useCallback(
    (targetPlayer?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      void moderation('/api/moderation/mute', { player }, false);
    },
    [blinkModerationPlayer, moderation, moderationPlayer],
  );

  const unmute = useCallback(
    (targetPlayer?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      void moderation('/api/moderation/unmute', { player }, false);
    },
    [blinkModerationPlayer, moderation, moderationPlayer],
  );

  const purge = useCallback(
    (targetPlayer?: string) => {
      const player = (
        targetPlayer !== undefined ? targetPlayer : moderationPlayer
      ).trim();
      if (!player) {
        blinkModerationPlayer();
        return;
      }
      void moderation('/api/moderation/purge', { player }, false);
    },
    [blinkModerationPlayer, moderation, moderationPlayer],
  );

  const sendChat = useCallback(async () => {
    const message = chatMessage.trim();
    if (!message) return;
    try {
      const r = await api<{ ok?: boolean; error?: string }>('/api/chat/send', {
        method: 'POST',
        body: JSON.stringify({ message }),
      });
      if (r?.ok === false) throw new Error(String(r.error || 'send_failed'));
      setChatMessage('');
      await qc.invalidateQueries({ queryKey: ['players', 'chat'] });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      notifyErr(
        t('players_send_message_btn'),
        localizePlayersChatApiError(raw, t),
      );
    }
  }, [chatMessage, qc, t]);

  const whitelistAdd = useCallback(async () => {
    const player = whitelistPlayer.trim();
    if (!player) return;
    try {
      const r = await api<{ needs_restart?: boolean }>('/api/whitelist/add', {
        method: 'POST',
        body: JSON.stringify({ player }),
      });
      setWhitelistPlayer('');
      if (r?.needs_restart)
        notifyWarn(t('whitelist_tab'), t('whitelist_restart_required'));
      await reload();
    } catch (e) {
      handleModError(e);
    }
  }, [handleModError, reload, t, whitelistPlayer]);

  const whitelistRemove = useCallback(
    async (player: string) => {
      const pn = String(player || '').trim();
      if (!pn) return;
      try {
        const r = await api<{ needs_restart?: boolean }>(
          '/api/whitelist/remove',
          {
            method: 'POST',
            body: JSON.stringify({ player: pn }),
          },
        );
        if (r?.needs_restart)
          notifyWarn(t('whitelist_tab'), t('whitelist_restart_required'));
        await reload();
      } catch (e) {
        handleModError(e);
      }
    },
    [handleModError, reload, t],
  );

  const bansClear = useCallback(async () => {
    openFccConfirmModal({
      title: t('bans_clear_confirm_title'),
      message: t('bans_clear_confirm_message'),
      confirmLabel: t('reset_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          await api('/api/bans/clear', {
            method: 'POST',
            body: JSON.stringify({}),
          });
          await reload();
        } catch (e) {
          handleModError(e);
        }
      },
    });
  }, [handleModError, reload, t]);

  const whitelistClear = useCallback(async () => {
    openFccConfirmModal({
      title: t('whitelist_clear_confirm_title'),
      message: t('whitelist_clear_confirm_message'),
      confirmLabel: t('reset_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          const r = await api<{ needs_restart?: boolean }>(
            '/api/whitelist/clear',
            {
              method: 'POST',
              body: JSON.stringify({}),
            },
          );
          if (r?.needs_restart)
            notifyWarn(t('whitelist_tab'), t('whitelist_restart_required'));
          await reload();
        } catch (e) {
          handleModError(e);
        }
      },
    });
  }, [handleModError, reload, t]);

  const commitAdminMutation = useCallback(
    async (
      optimisticNext: string[],
      previous: string[],
      payload: Record<string, unknown>,
    ) => {
      qc.setQueryData(summaryKey, (old: PlayersSummary | undefined) =>
        old ? { ...old, admins: optimisticNext } : old,
      );
      try {
        await api('/api/files/admin-list', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        await qc.invalidateQueries({ queryKey: ['players', 'summary'] });
      } catch (e) {
        qc.setQueryData(summaryKey, (old: PlayersSummary | undefined) =>
          old ? { ...old, admins: previous } : old,
        );
        handleModError(e);
      }
    },
    [handleModError, qc, summaryKey],
  );

  const addAdmin = useCallback(
    (targetPlayer?: string) => {
      if (!canEditAdmins) return;
      const v = (targetPlayer !== undefined ? targetPlayer : adminNew).trim();
      if (
        !v ||
        admins.some((existing) => existing.toLowerCase() === v.toLowerCase())
      ) {
        return;
      }
      if (targetPlayer === undefined) {
        setAdminNew('');
      }
      const previous = admins.slice();
      const next = [...admins, v];
      void commitAdminMutation(next, previous, { add: v });
    },
    [adminNew, admins, canEditAdmins, commitAdminMutation],
  );

  const removeAdmin = useCallback(
    (name: string) => {
      if (!canEditAdmins) return;
      const clean = name.trim();
      if (!clean) return;
      const previous = admins.slice();
      const next = admins.filter(
        (n) => n.toLowerCase() !== clean.toLowerCase(),
      );
      void commitAdminMutation(next, previous, { remove: clean });
    },
    [admins, canEditAdmins, commitAdminMutation],
  );

  const adminsClear = useCallback(async () => {
    if (!canEditAdmins) return;
    openFccConfirmModal({
      title: t('admins_clear_confirm_title'),
      message: t('admins_clear_confirm_message'),
      confirmLabel: t('reset_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: async () => {
        const previous = admins.slice();
        await commitAdminMutation([], previous, { admins: [], clear: true });
      },
    });
  }, [admins, canEditAdmins, commitAdminMutation, t]);

  return {
    summary,
    loading: summaryQuery.isLoading,
    chatText,
    admins,
    canEditAdmins,
    moderationPlayer,
    moderationPlayerBlink,
    setModerationPlayer,
    moderationReason,
    setModerationReason,
    whitelistPlayer,
    setWhitelistPlayer,
    banPlayer,
    setBanPlayer,
    chatMessage,
    setChatMessage,
    adminNew,
    setAdminNew,
    kick,
    ban,
    unban,
    bansClear,
    mute,
    unmute,
    purge,
    sendChat,
    whitelistAdd,
    whitelistRemove,
    whitelistClear,
    addAdmin,
    removeAdmin,
    adminsClear,
    reload,
  };
}

export type PlayersApi = ReturnType<typeof usePlayers>;
