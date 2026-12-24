import { memo, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { IconRosetteDiscountCheck, IconShieldCheck } from '@tabler/icons-react';
import { AppIcon } from '../../AppIcon';
import { COMMUNITY_FCC_MODS } from '../../../lib/modUtils';
import { SPACE_AGE_LIST_ICON_URL } from '../../../lib/serverListIcons';
import type { ModPortalSearchFacets } from '../../../types/modJob';
import {
  PORTAL_CATEGORIES,
  type FilterTriState,
  type ModPortalTranslateFn,
} from './modPortalInstallUtils';

function ExcludeIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <line x1="5.7" y1="5.7" x2="18.3" y2="18.3" />
    </svg>
  );
}

function TriStateFilterRow({
  id,
  label,
  count,
  state,
  excludeTip,
  badgeIcon,
  onToggleInclude,
  onToggleExclude,
}: {
  id: string;
  label: string;
  count: number;
  state: FilterTriState;
  excludeTip: string;
  badgeIcon?: boolean;
  onToggleInclude: () => void;
  onToggleExclude: () => void;
}) {
  const isIncluded = state === 'include';
  const isExcluded = state === 'exclude';

  return (
    <div
      className={
        'mod-portal-filter-row' +
        (isIncluded ? ' is-included' : '') +
        (isExcluded ? ' is-excluded' : '')
      }
    >
      <label className="mod-portal-filter-row__label" htmlFor={id}>
        <input
          type="checkbox"
          id={id}
          className="mod-portal-filter-row__check"
          checked={isIncluded}
          onChange={onToggleInclude}
        />
        <span className="mod-portal-filter-row__box" aria-hidden="true">
          {isIncluded ? <AppIcon name="check" size={11} /> : null}
        </span>
        <span className="mod-portal-filter-row__text">{label}</span>
        {badgeIcon ? (
          <span className="mod-portal-filter-row__sa-icon" aria-hidden="true">
            <img
              src={SPACE_AGE_LIST_ICON_URL}
              alt=""
              width={14}
              height={14}
              style={{ display: 'block', objectFit: 'contain' }}
            />
          </span>
        ) : null}
        <span className="mod-portal-filter-row__count">{count}</span>
      </label>
      <button
        type="button"
        className={
          'mod-portal-filter-row__exclude' + (isExcluded ? ' is-active' : '')
        }
        title={excludeTip}
        aria-label={`${excludeTip}: ${label}`}
        aria-pressed={isExcluded}
        onClick={onToggleExclude}
      >
        <ExcludeIcon />
      </button>
    </div>
  );
}

export interface ModPortalFiltersSidebarProps {
  reduced: boolean;
  facets: ModPortalSearchFacets;
  spaceAgeState: FilterTriState;
  onToggleSpaceAgeInclude: () => void;
  onToggleSpaceAgeExclude: () => void;
  categoryStates: Record<string, FilterTriState>;
  onToggleCategoryInclude: (slug: string) => void;
  onToggleCategoryExclude: (slug: string) => void;
  selectedFv: string;
  serverFv: string;
  versionOptions: string[];
  onChangeVersion: (ver: string) => void;
  onlyOfficial: boolean;
  onChangeOnlyOfficial: (checked: boolean) => void;
  onlyCommunity: boolean;
  onChangeOnlyCommunity: (checked: boolean) => void;
  onlyBookmarked: boolean;
  onChangeOnlyBookmarked: (checked: boolean) => void;
  canUseBookmarks: boolean;
  bookmarksCount: number;
  includeDeprecated: boolean;
  onChangeIncludeDeprecated: (checked: boolean) => void;
  hideInstalled: boolean;
  onChangeHideInstalled: (checked: boolean) => void;
  onlyInstalled: boolean;
  onChangeOnlyInstalled: (checked: boolean) => void;
  onlyUpdates: boolean;
  onChangeOnlyUpdates: (checked: boolean) => void;
  hasCustomFilters: boolean;
  onResetFilters: () => void;
  serverBusy: boolean;
  blockUpdates: boolean;
  isDraggingFiles: boolean;
  onArchiveFiles: (files: FileList | null) => void;
  onSaveFile: (file: File | null) => void;
  t: ModPortalTranslateFn;
}

export const ModPortalFiltersSidebar = memo(function ModPortalFiltersSidebar({
  reduced,
  facets,
  spaceAgeState,
  onToggleSpaceAgeInclude,
  onToggleSpaceAgeExclude,
  categoryStates,
  onToggleCategoryInclude,
  onToggleCategoryExclude,
  selectedFv,
  serverFv,
  versionOptions,
  onChangeVersion,
  onlyOfficial,
  onChangeOnlyOfficial,
  onlyCommunity,
  onChangeOnlyCommunity,
  onlyBookmarked,
  onChangeOnlyBookmarked,
  canUseBookmarks,
  bookmarksCount,
  includeDeprecated,
  onChangeIncludeDeprecated,
  hideInstalled,
  onChangeHideInstalled,
  onlyInstalled,
  onChangeOnlyInstalled,
  onlyUpdates,
  onChangeOnlyUpdates,
  hasCustomFilters,
  onResetFilters,
  serverBusy,
  blockUpdates,
  isDraggingFiles,
  onArchiveFiles,
  onSaveFile,
  t,
}: ModPortalFiltersSidebarProps) {
  const archiveInputRef = useRef<HTMLInputElement>(null);
  const saveInputRef = useRef<HTMLInputElement>(null);

  const sidebarMotionProps = reduced
    ? {}
    : {
        initial: { opacity: 0, x: -12 },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 0, x: -12 },
        transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] as const },
      };

  return (
    <AnimatePresence initial={false}>
      <motion.aside
        key="portal-sidebar"
        className="fu-modal mod-install-sidebar"
        aria-label={t('mod_portal_filter_categories')}
        {...sidebarMotionProps}
      >
        <div className="mod-install-sidebar__scroll">
          <section className="mod-install-sidebar__section">
            <h3 className="mod-install-sidebar__heading">
              {t('mod_portal_filter_expansion')}
            </h3>
            <TriStateFilterRow
              id="modFilterSpaceAge"
              label={t('mod_portal_filter_space_age')}
              count={facets.space_age || 0}
              state={spaceAgeState}
              excludeTip={t('mod_portal_filter_exclude_tip')}
              badgeIcon
              onToggleInclude={onToggleSpaceAgeInclude}
              onToggleExclude={onToggleSpaceAgeExclude}
            />
          </section>

          <section className="mod-install-sidebar__section">
            <h3 className="mod-install-sidebar__heading">
              {t('mod_portal_filter_categories')}
            </h3>
            <div className="mod-install-sidebar__list">
              {PORTAL_CATEGORIES.map((cat) => (
                <TriStateFilterRow
                  key={cat.slug}
                  id={`modFilterCat-${cat.slug}`}
                  label={t(cat.labelKey)}
                  count={facets.categories?.[cat.slug] || 0}
                  state={categoryStates[cat.slug] || 'neutral'}
                  excludeTip={t('mod_portal_filter_exclude_tip')}
                  onToggleInclude={() => onToggleCategoryInclude(cat.slug)}
                  onToggleExclude={() => onToggleCategoryExclude(cat.slug)}
                />
              ))}
            </div>
          </section>

          <section className="mod-install-sidebar__section">
            <h3 className="mod-install-sidebar__heading">
              {t('mod_portal_filter_factorio_version')}
            </h3>
            <select
              id="modFilterFactorioVersion"
              className="input mod-install-sidebar__version-select"
              value={selectedFv || serverFv || 'any'}
              onChange={(e) => onChangeVersion(e.target.value)}
            >
              {versionOptions.map((ver) => (
                <option key={ver} value={ver}>
                  {ver}
                </option>
              ))}
              <option value="any">{t('mod_portal_filter_version_all')}</option>
            </select>
          </section>

          <section className="mod-install-sidebar__section mod-install-sidebar__section--flags">
            <label
              className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
              htmlFor="modFilterOnlyOfficial"
            >
              <input
                type="checkbox"
                id="modFilterOnlyOfficial"
                className="mod-portal-filter-row__check"
                checked={onlyOfficial}
                onChange={(e) => onChangeOnlyOfficial(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {onlyOfficial ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_only_official')}
              </span>
              <span
                className="mod-portal-filter-row__official-icon"
                aria-hidden="true"
              >
                <IconRosetteDiscountCheck size={14} stroke={2} />
              </span>
              <span className="mod-portal-filter-row__count">
                {facets.official ?? 0}
              </span>
            </label>

            {COMMUNITY_FCC_MODS.size > 0 || onlyCommunity ? (
              <label
                className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
                htmlFor="modFilterOnlyCommunity"
              >
                <input
                  type="checkbox"
                  id="modFilterOnlyCommunity"
                  className="mod-portal-filter-row__check"
                  checked={onlyCommunity}
                  onChange={(e) => onChangeOnlyCommunity(e.target.checked)}
                />
                <span className="mod-portal-filter-row__box" aria-hidden="true">
                  {onlyCommunity ? <AppIcon name="check" size={11} /> : null}
                </span>
                <span className="mod-portal-filter-row__text">
                  {t('mod_portal_filter_only_community')}
                </span>
                <span
                  className="mod-portal-filter-row__community-icon"
                  aria-hidden="true"
                >
                  <IconShieldCheck size={14} stroke={2} />
                </span>
                <span className="mod-portal-filter-row__count">
                  {facets.community ?? 0}
                </span>
              </label>
            ) : null}

            <label
              className={
                'mod-portal-filter-row__label mod-portal-filter-row__label--flag' +
                (!canUseBookmarks ? ' is-disabled' : '')
              }
              htmlFor="modFilterOnlyBookmarked"
              title={
                !canUseBookmarks
                  ? t('mod_list_portal_credentials_missing')
                  : blockUpdates
                    ? t('updates_blocked_by_instance_setting')
                    : undefined
              }
            >
              <input
                type="checkbox"
                id="modFilterOnlyBookmarked"
                className="mod-portal-filter-row__check"
                checked={onlyBookmarked}
                disabled={!canUseBookmarks}
                onChange={(e) => onChangeOnlyBookmarked(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {onlyBookmarked ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_only_bookmarked')}
              </span>
              {canUseBookmarks ? (
                <span className="mod-portal-filter-row__count">
                  {facets.bookmarked ?? bookmarksCount}
                </span>
              ) : null}
            </label>

            <label
              className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
              htmlFor="modFilterIncludeDeprecated"
            >
              <input
                type="checkbox"
                id="modFilterIncludeDeprecated"
                className="mod-portal-filter-row__check"
                checked={includeDeprecated}
                onChange={(e) => onChangeIncludeDeprecated(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {includeDeprecated ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_include_deprecated')}
              </span>
            </label>

            <label
              className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
              htmlFor="modFilterHideInstalled"
            >
              <input
                type="checkbox"
                id="modFilterHideInstalled"
                className="mod-portal-filter-row__check"
                checked={hideInstalled}
                onChange={(e) => onChangeHideInstalled(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {hideInstalled ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_hide_installed')}
              </span>
            </label>

            <label
              className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
              htmlFor="modFilterOnlyInstalled"
            >
              <input
                type="checkbox"
                id="modFilterOnlyInstalled"
                className="mod-portal-filter-row__check"
                checked={onlyInstalled}
                onChange={(e) => onChangeOnlyInstalled(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {onlyInstalled ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_only_installed')}
              </span>
            </label>

            <label
              className="mod-portal-filter-row__label mod-portal-filter-row__label--flag"
              htmlFor="modFilterOnlyUpdates"
            >
              <input
                type="checkbox"
                id="modFilterOnlyUpdates"
                className="mod-portal-filter-row__check"
                checked={onlyUpdates}
                onChange={(e) => onChangeOnlyUpdates(e.target.checked)}
              />
              <span className="mod-portal-filter-row__box" aria-hidden="true">
                {onlyUpdates ? <AppIcon name="check" size={11} /> : null}
              </span>
              <span className="mod-portal-filter-row__text">
                {t('mod_portal_filter_only_updates')}
              </span>
            </label>
          </section>

          {hasCustomFilters ? (
            <button
              type="button"
              className="btn btn--with-icon mod-install-sidebar__reset"
              onClick={onResetFilters}
            >
              <AppIcon name="reset" size={14} />
              {t('mod_portal_filter_reset_btn')}
            </button>
          ) : null}

          <section className="mod-install-sidebar__section mod-install-sidebar__actions">
            <input
              ref={archiveInputRef}
              type="file"
              accept=".zip,.dat,application/zip,application/octet-stream"
              multiple
              hidden
              onChange={(e) => {
                onArchiveFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={saveInputRef}
              type="file"
              accept=".zip"
              hidden
              onChange={(e) => {
                onSaveFile(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn--with-icon mod-install-sidebar__action-btn"
              disabled={serverBusy || blockUpdates || !canUseBookmarks}
              title={
                !canUseBookmarks
                  ? t('mod_list_portal_credentials_missing')
                  : blockUpdates
                    ? t('updates_blocked_by_instance_setting')
                    : undefined
              }
              onClick={() => saveInputRef.current?.click()}
            >
              <AppIcon name="save" size={15} />
              <span>{t('mod_install_tab_save')}</span>
            </button>
            <div
              className={
                'mod-install-sidebar__upload-card' +
                (isDraggingFiles ? ' is-dragover' : '')
              }
            >
              <button
                type="button"
                className="btn btn--with-icon mod-install-sidebar__action-btn"
                disabled={serverBusy || blockUpdates}
                title={
                  blockUpdates
                    ? t('updates_blocked_by_instance_setting')
                    : undefined
                }
                onClick={() => archiveInputRef.current?.click()}
              >
                <AppIcon name="upload" size={15} />
                <span>{t('mod_install_tab_archive')}</span>
              </button>
              <p className="mod-install-sidebar__upload-hint">
                {t('mod_install_archive_sidebar_hint')}
              </p>
            </div>
          </section>
        </div>
      </motion.aside>
    </AnimatePresence>
  );
});
