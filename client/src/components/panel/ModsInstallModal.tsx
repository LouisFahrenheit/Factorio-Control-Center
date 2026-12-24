import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { api } from '../../api/client';
import type { ModCardTab, ModsApi } from '../../hooks/useMods';
import { goToProgramSettings } from '../../lib/goToServers';
import { localizeModError } from '../../lib/modErrorUtils';
import { maxInstalledModVersion, portalVersionNewer } from '../../lib/modUtils';
import { notifyErr, notifyWarn } from '../../lib/notify';
import type {
  ModPortalBookmarkResponse,
  ModPortalSearchFacets,
  ModPortalSearchItem,
  ModPortalSearchResponse,
  ModPortalSortBy,
  ModPortalThumbnailsResponse,
} from '../../types/modJob';
import { webEffectsReduced } from '../../theme/webEffects';
import { AppIcon } from '../AppIcon';
import { FactorioPortalUsername } from '../FactorioPortalUsername';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import { ModPortalPreviewPane } from './ModPortalPreviewPane';
import { ModPortalFiltersSidebar } from './mods-install/ModPortalFiltersSidebar';
import { ModPortalSearchPane } from './mods-install/ModPortalSearchPane';
import {
  DEFAULT_CATEGORY_STATES,
  PAGE_SIZE,
  buildFactorioVersionOptions,
  hasActivePortalCustomFilters,
  splitCategoryTriStates,
  type FilterTriState,
  type ModPortalTranslateFn,
} from './mods-install/modPortalInstallUtils';

interface ModsInstallModalProps {
  mods: ModsApi;
  t: ModPortalTranslateFn;
}

export function ModsInstallModal({ mods, t }: ModsInstallModalProps) {
  const open = mods.installModalOpen;
  const reduced = webEffectsReduced();

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [selectedFv, setSelectedFv] = useState('');
  const [serverFv, setServerFv] = useState('');
  const [spaceAgeState, setSpaceAgeState] = useState<FilterTriState>('neutral');
  const [categoryStates, setCategoryStates] = useState<
    Record<string, FilterTriState>
  >(() => ({ ...DEFAULT_CATEGORY_STATES }));
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [onlyOfficial, setOnlyOfficial] = useState(false);
  const [onlyCommunity, setOnlyCommunity] = useState(false);
  const [searchInDescription, setSearchInDescription] = useState(false);
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const [hideInstalled, setHideInstalled] = useState(false);
  const [onlyInstalled, setOnlyInstalled] = useState(false);
  const [onlyUpdates, setOnlyUpdates] = useState(false);
  const [selectedUpdates, setSelectedUpdates] = useState<Set<string>>(
    () => new Set(),
  );
  const [matchedNames, setMatchedNames] = useState<string[]>([]);
  const [matchedPortalVersions, setMatchedPortalVersions] = useState<
    Record<string, string>
  >({});

  const updatesModeRequest = mods.updatesModeRequest;
  const clearUpdatesModeRequest = mods.clearUpdatesModeRequest;
  useEffect(() => {
    if (!open || updatesModeRequest === null) return;
    setSelectedUpdates(new Set());
    if (updatesModeRequest.onlyUpdates) {
      setPreviewStack([]);
      setPage(1);
      setHideInstalled(false);
      setOnlyInstalled(false);
      setOnlyUpdates(true);
    } else {
      setOnlyUpdates(false);
    }
    clearUpdatesModeRequest();
  }, [open, updatesModeRequest, clearUpdatesModeRequest]);

  const [ownerFilter, setOwnerFilter] = useState('');
  const [sortBy, setSortBy] = useState<ModPortalSortBy>('relevance');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const forceRefreshRef = useRef(false);

  const [previewStack, setPreviewStack] = useState<ModPortalSearchItem[]>([]);
  const previewItem =
    previewStack.length > 0
      ? previewStack[previewStack.length - 1] || null
      : null;
  const [previewInitialTab, setPreviewInitialTab] = useState<{
    name: string;
    tab: ModCardTab;
  } | null>(null);
  const modCardRequest = mods.modCardRequest;
  const clearModCardRequest = mods.clearModCardRequest;

  useEffect(() => {
    if (!open || !modCardRequest) return;
    setPreviewStack([
      {
        name: modCardRequest.name,
        title: modCardRequest.title,
        summary: '',
        owner: '',
        downloads_count: 0,
        thumbnail: '',
        category: 'no-category',
        latest_version: '',
        factorio_version: '',
        released_at: '',
      },
    ]);
    setPreviewInitialTab({
      name: modCardRequest.name.toLowerCase(),
      tab: modCardRequest.tab,
    });
    clearModCardRequest();
  }, [open, modCardRequest, clearModCardRequest]);

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);

  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState<ModPortalSearchItem[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [facets, setFacets] = useState<ModPortalSearchFacets>({
    space_age: 0,
    categories: {},
  });
  const [hasCredentials, setHasCredentials] = useState<boolean | null>(null);
  const [bookmarksCount, setBookmarksCount] = useState(0);

  const [thumbMap, setThumbMap] = useState<Record<string, string>>({});
  const requestedThumbsRef = useRef<Set<string>>(new Set());
  const [bookmarkOverrides, setBookmarkOverrides] = useState<
    Record<string, boolean>
  >({});
  const [bookmarkPending, setBookmarkPending] = useState<
    Record<string, boolean>
  >({});

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchQuery.trim();
      setDebouncedQuery((prev) => {
        if (prev !== next) setPage(1);
        return next;
      });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!open) {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      setOnlyUpdates(false);
      setSelectedUpdates(new Set());
    }
  }, [open]);

  const installedByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of mods.rawRows) {
      if (!row || row.is_builtin) continue;
      const key = String(row.name || '')
        .trim()
        .toLowerCase();
      if (!key) continue;
      const ver =
        String(row.local_version || row.pinned_version || '').trim() ||
        maxInstalledModVersion(row);
      if (ver) map.set(key, ver);
    }
    return map;
  }, [mods.rawRows]);

  const installedSignature = useMemo(
    () =>
      Array.from(installedByName.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v}`)
        .join(','),
    [installedByName],
  );
  const updatesRefreshKey =
    onlyUpdates || hideInstalled ? installedSignature : '';

  const visibleSearchResults = useMemo(() => {
    if (!onlyUpdates) return searchResults;
    return searchResults.filter((item) => {
      const key = item.name.toLowerCase();
      const localVer = installedByName.get(key) || item.installed_version || '';
      const targetVer = item.target_release_version || item.latest_version;
      return (
        Boolean(localVer) &&
        Boolean(targetVer) &&
        portalVersionNewer(targetVer, localVer)
      );
    });
  }, [onlyUpdates, searchResults, installedByName]);

  const visibleMatchedNames = useMemo(() => {
    if (!onlyUpdates) return matchedNames;
    return matchedNames.filter((name) => {
      const key = name.toLowerCase();
      const localVer = installedByName.get(key) || '';
      const targetVer = matchedPortalVersions[key] || '';
      if (!localVer) return false;
      if (!targetVer) return true;
      return portalVersionNewer(targetVer, localVer);
    });
  }, [onlyUpdates, matchedNames, installedByName, matchedPortalVersions]);

  const allMatchedSelected =
    visibleMatchedNames.length > 0 &&
    visibleMatchedNames.every((n) => selectedUpdates.has(n));

  const displayTotal = onlyUpdates
    ? Math.max(
        0,
        searchTotal - (matchedNames.length - visibleMatchedNames.length),
      )
    : searchTotal;

  useEffect(() => {
    setSelectedUpdates(new Set());
  }, [updatesRefreshKey]);

  const { includeCatsCsv, excludeCatsCsv } = useMemo(
    () => splitCategoryTriStates(categoryStates),
    [categoryStates],
  );

  const versionOptions = useMemo(
    () => buildFactorioVersionOptions(serverFv, selectedFv),
    [serverFv, selectedFv],
  );

  const hasCustomFilters = useMemo(
    () =>
      hasActivePortalCustomFilters({
        spaceAgeState,
        onlyBookmarked,
        onlyOfficial,
        onlyCommunity,
        includeDeprecated,
        hideInstalled,
        onlyInstalled,
        onlyUpdates,
        ownerFilter,
        selectedFv,
        serverFv,
        categoryStates,
      }),
    [
      spaceAgeState,
      onlyBookmarked,
      onlyOfficial,
      onlyCommunity,
      includeDeprecated,
      hideInstalled,
      onlyInstalled,
      onlyUpdates,
      ownerFilter,
      selectedFv,
      serverFv,
      categoryStates,
    ],
  );

  const resetFilters = useCallback(() => {
    setSpaceAgeState('neutral');
    setCategoryStates({ ...DEFAULT_CATEGORY_STATES });
    setOnlyBookmarked(false);
    setOnlyOfficial(false);
    setOnlyCommunity(false);
    setIncludeDeprecated(false);
    setHideInstalled(false);
    setOnlyInstalled(false);
    setOnlyUpdates(false);
    setOwnerFilter('');
    setSelectedFv(serverFv || '');
    setPage(1);
  }, [serverFv]);

  const handleSelectOwner = useCallback((owner: string) => {
    const clean = owner.trim();
    if (!clean) return;
    setPreviewStack([]);
    setPage(1);
    setOwnerFilter((prev) =>
      prev.toLowerCase() === clean.toLowerCase() ? '' : clean,
    );
  }, []);

  const handleOpenNestedMod = useCallback(
    (modName: string, modTitle?: string) => {
      const cleanName = modName.trim();
      if (!cleanName) return;
      const existingInResults = searchResults.find(
        (r) => r.name.toLowerCase() === cleanName.toLowerCase(),
      );
      const nextSeed: ModPortalSearchItem = existingInResults || {
        name: cleanName,
        title: modTitle?.trim() || cleanName,
        summary: '',
        owner: '',
        downloads_count: 0,
        thumbnail: thumbMap[cleanName.toLowerCase()] || '',
        category: 'no-category',
        latest_version: '',
        factorio_version: selectedFv || serverFv || '',
        released_at: '',
      };
      setPreviewStack((prev) => {
        const top = prev[prev.length - 1];
        if (top && top.name.toLowerCase() === cleanName.toLowerCase()) {
          return prev;
        }
        const next = [...prev, nextSeed];
        return next.length > 10 ? next.slice(next.length - 10) : next;
      });
    },
    [searchResults, selectedFv, serverFv, thumbMap],
  );

  const handleForceRefresh = useCallback(() => {
    forceRefreshRef.current = true;
    requestedThumbsRef.current.clear();
    setRefreshNonce((n) => n + 1);
  }, []);

  const applyPortalVersions = mods.applyPortalVersions;

  useEffect(() => {
    if (!open || updatesModeRequest !== null) return;
    const ctrl = new AbortController();
    setSearchLoading(true);
    setSearchError('');

    const isRefresh = forceRefreshRef.current;
    forceRefreshRef.current = false;

    const qs = new URLSearchParams({
      q: debouncedQuery,
      page: String(page),
      limit: String(PAGE_SIZE),
      sort: sortBy,
      space_age: spaceAgeState,
      include_deprecated: includeDeprecated ? '1' : '0',
      only_bookmarked: onlyBookmarked ? '1' : '0',
      only_official: onlyOfficial ? '1' : '0',
      only_community: onlyCommunity ? '1' : '0',
      search_in_description: searchInDescription ? '1' : '0',
      hide_installed: hideInstalled ? '1' : '0',
      only_installed: onlyInstalled ? '1' : '0',
      only_updates: onlyUpdates ? '1' : '0',
    });
    if (ownerFilter) qs.set('owner', ownerFilter);
    if (isRefresh) qs.set('refresh', '1');
    if (selectedFv) qs.set('version', selectedFv);
    if (includeCatsCsv) qs.set('include_categories', includeCatsCsv);
    if (excludeCatsCsv) qs.set('exclude_categories', excludeCatsCsv);

    api<ModPortalSearchResponse>(`/api/mods/portal-search?${qs.toString()}`, {
      signal: ctrl.signal,
    })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        if (res.ok === false) {
          setSearchError(
            localizeModError(String(res.error || 'fetch_failed'), undefined, t),
          );
          setSearchResults([]);
          setMatchedNames([]);
          setMatchedPortalVersions({});
          setSearchTotal(0);
          setTotalPages(1);
          return;
        }
        const nextResults = Array.isArray(res.results) ? res.results : [];
        setSearchResults(nextResults);
        setMatchedNames(Array.isArray(res.all_names) ? res.all_names : []);
        const pvMap: Record<string, string> = {};
        if (res.portal_versions) {
          for (const [k, v] of Object.entries(res.portal_versions)) {
            if (k && v) pvMap[k.toLowerCase()] = v;
          }
          applyPortalVersions(res.portal_versions);
        }
        for (const item of nextResults) {
          const k = item.name.toLowerCase();
          const tv = item.target_release_version || item.latest_version;
          if (k && tv && !pvMap[k]) pvMap[k] = tv;
        }
        setMatchedPortalVersions(pvMap);
        setSearchTotal(Number(res.total || 0));
        setTotalPages(Math.max(1, Number(res.total_pages || 1)));
        if (typeof res.page === 'number' && res.page !== page) {
          setPage(res.page);
        }
        if (res.facets) setFacets(res.facets);
        const srvVer =
          res.server_factorio_version || res.factorio_version || '';
        if (srvVer) {
          setServerFv(srvVer);
          setSelectedFv((prev) => prev || srvVer);
        }
        setHasCredentials(Boolean(res.has_credentials));
        if (typeof res.bookmarks_count === 'number') {
          setBookmarksCount(res.bookmarks_count);
        }
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const rawMsg = err instanceof Error ? err.message : String(err);
        setSearchError(localizeModError(rawMsg, undefined, t));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setSearchLoading(false);
      });

    return () => ctrl.abort();
  }, [
    open,
    updatesModeRequest,
    page,
    sortBy,
    selectedFv,
    spaceAgeState,
    includeCatsCsv,
    excludeCatsCsv,
    onlyBookmarked,
    onlyOfficial,
    onlyCommunity,
    searchInDescription,
    includeDeprecated,
    hideInstalled,
    onlyInstalled,
    onlyUpdates,
    updatesRefreshKey,
    ownerFilter,
    refreshNonce,
    debouncedQuery,
    mods.instanceId,
    applyPortalVersions,
    t,
  ]);

  useEffect(() => {
    if (!open || searchResults.length === 0) return;
    const missing: string[] = [];
    for (const item of searchResults) {
      const key = item.name.toLowerCase();
      if (item.thumbnail || requestedThumbsRef.current.has(key)) continue;
      requestedThumbsRef.current.add(key);
      missing.push(item.name);
    }
    if (missing.length === 0) return;

    const ctrl = new AbortController();
    api<ModPortalThumbnailsResponse>('/api/mods/portal-thumbnails', {
      method: 'POST',
      body: JSON.stringify({ names: missing }),
      signal: ctrl.signal,
    })
      .then((res) => {
        if (ctrl.signal.aborted || !res.thumbnails) return;
        const updates: Record<string, string> = {};
        let hasUpdates = false;
        for (const [modName, thumb] of Object.entries(res.thumbnails)) {
          if (thumb) {
            updates[modName.toLowerCase()] = thumb;
            hasUpdates = true;
          }
        }
        if (hasUpdates) {
          setThumbMap((prev) => ({ ...prev, ...updates }));
        }
      })
      .catch(() => {
        /* non-critical thumbnail enrichment */
      });

    return () => {
      ctrl.abort();
    };
  }, [open, searchResults]);

  const changePage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      if (clamped === page) return;
      setPage(clamped);
      listRef.current?.scrollTo({
        top: 0,
        behavior: reduced ? 'auto' : 'smooth',
      });
    },
    [page, totalPages, reduced],
  );

  const toggleSpaceAgeInclude = useCallback(() => {
    setPage(1);
    setSpaceAgeState((s) => (s === 'include' ? 'neutral' : 'include'));
  }, []);

  const toggleSpaceAgeExclude = useCallback(() => {
    setPage(1);
    setSpaceAgeState((s) => (s === 'exclude' ? 'neutral' : 'exclude'));
  }, []);

  const toggleCategoryInclude = useCallback((slug: string) => {
    setPage(1);
    setCategoryStates((prev) => {
      const cur = prev[slug] || 'neutral';
      return { ...prev, [slug]: cur === 'include' ? 'neutral' : 'include' };
    });
  }, []);

  const toggleCategoryExclude = useCallback((slug: string) => {
    setPage(1);
    setCategoryStates((prev) => {
      const cur = prev[slug] || 'neutral';
      return { ...prev, [slug]: cur === 'exclude' ? 'neutral' : 'exclude' };
    });
  }, []);

  const handleChangeVersion = useCallback((ver: string) => {
    setPage(1);
    setSelectedFv(ver);
  }, []);

  const handleChangeOnlyOfficial = useCallback((checked: boolean) => {
    setPreviewStack([]);
    setPage(1);
    setOnlyOfficial(checked);
  }, []);

  const handleChangeOnlyCommunity = useCallback((checked: boolean) => {
    setPreviewStack([]);
    setPage(1);
    setOnlyCommunity(checked);
  }, []);

  const handleChangeOnlyBookmarked = useCallback((checked: boolean) => {
    setPage(1);
    setOnlyBookmarked(checked);
  }, []);

  const handleChangeIncludeDeprecated = useCallback((checked: boolean) => {
    setPage(1);
    setIncludeDeprecated(checked);
  }, []);

  const handleChangeHideInstalled = useCallback((checked: boolean) => {
    setPreviewStack([]);
    setPage(1);
    setHideInstalled(checked);
    if (checked) {
      setOnlyInstalled(false);
      setOnlyUpdates(false);
    }
  }, []);

  const handleChangeOnlyInstalled = useCallback((checked: boolean) => {
    setPreviewStack([]);
    setPage(1);
    setOnlyInstalled(checked);
    if (checked) {
      setHideInstalled(false);
      setOnlyUpdates(false);
    }
  }, []);

  const handleChangeOnlyUpdates = useCallback((checked: boolean) => {
    setPreviewStack([]);
    setPage(1);
    setSelectedUpdates(new Set());
    setOnlyUpdates(checked);
    if (checked) {
      setHideInstalled(false);
      setOnlyInstalled(false);
    }
  }, []);

  const handleClearOwnerFilter = useCallback(() => {
    setPage(1);
    setOwnerFilter('');
  }, []);

  const handleChangeSearchInDescription = useCallback((checked: boolean) => {
    setPage(1);
    setSearchInDescription(checked);
  }, []);

  const handleChangeSortBy = useCallback(
    (nextSort: ModPortalSortBy) => {
      if (sortBy !== nextSort) {
        setPage(1);
        setSortBy(nextSort);
      }
    },
    [sortBy],
  );

  const handleToggleSelectAllUpdates = useCallback(() => {
    setSelectedUpdates(
      allMatchedSelected ? new Set() : new Set(visibleMatchedNames),
    );
  }, [allMatchedSelected, visibleMatchedNames]);

  const handleToggleSelectUpdateItem = useCallback(
    (modName: string, checked: boolean) => {
      setSelectedUpdates((prev) => {
        const next = new Set(prev);
        if (checked) next.add(modName);
        else next.delete(modName);
        return next;
      });
    },
    [],
  );

  const handleUpdateMany = useCallback(
    (names: string[]) => {
      void mods.updateMany(names);
    },
    [mods],
  );

  const handleOpenPreview = useCallback((item: ModPortalSearchItem) => {
    setPreviewStack([item]);
  }, []);

  const handleToggleBookmark = useCallback(
    async (modName: string, currentlyBookmarked: boolean) => {
      if (!hasCredentials && !mods.portalUsername) {
        notifyWarn(t('mod_list_portal_credentials_missing'));
        return;
      }
      const key = modName.toLowerCase();
      if (bookmarkPending[key]) return;

      const nextState = !currentlyBookmarked;
      setBookmarkOverrides((prev) => ({ ...prev, [key]: nextState }));
      setBookmarkPending((prev) => ({ ...prev, [key]: true }));

      try {
        const res = await api<ModPortalBookmarkResponse>(
          '/api/mods/portal-bookmark',
          {
            method: 'POST',
            body: JSON.stringify({ mod: modName, bookmarked: nextState }),
          },
        );
        if (res.ok === false) {
          setBookmarkOverrides((prev) => ({
            ...prev,
            [key]: currentlyBookmarked,
          }));
          notifyErr(
            localizeModError(String(res.error || 'fetch_failed'), modName, t),
          );
          return;
        }
        if (typeof res.bookmarks_count === 'number') {
          setBookmarksCount(res.bookmarks_count);
        } else {
          setBookmarksCount((c) => Math.max(0, c + (nextState ? 1 : -1)));
        }
        if (!nextState && onlyBookmarked) {
          setSearchResults((prev) =>
            prev.filter((r) => r.name.toLowerCase() !== key),
          );
        }
      } catch (err: unknown) {
        setBookmarkOverrides((prev) => ({
          ...prev,
          [key]: currentlyBookmarked,
        }));
        const rawMsg = err instanceof Error ? err.message : String(err);
        notifyErr(localizeModError(rawMsg, modName, t));
      } finally {
        setBookmarkPending((prev) => ({ ...prev, [key]: false }));
      }
    },
    [hasCredentials, mods.portalUsername, bookmarkPending, onlyBookmarked, t],
  );

  const handleToggleBookmarkSync = useCallback(
    (modName: string, currentlyBookmarked: boolean) => {
      void handleToggleBookmark(modName, currentlyBookmarked);
    },
    [handleToggleBookmark],
  );

  const handlePickVersion = useCallback(
    (modName: string) => {
      mods.openVersionPicker(modName);
    },
    [mods],
  );

  const handleInstallMod = useCallback(
    (modName: string) => {
      void mods.installFromUrl(modName);
    },
    [mods],
  );

  const handleArchiveFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0 || mods.serverBusy) return;
      mods.closeInstallModal();
      void mods.uploadArchives(files);
    },
    [mods],
  );

  const handleSaveFile = useCallback(
    (file: File | undefined | null) => {
      if (!file || mods.serverBusy) return;
      mods.closeInstallModal();
      void mods.previewFromSave(file);
    },
    [mods],
  );

  if (!open) return null;

  const hasOverlayModal =
    mods.portalVersionsModalOpen ||
    mods.modJob.open ||
    Boolean(mods.fromSaveState);

  const hasFilePayload = (ev: DragEvent<HTMLElement>): boolean =>
    Array.from(ev.dataTransfer?.types || []).includes('Files');

  const handleShellDragEnter = (ev: DragEvent<HTMLDivElement>) => {
    if (mods.serverBusy || mods.blockUpdates || !hasFilePayload(ev)) return;
    ev.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleShellDragOver = (ev: DragEvent<HTMLDivElement>) => {
    if (mods.serverBusy || mods.blockUpdates || !hasFilePayload(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    if (!isDraggingFiles) setIsDraggingFiles(true);
  };

  const handleShellDragLeave = (ev: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(ev)) return;
    ev.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleShellDrop = (ev: DragEvent<HTMLDivElement>) => {
    if (mods.serverBusy || mods.blockUpdates || !hasFilePayload(ev)) return;
    ev.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    handleArchiveFiles(ev.dataTransfer.files);
  };

  const canUseBookmarks =
    hasCredentials !== null ? hasCredentials : Boolean(mods.portalUsername);

  const previewKey = previewItem ? previewItem.name.toLowerCase() : '';
  const previewLocalVer = previewItem
    ? installedByName.get(previewKey) || previewItem.installed_version || ''
    : '';
  const previewTargetVer =
    previewItem?.target_release_version || previewItem?.latest_version || '';
  const previewHasUpdate =
    Boolean(previewItem) &&
    Boolean(previewLocalVer) &&
    Boolean(previewTargetVer) &&
    portalVersionNewer(previewTargetVer, previewLocalVer);
  const previewThumb = previewItem
    ? previewItem.thumbnail || thumbMap[previewKey] || ''
    : '';
  const previewIsBookmarked = previewItem
    ? previewKey in bookmarkOverrides
      ? bookmarkOverrides[previewKey]
      : Boolean(previewItem.bookmarked)
    : false;

  return (
    <ModalBackdrop
      open
      id="modsInstallModalBackdrop"
      onClose={() => {
        if (previewStack.length > 0) {
          setPreviewStack((prev) => prev.slice(0, -1));
          return;
        }
        mods.closeInstallModal();
      }}
      closeOnEscape={!hasOverlayModal}
      closeOnBackdropClick={!hasOverlayModal}
    >
      <div
        className="mod-install-shell"
        onDragEnter={handleShellDragEnter}
        onDragOver={handleShellDragOver}
        onDragLeave={handleShellDragLeave}
        onDrop={handleShellDrop}
        onClick={(ev) => {
          if (!hasOverlayModal && ev.target === ev.currentTarget) {
            mods.closeInstallModal();
          }
        }}
      >
        <ModPortalFiltersSidebar
          reduced={reduced}
          facets={facets}
          spaceAgeState={spaceAgeState}
          onToggleSpaceAgeInclude={toggleSpaceAgeInclude}
          onToggleSpaceAgeExclude={toggleSpaceAgeExclude}
          categoryStates={categoryStates}
          onToggleCategoryInclude={toggleCategoryInclude}
          onToggleCategoryExclude={toggleCategoryExclude}
          selectedFv={selectedFv}
          serverFv={serverFv}
          versionOptions={versionOptions}
          onChangeVersion={handleChangeVersion}
          onlyOfficial={onlyOfficial}
          onChangeOnlyOfficial={handleChangeOnlyOfficial}
          onlyCommunity={onlyCommunity}
          onChangeOnlyCommunity={handleChangeOnlyCommunity}
          onlyBookmarked={onlyBookmarked}
          onChangeOnlyBookmarked={handleChangeOnlyBookmarked}
          canUseBookmarks={canUseBookmarks}
          bookmarksCount={bookmarksCount}
          includeDeprecated={includeDeprecated}
          onChangeIncludeDeprecated={handleChangeIncludeDeprecated}
          hideInstalled={hideInstalled}
          onChangeHideInstalled={handleChangeHideInstalled}
          onlyInstalled={onlyInstalled}
          onChangeOnlyInstalled={handleChangeOnlyInstalled}
          onlyUpdates={onlyUpdates}
          onChangeOnlyUpdates={handleChangeOnlyUpdates}
          hasCustomFilters={hasCustomFilters}
          onResetFilters={resetFilters}
          serverBusy={mods.serverBusy}
          blockUpdates={mods.blockUpdates}
          isDraggingFiles={isDraggingFiles}
          onArchiveFiles={handleArchiveFiles}
          onSaveFile={handleSaveFile}
          t={t}
        />

        <div
          className="fu-modal mod-install-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modsInstallModalHeading"
        >
          <div className="mod-install-dialog__header mod-install-dialog__header--compact">
            <div className="mod-install-dialog__header-left">
              <a
                href="https://mods.factorio.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="mod-install-dialog__portal-title-link"
                title={t('mod_list_portal_website_link')}
              >
                <span>{t('mod_install_tab_search')}</span>
                <AppIcon name="external_link" size={15} />
              </a>
              {canUseBookmarks && mods.portalUsername ? (
                <FactorioPortalUsername
                  username={mods.portalUsername}
                  source={mods.portalUsernameSource}
                  t={t}
                  className="mod-install-dialog__portal-user"
                />
              ) : (
                <button
                  type="button"
                  className="factorio-portal-username mod-install-dialog__portal-login-btn"
                  title={t('mod_list_portal_credentials_missing')}
                  onClick={() => {
                    mods.closeInstallModal();
                    goToProgramSettings('inpFactorioServiceUsername');
                  }}
                >
                  {t('mod_portal_login_badge')}
                </button>
              )}
            </div>
            <div className="mod-install-dialog__header-right">
              <button
                type="button"
                className="mod-install-dialog__close"
                aria-label={t('common_close')}
                title={t('common_close')}
                onClick={mods.closeInstallModal}
              >
                <AppIcon name="close" size={18} />
              </button>
            </div>
          </div>

          {mods.serverBusy ? (
            <div className="mod-install-dialog__busy-banner" role="status">
              <AppIcon name="warning" size={16} />
              <span>{t('mod_install_modal_server_busy_banner')}</span>
            </div>
          ) : null}

          {mods.blockUpdates ? (
            <div className="mod-install-dialog__busy-banner" role="status">
              <AppIcon name="update_disabled" size={16} />
              <span>{t('mod_install_modal_block_updates_banner')}</span>
            </div>
          ) : null}

          <div className="fu-modal__body mod-install-dialog__body">
            {isDraggingFiles ? (
              <div className="mod-install-drop-overlay" aria-hidden="true">
                <div className="mod-install-drop-overlay__box">
                  <AppIcon name="upload" size={32} />
                  <span className="mod-install-drop-overlay__title">
                    {t('mod_portal_drop_title')}
                  </span>
                  <span className="mod-install-drop-overlay__sub">
                    {t('mod_portal_drop_subtitle')}
                  </span>
                </div>
              </div>
            ) : null}

            {previewItem ? (
              <ModPortalPreviewPane
                seedItem={previewItem}
                initialSubTab={
                  previewInitialTab?.name === previewKey
                    ? previewInitialTab.tab
                    : 'description'
                }
                instanceId={mods.instanceId || ''}
                thumbUrl={previewThumb}
                localVersion={previewLocalVer}
                hasUpdate={previewHasUpdate}
                isBookmarked={previewIsBookmarked}
                bookmarkBusy={Boolean(bookmarkPending[previewKey])}
                canUseBookmarks={canUseBookmarks}
                serverBusy={mods.serverBusy}
                blockUpdates={mods.blockUpdates}
                onBack={() => setPreviewStack((prev) => prev.slice(0, -1))}
                onOpenMod={handleOpenNestedMod}
                onSelectOwner={handleSelectOwner}
                onToggleBookmark={() =>
                  void handleToggleBookmark(
                    previewItem.name,
                    previewIsBookmarked,
                  )
                }
                onPickVersion={() => mods.openVersionPicker(previewItem.name)}
                onInstall={() => void mods.installFromUrl(previewItem.name)}
                t={t}
              />
            ) : (
              <ModPortalSearchPane
                listRef={listRef}
                searchQuery={searchQuery}
                onChangeSearchQuery={setSearchQuery}
                debouncedQuery={debouncedQuery}
                ownerFilter={ownerFilter}
                onClearOwnerFilter={handleClearOwnerFilter}
                onSelectOwner={handleSelectOwner}
                searchInDescription={searchInDescription}
                onChangeSearchInDescription={handleChangeSearchInDescription}
                sortBy={sortBy}
                onChangeSortBy={handleChangeSortBy}
                onlyUpdates={onlyUpdates}
                visibleMatchedNames={visibleMatchedNames}
                selectedUpdates={selectedUpdates}
                allMatchedSelected={allMatchedSelected}
                onToggleSelectAllUpdates={handleToggleSelectAllUpdates}
                onToggleSelectUpdateItem={handleToggleSelectUpdateItem}
                onUpdateMany={handleUpdateMany}
                displayTotal={displayTotal}
                searchLoading={searchLoading}
                searchError={searchError}
                onForceRefresh={handleForceRefresh}
                visibleSearchResults={visibleSearchResults}
                installedByName={installedByName}
                thumbMap={thumbMap}
                bookmarkOverrides={bookmarkOverrides}
                bookmarkPending={bookmarkPending}
                canUseBookmarks={canUseBookmarks}
                serverBusy={mods.serverBusy}
                blockUpdates={mods.blockUpdates}
                onOpenPreview={handleOpenPreview}
                onToggleBookmark={handleToggleBookmarkSync}
                onPickVersion={handlePickVersion}
                onInstallMod={handleInstallMod}
                page={page}
                totalPages={totalPages}
                onChangePage={changePage}
                t={t}
              />
            )}
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
