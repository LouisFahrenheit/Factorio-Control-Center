import { useState, useEffect, useMemo, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { TabLoadingPlaceholder } from '../TabLoadingPlaceholder';
import type { InstanceItem } from '../../types/instance';
import { notifyOk, notifyErr } from '../../lib/notify';
import type {
  GlobalNotifConfig,
  InstanceNotifOverride,
  IntegrationsTranslateFn,
  WebhookTarget,
  WebhookTestResult,
} from './integrations/integrationsTypes';
import {
  DEFAULT_GLOBAL_NOTIF_CONFIG,
  countActiveGlobalEvents,
  normalizeGlobalNotifConfig,
  parseStringArray,
  parseWebhookTargets,
  toggleSilentEventJson,
} from './integrations/integrationsUtils';
import { TelegramAndGlobalEventsColumn } from './integrations/TelegramAndGlobalEventsColumn';
import {
  CustomWebhooksSection,
  ServerScopeSection,
} from './integrations/ServerScopeAndWebhooksSections';
import { ServerOverrideSection } from './integrations/ServerOverrideSection';

interface IntegrationsTabProps {
  instances: InstanceItem[];
  t: IntegrationsTranslateFn;
}

export function IntegrationsTab({ instances, t }: IntegrationsTabProps) {
  const qc = useQueryClient();

  const { data: globalData, isLoading } = useQuery<
    { ok: boolean } & GlobalNotifConfig
  >({
    queryKey: ['config', 'notifications'],
    queryFn: () => api('/api/config/notifications'),
  });

  const [form, setForm] = useState<GlobalNotifConfig>(
    DEFAULT_GLOBAL_NOTIF_CONFIG,
  );
  const [targets, setTargets] = useState<WebhookTarget[]>([]);
  const [testingWebhookIdx, setTestingWebhookIdx] = useState<number | null>(
    null,
  );
  const [webhookTestResults, setWebhookTestResults] = useState<
    Record<number, WebhookTestResult>
  >({});
  const [selectedInstanceIds, setSelectedInstanceIds] = useState<string[]>([]);
  const [testStatus, setTestStatus] = useState<string | null>(null);
  const [showBotToken, setShowBotToken] = useState(false);

  const [overrideServerId, setOverrideServerId] = useState<string>('');
  const [hasOverride, setHasOverride] = useState<boolean>(false);
  const [overrideForm, setOverrideForm] = useState<InstanceNotifOverride>({});
  const [overrideCustomWebhooks, setOverrideCustomWebhooks] =
    useState<boolean>(false);
  const [overrideTargets, setOverrideTargets] = useState<WebhookTarget[]>([]);
  const [testingOverrideWebhookIdx, setTestingOverrideWebhookIdx] = useState<
    number | null
  >(null);
  const [overrideWebhookTestResults, setOverrideWebhookTestResults] = useState<
    Record<number, WebhookTestResult>
  >({});

  useEffect(() => {
    if (!globalData) return;
    setForm(normalizeGlobalNotifConfig(globalData));
    setTargets(parseWebhookTargets(globalData.webhook_targets));
    setSelectedInstanceIds(
      parseStringArray(globalData.notif_selected_instance_ids),
    );
  }, [globalData]);

  const globalSilentEvents: string[] = useMemo(
    () => parseStringArray(form.notif_silent_events),
    [form.notif_silent_events],
  );

  const handleToggleGlobalSilent = useCallback((event: string) => {
    setForm((p) => ({
      ...p,
      notif_silent_events: toggleSilentEventJson(
        parseStringArray(p.notif_silent_events),
        event,
      ),
    }));
  }, []);

  const overrideSilentEvents: string[] = useMemo(() => {
    const raw =
      overrideForm.notif_silent_events !== null &&
      overrideForm.notif_silent_events !== undefined
        ? overrideForm.notif_silent_events
        : form.notif_silent_events;
    return parseStringArray(raw);
  }, [overrideForm.notif_silent_events, form.notif_silent_events]);

  const handleToggleOverrideSilent = useCallback(
    (event: string) => {
      setOverrideForm((p) => {
        const raw =
          p.notif_silent_events !== null && p.notif_silent_events !== undefined
            ? p.notif_silent_events
            : form.notif_silent_events;
        return {
          ...p,
          notif_silent_events: toggleSilentEventJson(
            parseStringArray(raw),
            event,
          ),
        };
      });
    },
    [form.notif_silent_events],
  );

  const { data: overrideData, isFetching: overrideFetching } = useQuery<{
    ok: boolean;
    override: InstanceNotifOverride | null;
  }>({
    queryKey: ['instance', overrideServerId, 'notifications'],
    queryFn: () =>
      api(`/api/config/notifications/instance/${overrideServerId}`),
    enabled: Boolean(overrideServerId),
  });

  useEffect(() => {
    if (!overrideData) return;
    if (overrideData.override) {
      setHasOverride(true);
      setOverrideForm(overrideData.override);
      if (
        overrideData.override.webhook_targets !== null &&
        overrideData.override.webhook_targets !== undefined
      ) {
        const parsed = parseWebhookTargets(
          overrideData.override.webhook_targets,
        );
        try {
          const raw: unknown = JSON.parse(
            overrideData.override.webhook_targets,
          );
          if (Array.isArray(raw)) {
            setOverrideTargets(parsed);
            setOverrideCustomWebhooks(true);
          } else {
            setOverrideTargets([]);
            setOverrideCustomWebhooks(false);
          }
        } catch {
          setOverrideTargets([]);
          setOverrideCustomWebhooks(false);
        }
      } else {
        setOverrideTargets([]);
        setOverrideCustomWebhooks(false);
      }
    } else {
      setHasOverride(false);
      setOverrideForm({});
      setOverrideTargets([]);
      setOverrideCustomWebhooks(false);
    }
    setOverrideWebhookTestResults({});
    setTestingOverrideWebhookIdx(null);
  }, [overrideData]);

  const saveGlobalMutation = useMutation({
    mutationFn: (cfg: GlobalNotifConfig) =>
      api('/api/config/notifications', {
        method: 'PUT',
        body: JSON.stringify(cfg),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['config', 'notifications'] });
      notifyOk(t('settings_subtab_integrations'), t('notif_saved_success'));
    },
    onError: () => {
      notifyErr(t('settings_subtab_integrations'), t('notif_save_err'));
    },
  });

  const saveOverrideMutation = useMutation({
    mutationFn: ({
      instanceId,
      override,
    }: {
      instanceId: string;
      override: InstanceNotifOverride | null;
    }) =>
      api(`/api/config/notifications/instance/${instanceId}`, {
        method: 'PUT',
        body: JSON.stringify({ override }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ['instance', overrideServerId, 'notifications'],
      });
      notifyOk(t('settings_subtab_integrations'), t('notif_saved_success'));
    },
    onError: () => {
      notifyErr(t('settings_subtab_integrations'), t('notif_save_err'));
    },
  });

  const testMutation = useMutation({
    mutationFn: (targetInstId?: string) =>
      api('/api/config/notifications/test', {
        method: 'POST',
        body: JSON.stringify(targetInstId ? { instanceId: targetInstId } : {}),
      }) as Promise<{ ok: boolean; sent: string[] }>,
    onSuccess: (res: { ok: boolean; sent: string[] }) => {
      if (res.sent?.length) {
        setTestStatus(`${t('notif_test_sent')}: ${res.sent.join(', ')}`);
      } else {
        setTestStatus(t('notif_test_none'));
      }
      setTimeout(() => setTestStatus(null), 4000);
    },
    onError: () => {
      setTestStatus(t('notif_test_err'));
      setTimeout(() => setTestStatus(null), 4000);
    },
  });

  const handleSaveGlobal = useCallback(() => {
    const payload: GlobalNotifConfig = {
      ...form,
      webhook_targets: JSON.stringify(targets),
      notif_selected_instance_ids: JSON.stringify(selectedInstanceIds),
    };
    saveGlobalMutation.mutate(payload);
  }, [form, targets, selectedInstanceIds, saveGlobalMutation]);

  const handleToggleTelegramEnabled = useCallback(() => {
    const nextVal = !form.telegram_enabled;
    setForm((p) => ({ ...p, telegram_enabled: nextVal }));
    const payload: GlobalNotifConfig = {
      ...form,
      telegram_enabled: nextVal,
      webhook_targets: JSON.stringify(targets),
      notif_selected_instance_ids: JSON.stringify(selectedInstanceIds),
    };
    saveGlobalMutation.mutate(payload);
  }, [form, targets, selectedInstanceIds, saveGlobalMutation]);

  const handleToggleShowBotToken = useCallback(() => {
    setShowBotToken((v) => !v);
  }, []);

  const handleTestGlobal = useCallback(() => {
    testMutation.mutate(undefined);
  }, [testMutation]);

  const handleToggleSelectedServer = useCallback((id: string) => {
    setSelectedInstanceIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id],
    );
  }, []);

  const handleSelectAllServers = useCallback(() => {
    setSelectedInstanceIds(instances.map((i) => String(i.id)));
  }, [instances]);

  const handleDeselectAllServers = useCallback(() => {
    setSelectedInstanceIds([]);
  }, []);

  const handleSaveOverride = useCallback(() => {
    if (!overrideServerId) return;
    const finalOverride: InstanceNotifOverride = {
      ...overrideForm,
      webhook_targets: overrideCustomWebhooks
        ? JSON.stringify(overrideTargets)
        : null,
    };
    saveOverrideMutation.mutate({
      instanceId: overrideServerId,
      override: hasOverride ? finalOverride : null,
    });
  }, [
    overrideServerId,
    overrideForm,
    overrideCustomWebhooks,
    overrideTargets,
    hasOverride,
    saveOverrideMutation,
  ]);

  const handleResetOverride = useCallback(() => {
    if (!overrideServerId) return;
    setHasOverride(false);
    setOverrideForm({});
    setOverrideTargets([]);
    setOverrideCustomWebhooks(false);
    setOverrideWebhookTestResults({});
    setTestingOverrideWebhookIdx(null);
    saveOverrideMutation.mutate({
      instanceId: overrideServerId,
      override: null,
    });
  }, [overrideServerId, saveOverrideMutation]);

  const handleAddOverrideTarget = useCallback(() => {
    setOverrideTargets((prev) => [
      ...prev,
      { url: '', secret: '', enabled: true },
    ]);
  }, []);

  const handleRemoveOverrideTarget = useCallback((idx: number) => {
    setOverrideTargets((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  const handleUpdateOverrideTarget = useCallback(
    <K extends keyof WebhookTarget>(
      idx: number,
      field: K,
      val: WebhookTarget[K],
    ) => {
      setOverrideTargets((prev) =>
        prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item)),
      );
    },
    [],
  );

  const handleTestSingleOverrideWebhook = useCallback(
    async (idx: number) => {
      const tgt = overrideTargets[idx];
      if (!tgt?.url?.trim()) return;
      setTestingOverrideWebhookIdx(idx);
      setOverrideWebhookTestResults((prev) => {
        const copy = { ...prev };
        delete copy[idx];
        return copy;
      });

      try {
        const res = (await api('/api/config/notifications/webhook/test', {
          method: 'POST',
          body: JSON.stringify({
            url: tgt.url.trim(),
            secret: tgt.secret?.trim() || undefined,
          }),
        })) as { ok: boolean; status?: number; error?: string };

        if (res.ok) {
          setOverrideWebhookTestResults((prev) => ({
            ...prev,
            [idx]: {
              ok: true,
              text: `${t('notif_webhook_test_success')}${
                res.status ? ` (HTTP ${res.status})` : ''
              }`,
            },
          }));
        } else {
          setOverrideWebhookTestResults((prev) => ({
            ...prev,
            [idx]: {
              ok: false,
              text: `${t('notif_webhook_test_failed')}: ${
                res.error || `HTTP ${res.status || 'error'}`
              }`,
            },
          }));
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setOverrideWebhookTestResults((prev) => ({
          ...prev,
          [idx]: {
            ok: false,
            text: `${t('notif_webhook_test_failed')}: ${errMsg}`,
          },
        }));
      } finally {
        setTestingOverrideWebhookIdx(null);
      }
    },
    [overrideTargets, t],
  );

  const handleAddTarget = useCallback(() => {
    setTargets((prev) => [...prev, { url: '', secret: '', enabled: true }]);
  }, []);

  const handleRemoveTarget = useCallback((idx: number) => {
    setTargets((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  const handleUpdateTarget = useCallback(
    <K extends keyof WebhookTarget>(
      idx: number,
      field: K,
      val: WebhookTarget[K],
    ) => {
      setTargets((prev) =>
        prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item)),
      );
    },
    [],
  );

  const handleTestSingleWebhook = useCallback(
    async (idx: number) => {
      const tgt = targets[idx];
      if (!tgt?.url?.trim()) return;
      setTestingWebhookIdx(idx);
      setWebhookTestResults((prev) => {
        const copy = { ...prev };
        delete copy[idx];
        return copy;
      });

      try {
        const res = (await api('/api/config/notifications/webhook/test', {
          method: 'POST',
          body: JSON.stringify({
            url: tgt.url.trim(),
            secret: tgt.secret?.trim() || undefined,
          }),
        })) as { ok: boolean; status?: number; error?: string };

        if (res.ok) {
          setWebhookTestResults((prev) => ({
            ...prev,
            [idx]: {
              ok: true,
              text: `${t('notif_webhook_test_success')}${res.status ? ` (HTTP ${res.status})` : ''}`,
            },
          }));
        } else {
          setWebhookTestResults((prev) => ({
            ...prev,
            [idx]: {
              ok: false,
              text: `${t('notif_webhook_test_failed')}: ${res.error || `HTTP ${res.status || 'Error'}`}`,
            },
          }));
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setWebhookTestResults((prev) => ({
          ...prev,
          [idx]: {
            ok: false,
            text: `${t('notif_webhook_test_failed')}: ${msg}`,
          },
        }));
      } finally {
        setTestingWebhookIdx(null);
        setTimeout(() => {
          setWebhookTestResults((prev) => {
            const copy = { ...prev };
            delete copy[idx];
            return copy;
          });
        }, 5000);
      }
    },
    [targets, t],
  );

  const onTestSingleOverrideWebhookSync = useCallback(
    (idx: number) => {
      void handleTestSingleOverrideWebhook(idx);
    },
    [handleTestSingleOverrideWebhook],
  );

  const onTestSingleWebhookSync = useCallback(
    (idx: number) => {
      void handleTestSingleWebhook(idx);
    },
    [handleTestSingleWebhook],
  );

  const selectedServerItem = useMemo(
    () => instances.find((i) => String(i.id) === overrideServerId),
    [instances, overrideServerId],
  );

  const activeEventsCount = useMemo(
    () => countActiveGlobalEvents(form),
    [form],
  );

  const isTelegramConfigured = Boolean(
    form.telegram_bot_token && form.telegram_chat_id,
  );

  if (isLoading) {
    return (
      <TabLoadingPlaceholder variant="table" label={t('tab_data_loading')} />
    );
  }

  return (
    <div
      id="instanceTabIntegrations"
      className="settings-sub-panel"
      role="tabpanel"
      aria-labelledby="settingsSubTabIntegrationsBtn"
    >
      <div className="instance-settings-tables__layout">
        <TelegramAndGlobalEventsColumn
          form={form}
          setForm={setForm}
          showBotToken={showBotToken}
          onToggleShowBotToken={handleToggleShowBotToken}
          isTelegramConfigured={isTelegramConfigured}
          activeEventsCount={activeEventsCount}
          globalSilentEvents={globalSilentEvents}
          onToggleGlobalSilent={handleToggleGlobalSilent}
          onSaveGlobal={handleSaveGlobal}
          onToggleTelegramEnabled={handleToggleTelegramEnabled}
          onTestGlobal={handleTestGlobal}
          savePending={saveGlobalMutation.isPending}
          testPending={testMutation.isPending}
          testStatus={testStatus}
          t={t}
        />

        <div className="instance-settings-tables__major">
          <ServerScopeSection
            form={form}
            setForm={setForm}
            instances={instances}
            selectedInstanceIds={selectedInstanceIds}
            onToggleSelectedServer={handleToggleSelectedServer}
            onSelectAllServers={handleSelectAllServers}
            onDeselectAllServers={handleDeselectAllServers}
            t={t}
          />

          <ServerOverrideSection
            instances={instances}
            form={form}
            overrideServerId={overrideServerId}
            onSelectOverrideServer={setOverrideServerId}
            selectedServerItem={selectedServerItem}
            hasOverride={hasOverride}
            setHasOverride={setHasOverride}
            overrideForm={overrideForm}
            setOverrideForm={setOverrideForm}
            overrideFetching={overrideFetching}
            overrideSilentEvents={overrideSilentEvents}
            onToggleOverrideSilent={handleToggleOverrideSilent}
            overrideCustomWebhooks={overrideCustomWebhooks}
            setOverrideCustomWebhooks={setOverrideCustomWebhooks}
            overrideTargets={overrideTargets}
            setOverrideTargets={setOverrideTargets}
            testingOverrideWebhookIdx={testingOverrideWebhookIdx}
            overrideWebhookTestResults={overrideWebhookTestResults}
            onAddOverrideTarget={handleAddOverrideTarget}
            onRemoveOverrideTarget={handleRemoveOverrideTarget}
            onUpdateOverrideTarget={handleUpdateOverrideTarget}
            onTestSingleOverrideWebhook={onTestSingleOverrideWebhookSync}
            onSaveOverride={handleSaveOverride}
            onResetOverride={handleResetOverride}
            savePending={saveOverrideMutation.isPending}
            t={t}
          />

          <CustomWebhooksSection
            targets={targets}
            testingWebhookIdx={testingWebhookIdx}
            webhookTestResults={webhookTestResults}
            onAddTarget={handleAddTarget}
            onRemoveTarget={handleRemoveTarget}
            onUpdateTarget={handleUpdateTarget}
            onTestSingleWebhook={onTestSingleWebhookSync}
            t={t}
          />
        </div>
      </div>
    </div>
  );
}
