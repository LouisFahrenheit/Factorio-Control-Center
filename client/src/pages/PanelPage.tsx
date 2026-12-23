import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { AppLoadingShell } from '../components/AppLoadingShell';
import { AppStatusBar } from '../components/AppStatusBar';
import { CircuitWireConnection } from '../components/instances/CircuitWireConnection';
import { AboutModal } from '../components/modals/AboutModal';
import { UserSettingsModal } from '../components/modals/UserSettingsModal';
import { ControlTab } from '../components/panel/ControlTab';
import { ModJobModal } from '../components/panel/ModJobModal';
import { PanelTabBar } from '../components/panel/PanelTabBar';
import { TabLoadingPlaceholder } from '../components/TabLoadingPlaceholder';
import { TabPanelsTransition } from '../components/TabPanelsTransition';
import { isAdmin, useAuth, userHasTab } from '../hooks/useAuth';
import {
  allowedPanelTabs,
  canMutateGlobalResources,
  type PanelTabKey,
} from '../lib/permissions';

const CommandsTab = lazy(() =>
  import('../components/panel/CommandsTab').then((m) => ({
    default: m.CommandsTab,
  })),
);
const CommandEditorModal = lazy(() =>
  import('../components/panel/CommandEditorModal').then((m) => ({
    default: m.CommandEditorModal,
  })),
);
const CreateSaveModal = lazy(() =>
  import('../components/panel/CreateSaveModal').then((m) => ({
    default: m.CreateSaveModal,
  })),
);
const ModpacksTab = lazy(() =>
  import('../components/panel/ModpacksTab').then((m) => ({
    default: m.ModpacksTab,
  })),
);
const HistoryTab = lazy(() =>
  import('../components/panel/HistoryTab').then((m) => ({
    default: m.HistoryTab,
  })),
);
const ModsTab = lazy(() =>
  import('../components/panel/ModsTab').then((m) => ({
    default: m.ModsTab,
  })),
);
const SavesTab = lazy(() =>
  import('../components/panel/SavesTab').then((m) => ({
    default: m.SavesTab,
  })),
);
const ServerSettingsTab = lazy(() =>
  import('../components/panel/ServerSettingsTab').then((m) => ({
    default: m.ServerSettingsTab,
  })),
);
const StatsTab = lazy(() =>
  import('../components/panel/StatsTab').then((m) => ({
    default: m.StatsTab,
  })),
);
const MonitoringTab = lazy(() =>
  import('../components/panel/MonitoringTab').then((m) => ({
    default: m.MonitoringTab,
  })),
);
import { useAppShellReveal } from '../hooks/useAppShellReveal';
import { useCommandEditor } from '../hooks/useCommandEditor';
import { useCommands } from '../hooks/useCommands';
import { useFactorioUpdate } from '../hooks/useFactorioUpdate';
import { useServerLogHistory } from '../hooks/useServerLogHistory';
import { useInstances } from '../hooks/useInstances';
import { useModJob } from '../hooks/useModJob';
import { useMissingStartupDeps } from '../hooks/useMissingStartupDeps';
import { useModpacks } from '../hooks/useModpacks';
import { useMods } from '../hooks/useMods';
import { usePanelStatus } from '../hooks/usePanelStatus';
import { usePlayers } from '../hooks/usePlayers';
import { useSaves } from '../hooks/useSaves';
import { useServerControl } from '../hooks/useServerControl';
import { useServerSettings } from '../hooks/useServerSettings';
import { useUserServerLogColorize } from '../hooks/useUserServerLogColorize';
import { goToServers } from '../lib/goToServers';
import { resolveStatusKind } from '../types/panel';
import { useLocale, useT } from '../i18n/LocaleProvider';
import { useSocket } from '../hooks/useSocket';
import type { AuthUser, InstanceItem } from '../types/instance';
import type { PanelStatus } from '../types/panel';
import type { ProgramSettings } from '../types/programSettings';

interface PanelInstanceWorkspaceProps {
  selectedId: string;
  selectedInstance: InstanceItem | undefined;
  instanceRows: InstanceItem[];
  status: PanelStatus | undefined;
  user: AuthUser | null;
  ready: boolean;
  strings: Record<string, string>;
  activeTab: PanelTabKey;
  onChangeTab: (tab: PanelTabKey) => void;
  reformatLogTimestamps: boolean;
  colorizeLog: boolean;
  autoDownloadMissingDeps: boolean;
  t: (key: string, ...args: (string | number)[]) => string;
}

function PanelInstanceWorkspace({
  selectedId,
  selectedInstance,
  instanceRows,
  status,
  user,
  ready,
  strings,
  activeTab,
  onChangeTab,
  reformatLogTimestamps,
  colorizeLog,
  autoDownloadMissingDeps,
  t,
}: PanelInstanceWorkspaceProps) {
  const qc = useQueryClient();
  const panelShellRef = useRef<HTMLDivElement>(null);

  const blockUpdates = !!selectedInstance?.blockUpdates;
  const isHybridHeadless = !!selectedInstance?.isHybridHeadless;
  const experimentalUpdates = !!selectedInstance?.experimentalUpdates;
  const canMods = userHasTab(user, 'mods');
  const canModpacks = userHasTab(user, 'modpacks');
  const isAdminUser = isAdmin(user);
  const canMutateGlobal = canMutateGlobalResources(user);
  const hasIncompatibleStartupMods =
    (status?.incompatible_startup_mods?.length ?? 0) > 0;

  const panelKind = resolveStatusKind(status);
  const panelServerBusy =
    panelKind === 'running' ||
    panelKind === 'starting' ||
    panelKind === 'stopping' ||
    panelKind === 'maintenance';
  const serverRunning = panelKind === 'running';
  const maintenanceLocked = panelKind === 'maintenance';

  const onModJobComplete = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['mods'] });
    void qc.invalidateQueries({ queryKey: ['modpacks'] });
    void qc.invalidateQueries({ queryKey: ['panel', 'status'] });
    void qc.invalidateQueries({ queryKey: ['instances'] });
  }, [qc]);
  const modJob = useModJob(onModJobComplete, t);

  const control = useServerControl(
    activeTab === 'main' && !!selectedId,
    status,
    instanceRows,
    selectedId,
    t,
  );
  const factorioUpdate = useFactorioUpdate(
    activeTab === 'main' && !!selectedId,
    control.busy,
    blockUpdates,
    experimentalUpdates,
    selectedId,
    t,
    isHybridHeadless,
  );
  const logHistory = useServerLogHistory(selectedId, t, {
    colorize: colorizeLog,
  });
  const saves = useSaves(
    activeTab === 'saves' && !!selectedId,
    selectedId,
    status,
    t,
  );
  const commands = useCommands(
    activeTab === 'commands' && !!selectedId,
    status,
    t,
  );
  const reloadCommandsCatalog = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['commands', 'catalog'] });
    void qc.invalidateQueries({ queryKey: ['players'] });
  }, [qc]);
  const commandEditor = useCommandEditor(
    activeTab === 'commands' && !!selectedId,
    reloadCommandsCatalog,
    t,
  );
  const serverSettings = useServerSettings(
    activeTab === 'serverSettings' && !!selectedId,
    status,
    t,
    strings,
  );
  const mods = useMods(
    !!selectedId &&
      (canMods || canModpacks) &&
      (activeTab === 'mods' ||
        activeTab === 'modpacks' ||
        activeTab === 'monitoring' ||
        hasIncompatibleStartupMods),
    status,
    blockUpdates,
    selectedId,
    String(selectedInstance?.name || ''),
    t,
    modJob,
  );
  const modsUserRows = useMemo(
    () => mods.rawRows.filter((m) => !m.is_builtin),
    [mods.rawRows],
  );
  const modpacks = useModpacks(
    activeTab === 'modpacks' && !!selectedId,
    panelServerBusy,
    String(status?.game_version || ''),
    modsUserRows,
    activeTab === 'mods' ? mods.removeOldZips : true,
    modJob,
    t,
    instanceRows,
    selectedId,
  );
  const players = usePlayers(
    (activeTab === 'stats' || activeTab === 'history') && !!selectedId,
    user,
    t,
    { historyOnly: activeTab === 'history', instanceId: selectedId },
  );

  useMissingStartupDeps(
    ready && !!selectedId,
    status,
    panelServerBusy,
    modJob,
    activeTab === 'mods' ? mods.removeOldZips : true,
    t,
    autoDownloadMissingDeps,
  );

  return (
    <>
      <main className="workspace__main workspace__main--panel">
        <div className="panel-shell" ref={panelShellRef}>
          {activeTab === 'history' && (
            <CircuitWireConnection
              activeTab="history"
              containerRef={panelShellRef}
              mainSelector="#tabBtnHistory"
              subSelector="#tabPanelHistory .history-tab__sub-tabs .sub-tabs__tab--active"
            />
          )}
          <PanelTabBar
            user={user}
            active={activeTab}
            onChange={onChangeTab}
            t={t}
          />
          <TabPanelsTransition activeKey={activeTab} className="tab-panels">
            <AppErrorBoundary resetKey={`${selectedId}:${activeTab}`} inline>
              <Suspense
                fallback={
                  <TabLoadingPlaceholder label={t('tab_data_loading')} />
                }
              >
                {activeTab === 'main' && (
                  <ControlTab
                    instanceId={selectedId}
                    control={control}
                    factorioUpdate={factorioUpdate}
                    logHistory={logHistory}
                    reformatLogTimestamps={reformatLogTimestamps}
                    colorizeLog={colorizeLog}
                    blockUpdates={blockUpdates}
                    isHybridHeadless={isHybridHeadless}
                    canRebuildHybrid={isAdminUser}
                    gameVersion={status?.game_version}
                    canCommands={userHasTab(user, 'commands')}
                    canMods={userHasTab(user, 'mods')}
                    incompatibleStartupMods={status?.incompatible_startup_mods}
                    onOpenModsTab={() => onChangeTab('mods')}
                    onDisableIncompatibleMods={(names) =>
                      mods.disableIncompatibleMods(names)
                    }
                    t={t}
                  />
                )}
                {activeTab === 'serverSettings' && (
                  <ServerSettingsTab
                    settings={serverSettings}
                    canRevealSecrets={isAdminUser}
                    t={t}
                  />
                )}
                {activeTab === 'saves' && <SavesTab saves={saves} t={t} />}
                {activeTab === 'commands' && (
                  <CommandsTab
                    commands={commands}
                    commandEditor={commandEditor}
                    canEditCatalog={canMutateGlobal}
                    t={t}
                  />
                )}
                {activeTab === 'mods' && <ModsTab mods={mods} t={t} />}
                {activeTab === 'modpacks' && (
                  <ModpacksTab
                    modpacks={modpacks}
                    canManageModpacks={canMutateGlobal}
                    isAdminUser={isAdminUser}
                    t={t}
                  />
                )}
                {activeTab === 'stats' && (
                  <StatsTab
                    players={players}
                    serverRunning={serverRunning}
                    maintenanceLocked={maintenanceLocked}
                    canClearAccessLists={isAdminUser}
                    t={t}
                  />
                )}
                {activeTab === 'history' && (
                  <HistoryTab players={players} t={t} />
                )}
                {activeTab === 'monitoring' && (
                  <MonitoringTab
                    instanceId={selectedId}
                    serverRunning={serverRunning}
                    collectGameMetrics={selectedInstance?.collectGameMetrics}
                    onOpenMetricsModCard={
                      userHasTab(user, 'mods') && Boolean(mods.portalUsername)
                        ? () => {
                            document.getElementById('tabBtnMods')?.click();
                            mods.openModCard({
                              name: 'fcc-metrics',
                              display_name: 'FCC: Metrics',
                            });
                          }
                        : undefined
                    }
                    t={t}
                  />
                )}
              </Suspense>
            </AppErrorBoundary>
          </TabPanelsTransition>
        </div>
      </main>
      {saves.createSaveDialog.open && (
        <Suspense fallback={null}>
          <CreateSaveModal
            createSave={saves.createSaveDialog}
            canManagePresets={canMutateGlobal}
            t={t}
          />
        </Suspense>
      )}
      <ModJobModal modJob={modJob} t={t} />
      {canMutateGlobal && (activeTab === 'commands' || commandEditor.open) && (
        <Suspense fallback={null}>
          <CommandEditorModal editor={commandEditor} t={t} />
        </Suspense>
      )}
    </>
  );
}

export default function PanelPage() {
  const t = useT();
  const { ready, strings } = useLocale();
  const { user, logout } = useAuth();
  useAppShellReveal();
  const instances = useInstances(true, t);
  const [activeTab, setActiveTab] = useState<PanelTabKey>('main');
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switchingInstance, setSwitchingInstance] = useState(false);

  const tabs = useMemo(() => allowedPanelTabs(user), [user]);
  const selectedId = String(instances.selectedId || '');
  const selectedInstance = useMemo(
    () => instances.rows.find((x) => String(x.id) === selectedId),
    [instances.rows, selectedId],
  );

  useSocket(!!user, selectedId);

  const statusQuery = usePanelStatus(
    ready && !!selectedId,
    activeTab,
    selectedId,
  );

  const programSettingsQuery = useQuery({
    queryKey: ['program', 'settings'],
    queryFn: () => api<ProgramSettings>('/api/config/program'),
    enabled: ready,
    staleTime: 60_000,
  });
  const reformatLogTimestamps =
    programSettingsQuery.data?.log_reformat_timestamps !== false;
  const colorizeLog = useUserServerLogColorize();
  const autoDownloadMissingDeps =
    programSettingsQuery.data?.auto_download_missing_startup_deps !== false;

  const { selectInstance, handleError } = instances;
  const handleSelectInstance = useCallback(
    (nextId: string) => {
      if (!nextId || nextId === selectedId || switchingInstance) return;
      setSwitchingInstance(true);
      void selectInstance(nextId)
        .catch((err) => {
          handleError(err);
        })
        .finally(() => {
          setSwitchingInstance(false);
        });
    },
    [selectedId, switchingInstance, selectInstance, handleError],
  );

  useEffect(() => {
    document.body.classList.remove('instance-mode');
  }, []);

  useEffect(() => {
    const tab = sessionStorage.getItem('fcc_open_panel_tab');
    if (!tab) return;
    sessionStorage.removeItem('fcc_open_panel_tab');
    if (tabs.some((x) => x.key === tab)) {
      setActiveTab(tab as PanelTabKey);
    }
  }, [tabs]);

  useEffect(() => {
    if (!tabs.length) return;
    if (!tabs.some((tab) => tab.key === activeTab)) {
      setActiveTab(tabs[0].key);
    }
  }, [tabs, activeTab]);

  if (!selectedId) {
    if (instances.loading) return <AppLoadingShell />;
    return <Navigate to="/" replace />;
  }

  return (
    <div className="app" id="appShell">
      <div className="workspace">
        <AppStatusBar
          mode="panel"
          user={user}
          status={statusQuery.data}
          serverName={String(selectedInstance?.name || selectedId || '')}
          instances={instances.rows}
          selectedInstanceId={selectedId}
          switchingInstance={switchingInstance}
          getEffectiveInstanceStatus={instances.getEffectiveStatus}
          onSelectInstance={handleSelectInstance}
          onLogout={() => void logout()}
          onServers={() => goToServers()}
          onAbout={() => setAboutOpen(true)}
          onUserSettings={() => setSettingsOpen(true)}
          t={t}
        />
        <PanelInstanceWorkspace
          key={selectedId}
          selectedId={selectedId}
          selectedInstance={selectedInstance}
          instanceRows={instances.rows}
          status={statusQuery.data}
          user={user}
          ready={ready}
          strings={strings}
          activeTab={activeTab}
          onChangeTab={setActiveTab}
          reformatLogTimestamps={reformatLogTimestamps}
          colorizeLog={colorizeLog}
          autoDownloadMissingDeps={autoDownloadMissingDeps}
          t={t}
        />
      </div>
      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} t={t} />
      <UserSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        t={t}
      />
    </div>
  );
}
