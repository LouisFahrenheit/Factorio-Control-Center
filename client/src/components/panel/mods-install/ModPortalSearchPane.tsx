import { memo, useState, type RefObject } from 'react';
import { AppIcon } from '../../AppIcon';
import { SearchField } from '../../SearchField';
import { FccModBadge } from '../FccModBadge';
import {
  formatPanelDateOnly,
  formatRelativeAge,
} from '../../../lib/datetimeUtils';
import { getModPortalUrl, portalVersionNewer } from '../../../lib/modUtils';
import { SPACE_AGE_LIST_ICON_URL } from '../../../lib/serverListIcons';
import type {
  ModPortalSearchItem,
  ModPortalSortBy,
} from '../../../types/modJob';
import {
  PAGE_SIZE,
  PORTAL_SORT_OPTIONS,
  buildPageItems,
  formatCompactDownloads,
  resolvePortalThumbUrl,
  type ModPortalTranslateFn,
} from './modPortalInstallUtils';

function BookmarkIcon({ active }: { active: boolean }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill={active ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function ModThumb({ thumbnail, title }: { thumbnail: string; title: string }) {
  const src = resolvePortalThumbUrl(thumbnail);
  const [failedSrc, setFailedSrc] = useState('');
  const [loadedSrc, setLoadedSrc] = useState('');
  const failed = Boolean(src) && failedSrc === src;
  const loaded = Boolean(src) && loadedSrc === src;

  if (!src || failed) {
    return (
      <div
        className="mod-install-card__thumb mod-install-card__thumb--fallback"
        aria-hidden="true"
      >
        <AppIcon name="package" size={22} />
      </div>
    );
  }
  return (
    <div className="mod-install-card__thumb">
      {!loaded ? (
        <span
          className="mod-install-card__thumb-placeholder"
          aria-hidden="true"
        >
          <AppIcon name="package" size={22} />
        </span>
      ) : null}
      <img
        src={src}
        alt={title}
        loading="lazy"
        className={loaded ? 'is-loaded' : ''}
        onLoad={() => setLoadedSrc(src)}
        onError={() => setFailedSrc(src)}
      />
    </div>
  );
}

export interface ModPortalSearchPaneProps {
  listRef: RefObject<HTMLDivElement | null>;
  searchQuery: string;
  onChangeSearchQuery: (val: string) => void;
  debouncedQuery: string;
  ownerFilter: string;
  onClearOwnerFilter: () => void;
  onSelectOwner: (owner: string) => void;
  searchInDescription: boolean;
  onChangeSearchInDescription: (checked: boolean) => void;
  sortBy: ModPortalSortBy;
  onChangeSortBy: (sort: ModPortalSortBy) => void;
  onlyUpdates: boolean;
  visibleMatchedNames: string[];
  selectedUpdates: Set<string>;
  allMatchedSelected: boolean;
  onToggleSelectAllUpdates: () => void;
  onToggleSelectUpdateItem: (modName: string, checked: boolean) => void;
  onUpdateMany: (names: string[]) => void;
  displayTotal: number;
  searchLoading: boolean;
  searchError: string;
  onForceRefresh: () => void;
  visibleSearchResults: ModPortalSearchItem[];
  installedByName: Map<string, string>;
  thumbMap: Record<string, string>;
  bookmarkOverrides: Record<string, boolean>;
  bookmarkPending: Record<string, boolean>;
  canUseBookmarks: boolean;
  serverBusy: boolean;
  blockUpdates: boolean;
  onOpenPreview: (item: ModPortalSearchItem) => void;
  onToggleBookmark: (modName: string, currentlyBookmarked: boolean) => void;
  onPickVersion: (modName: string) => void;
  onInstallMod: (modName: string) => void;
  page: number;
  totalPages: number;
  onChangePage: (nextPage: number) => void;
  t: ModPortalTranslateFn;
}

export const ModPortalSearchPane = memo(function ModPortalSearchPane({
  listRef,
  searchQuery,
  onChangeSearchQuery,
  debouncedQuery,
  ownerFilter,
  onClearOwnerFilter,
  onSelectOwner,
  searchInDescription,
  onChangeSearchInDescription,
  sortBy,
  onChangeSortBy,
  onlyUpdates,
  visibleMatchedNames,
  selectedUpdates,
  allMatchedSelected,
  onToggleSelectAllUpdates,
  onToggleSelectUpdateItem,
  onUpdateMany,
  displayTotal,
  searchLoading,
  searchError,
  onForceRefresh,
  visibleSearchResults,
  installedByName,
  thumbMap,
  bookmarkOverrides,
  bookmarkPending,
  canUseBookmarks,
  serverBusy,
  blockUpdates,
  onOpenPreview,
  onToggleBookmark,
  onPickVersion,
  onInstallMod,
  page,
  totalPages,
  onChangePage,
  t,
}: ModPortalSearchPaneProps) {
  return (
    <div className="mod-install-pane mod-install-pane--search">
      <div className="mod-install-search__bar">
        <SearchField
          type="search"
          id="modPortalSearchInput"
          className="mod-install-search__input"
          placeholder={t('mod_install_search_placeholder')}
          autoComplete="off"
          spellCheck={false}
          value={searchQuery}
          onChange={(e) => onChangeSearchQuery(e.target.value)}
        />
        {ownerFilter ? (
          <button
            type="button"
            className="mod-install-search__owner-chip"
            onClick={onClearOwnerFilter}
          >
            <AppIcon name="users" size={13} />
            <span>{t('mod_portal_owner_chip_label', ownerFilter)}</span>
            <AppIcon name="close" size={12} />
          </button>
        ) : null}
        <label
          htmlFor="modPortalSearchInDesc"
          className="mod-install-search__desc-check"
        >
          <input
            type="checkbox"
            id="modPortalSearchInDesc"
            className="mod-portal-filter-row__check"
            checked={searchInDescription}
            onChange={(e) => onChangeSearchInDescription(e.target.checked)}
          />
          <span className="mod-portal-filter-row__box" aria-hidden="true">
            {searchInDescription ? <AppIcon name="check" size={11} /> : null}
          </span>
          <span>{t('mod_portal_search_in_description')}</span>
        </label>
      </div>

      <div className="mod-install-search__controls">
        <div
          className="mod-install-search__sorts"
          role="group"
          aria-label="Sort"
        >
          {PORTAL_SORT_OPTIONS.map((opt) => {
            const active = sortBy === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className={
                  'mod-install-search__sort-btn' + (active ? ' is-active' : '')
                }
                aria-pressed={active}
                onClick={() => onChangeSortBy(opt.id)}
              >
                {t(opt.labelKey)}
              </button>
            );
          })}
        </div>

        {onlyUpdates ? (
          <div className="mod-install-search__bulk">
            <button
              type="button"
              className="btn btn--with-icon mod-install-search__bulk-btn"
              disabled={visibleMatchedNames.length === 0}
              onClick={onToggleSelectAllUpdates}
            >
              <AppIcon
                name={allMatchedSelected ? 'close' : 'check'}
                size={14}
              />
              {allMatchedSelected
                ? t('mod_portal_deselect_all_btn')
                : t('mod_portal_select_all_btn')}
            </button>
            <button
              type="button"
              className="btn btn--with-icon mod-install-search__bulk-btn"
              disabled={
                selectedUpdates.size === 0 || serverBusy || blockUpdates
              }
              title={
                blockUpdates
                  ? t('updates_blocked_by_instance_setting')
                  : undefined
              }
              onClick={() => onUpdateMany(Array.from(selectedUpdates))}
            >
              <AppIcon name="package_update" size={14} />
              {t('mod_portal_update_selected_btn', selectedUpdates.size)}
            </button>
            <button
              type="button"
              className="btn btn--with-icon btn--update-available mod-install-search__bulk-btn"
              disabled={
                visibleMatchedNames.length === 0 || serverBusy || blockUpdates
              }
              title={
                blockUpdates
                  ? t('updates_blocked_by_instance_setting')
                  : undefined
              }
              onClick={() => onUpdateMany(visibleMatchedNames)}
            >
              <AppIcon name="package_update" size={14} />
              {t('mod_portal_update_all_btn', visibleMatchedNames.length)}
            </button>
          </div>
        ) : null}

        <div className="mod-install-search__total">
          {searchLoading ? (
            <span className="spinner spinner--sm" aria-hidden="true" />
          ) : null}
          <span className="mod-install-search__total-text">
            {t('mod_portal_total_mods', displayTotal.toLocaleString())}
          </span>
          <button
            type="button"
            className={
              'mod-install-search__refresh-btn' +
              (searchLoading ? ' is-spinning' : '')
            }
            title={t('mod_portal_refresh_catalog_tip')}
            aria-label={t('mod_portal_refresh_catalog_tip')}
            disabled={searchLoading}
            onClick={onForceRefresh}
          >
            <AppIcon name="refresh" size={14} />
          </button>
        </div>
      </div>

      {searchError ? (
        <div className="mod-install-search__state mod-install-search__state--error">
          <AppIcon name="warning" size={20} />
          <span>{searchError}</span>
        </div>
      ) : searchLoading && visibleSearchResults.length === 0 ? (
        <div className="mod-install-search__list" aria-hidden="true">
          {Array.from({ length: 6 }, (_, idx) => (
            <div
              key={idx}
              className="mod-install-card mod-install-card--skeleton"
            >
              <div className="mod-install-card__thumb mod-install-card__skeleton-box" />
              <div className="mod-install-card__main">
                <div className="mod-install-card__skeleton-line mod-install-card__skeleton-line--title" />
                <div className="mod-install-card__skeleton-line mod-install-card__skeleton-line--sub" />
              </div>
            </div>
          ))}
        </div>
      ) : visibleSearchResults.length === 0 ? (
        <div className="mod-install-search__state">
          <AppIcon
            name={
              onlyUpdates && !debouncedQuery && !ownerFilter
                ? 'check'
                : 'search'
            }
            size={22}
          />
          <span>
            {onlyUpdates && !debouncedQuery && !ownerFilter
              ? t('mod_portal_no_updates')
              : t('mod_install_search_empty')}
          </span>
        </div>
      ) : (
        <>
          <div className="mod-install-search__list" ref={listRef}>
            {visibleSearchResults.map((item) => {
              const key = item.name.toLowerCase();
              const localVer =
                installedByName.get(key) || item.installed_version || '';
              const targetVer =
                item.target_release_version || item.latest_version;
              const hasUpdate =
                Boolean(localVer) &&
                Boolean(targetVer) &&
                portalVersionNewer(targetVer, localVer);
              const portalModUrl = getModPortalUrl(item.name);
              const resolvedThumb = item.thumbnail || thumbMap[key] || '';
              const isBookmarked =
                key in bookmarkOverrides
                  ? bookmarkOverrides[key]
                  : Boolean(item.bookmarked);

              return (
                <div
                  key={item.name}
                  className={
                    'mod-install-card' +
                    (onlyUpdates && selectedUpdates.has(item.name)
                      ? ' is-selected'
                      : '')
                  }
                >
                  {onlyUpdates ? (
                    <label
                      className="mod-install-card__select"
                      title={t('mod_portal_select_for_update')}
                    >
                      <input
                        type="checkbox"
                        className="mod-portal-filter-row__check"
                        checked={selectedUpdates.has(item.name)}
                        onChange={(e) =>
                          onToggleSelectUpdateItem(item.name, e.target.checked)
                        }
                      />
                      <span
                        className="mod-portal-filter-row__box"
                        aria-hidden="true"
                      >
                        {selectedUpdates.has(item.name) ? (
                          <AppIcon name="check" size={11} />
                        ) : null}
                      </span>
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="mod-install-card__thumb-btn"
                    onClick={() => onOpenPreview(item)}
                    aria-label={item.title}
                  >
                    <ModThumb thumbnail={resolvedThumb} title={item.title} />
                  </button>
                  <div className="mod-install-card__main">
                    <div className="mod-install-card__head">
                      <button
                        type="button"
                        className="mod-install-card__title mod-install-card__title--btn"
                        title={item.title}
                        onClick={() => onOpenPreview(item)}
                      >
                        {item.title}
                      </button>
                      <FccModBadge name={item.name} t={t} />
                      {targetVer ? (
                        <span
                          className="mod-install-card__id"
                          title={
                            item.latest_version &&
                            item.latest_version !== targetVer
                              ? `v${item.latest_version}`
                              : undefined
                          }
                        >
                          v{targetVer}
                        </span>
                      ) : null}
                      {item.requires_space_age ? (
                        <span className="mod-install-card__sa-pill">
                          <img
                            src={SPACE_AGE_LIST_ICON_URL}
                            alt=""
                            width={12}
                            height={12}
                            style={{
                              display: 'block',
                              objectFit: 'contain',
                            }}
                          />
                          Space Age
                        </span>
                      ) : null}
                      {localVer ? (
                        <span
                          className={
                            'mod-install-card__badge' +
                            (hasUpdate
                              ? ' mod-install-card__badge--update'
                              : ' mod-install-card__badge--installed')
                          }
                        >
                          <AppIcon
                            name={hasUpdate ? 'update' : 'check'}
                            size={12}
                          />
                          {t('mod_install_search_installed_badge', localVer)}
                        </span>
                      ) : null}
                    </div>
                    {item.summary ? (
                      <p
                        className="mod-install-card__summary"
                        title={item.summary}
                      >
                        {item.summary}
                      </p>
                    ) : null}
                    <div className="mod-install-card__stats">
                      {item.owner ? (
                        <button
                          type="button"
                          className={
                            'mod-install-card__owner-btn' +
                            (ownerFilter.toLowerCase() ===
                            item.owner.toLowerCase()
                              ? ' is-active'
                              : '')
                          }
                          title={t(
                            'mod_portal_filter_by_owner_tip',
                            item.owner,
                          )}
                          onClick={() => onSelectOwner(item.owner)}
                        >
                          <AppIcon name="users" size={13} />
                          <span>{item.owner}</span>
                        </button>
                      ) : null}
                      <span className="mod-install-card__stat">
                        <AppIcon name="download" size={13} />
                        {formatCompactDownloads(item.downloads_count)}
                      </span>
                      {item.released_at ? (
                        <span
                          className="mod-install-card__stat"
                          title={formatPanelDateOnly(item.released_at)}
                        >
                          <AppIcon name="schedule" size={13} />
                          {formatRelativeAge(item.released_at)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="mod-install-card__actions">
                    <button
                      type="button"
                      className={
                        'btn btn--toolbar-icon mod-install-card__bookmark-btn' +
                        (isBookmarked ? ' is-bookmarked' : '')
                      }
                      title={
                        !canUseBookmarks
                          ? t('mod_list_portal_credentials_missing')
                          : isBookmarked
                            ? t('mod_portal_bookmark_remove')
                            : t('mod_portal_bookmark_add')
                      }
                      aria-label={
                        isBookmarked
                          ? t('mod_portal_bookmark_remove')
                          : t('mod_portal_bookmark_add')
                      }
                      aria-pressed={isBookmarked}
                      disabled={
                        !canUseBookmarks || Boolean(bookmarkPending[key])
                      }
                      onClick={() => onToggleBookmark(item.name, isBookmarked)}
                    >
                      <BookmarkIcon active={isBookmarked} />
                    </button>
                    {portalModUrl ? (
                      <a
                        href={portalModUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn--toolbar-icon"
                        title={t('mod_list_open_portal_btn')}
                        aria-label={t('mod_list_open_portal_btn')}
                      >
                        <AppIcon name="open_portal" size={15} />
                      </a>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--toolbar-icon"
                      title={
                        !canUseBookmarks
                          ? t('mod_list_portal_credentials_missing')
                          : t('mod_install_search_pick_version_btn')
                      }
                      aria-label={t('mod_install_search_pick_version_btn')}
                      disabled={serverBusy || !canUseBookmarks}
                      onClick={() => onPickVersion(item.name)}
                    >
                      <AppIcon name="history" size={15} />
                    </button>
                    <button
                      type="button"
                      className={
                        'btn btn--with-icon mod-install-card__install-btn' +
                        (hasUpdate ? ' btn--update-available' : '') +
                        (localVer && !hasUpdate ? ' is-installed' : '')
                      }
                      title={
                        !canUseBookmarks
                          ? t('mod_list_portal_credentials_missing')
                          : blockUpdates
                            ? t('updates_blocked_by_instance_setting')
                            : undefined
                      }
                      disabled={
                        (Boolean(localVer) && !hasUpdate) ||
                        serverBusy ||
                        blockUpdates ||
                        !canUseBookmarks
                      }
                      onClick={() => onInstallMod(item.name)}
                    >
                      <AppIcon
                        name={
                          hasUpdate
                            ? 'package_update'
                            : localVer
                              ? 'check'
                              : 'download'
                        }
                        size={15}
                      />
                      {hasUpdate
                        ? t('mod_install_search_update_btn')
                        : localVer
                          ? t('mod_install_search_installed_btn')
                          : t('mod_install_search_install_btn')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {totalPages > 1 ? (
            <div className="mod-install-pagination">
              <span className="mod-install-pagination__range">
                {t(
                  'mod_portal_page_range',
                  ((page - 1) * PAGE_SIZE + 1).toLocaleString(),
                  Math.min(page * PAGE_SIZE, displayTotal).toLocaleString(),
                  displayTotal.toLocaleString(),
                )}
              </span>
              <div className="mod-install-pagination__buttons">
                <button
                  type="button"
                  className="mod-install-pagination__btn"
                  disabled={page <= 1 || searchLoading}
                  title={t('mod_portal_page_prev')}
                  aria-label={t('mod_portal_page_prev')}
                  onClick={() => onChangePage(page - 1)}
                >
                  ‹
                </button>
                {buildPageItems(page, totalPages).map((tok) =>
                  typeof tok === 'number' ? (
                    <button
                      key={tok}
                      type="button"
                      className={
                        'mod-install-pagination__btn' +
                        (tok === page ? ' is-active' : '')
                      }
                      aria-current={tok === page ? 'page' : undefined}
                      disabled={searchLoading}
                      onClick={() => onChangePage(tok)}
                    >
                      {tok}
                    </button>
                  ) : (
                    <span
                      key={tok}
                      className="mod-install-pagination__ellipsis"
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ),
                )}
                <button
                  type="button"
                  className="mod-install-pagination__btn"
                  disabled={page >= totalPages || searchLoading}
                  title={t('mod_portal_page_next')}
                  aria-label={t('mod_portal_page_next')}
                  onClick={() => onChangePage(page + 1)}
                >
                  ›
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
});
