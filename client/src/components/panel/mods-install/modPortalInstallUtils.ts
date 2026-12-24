import type { ModPortalSortBy } from '../../../types/modJob';

export type FilterTriState = 'neutral' | 'include' | 'exclude';

export type PageToken = number | 'ellipsis-start' | 'ellipsis-end';

export type ModPortalTranslateFn = (
  key: string,
  ...args: (string | number)[]
) => string;

export const PORTAL_ASSETS_BASE = 'https://assets-mod.factorio.com';

export const PORTAL_CATEGORIES: readonly { slug: string; labelKey: string }[] =
  [
    { slug: 'content', labelKey: 'mod_portal_cat_content' },
    { slug: 'overhaul', labelKey: 'mod_portal_cat_overhaul' },
    { slug: 'tweaks', labelKey: 'mod_portal_cat_tweaks' },
    { slug: 'utilities', labelKey: 'mod_portal_cat_utilities' },
    { slug: 'scenarios', labelKey: 'mod_portal_cat_scenarios' },
    { slug: 'mod-packs', labelKey: 'mod_portal_cat_mod_packs' },
    { slug: 'localizations', labelKey: 'mod_portal_cat_localizations' },
    { slug: 'internal', labelKey: 'mod_portal_cat_internal' },
    { slug: 'no-category', labelKey: 'mod_portal_cat_no_category' },
  ];

export const DEFAULT_CATEGORY_STATES: Readonly<Record<string, FilterTriState>> =
  {
    internal: 'exclude',
  };

export const BASE_FACTORIO_VERSIONS: readonly string[] = [
  '2.1',
  '2.0',
  '1.1',
  '1.0',
  '0.18',
  '0.17',
  '0.16',
  '0.15',
  '0.14',
  '0.13',
];

export const PAGE_SIZE = 20;

export const PORTAL_SORT_OPTIONS: readonly {
  id: ModPortalSortBy;
  labelKey: string;
}[] = [
  { id: 'relevance', labelKey: 'mod_portal_sort_relevance' },
  { id: 'downloads', labelKey: 'mod_portal_sort_downloads' },
  { id: 'updated', labelKey: 'mod_portal_sort_updated' },
  { id: 'trending', labelKey: 'mod_portal_sort_trending' },
];

export function buildPageItems(current: number, total: number): PageToken[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const items: PageToken[] = [1];
  let start = Math.max(2, current - 1);
  let end = Math.min(total - 1, current + 1);
  if (current <= 3) {
    start = 2;
    end = Math.min(total - 1, 4);
  } else if (current >= total - 2) {
    start = Math.max(2, total - 3);
    end = total - 1;
  }
  if (start > 2) items.push('ellipsis-start');
  for (let p = start; p <= end; p += 1) {
    items.push(p);
  }
  if (end < total - 1) items.push('ellipsis-end');
  items.push(total);
  return items;
}

export function formatCompactDownloads(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}K`;
  }
  return String(count);
}

export function resolvePortalThumbUrl(thumbnail: string): string {
  const clean = String(thumbnail || '').trim();
  if (!clean) return '';
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
  if (clean.startsWith('/')) return `${PORTAL_ASSETS_BASE}${clean}`;
  return `${PORTAL_ASSETS_BASE}/${clean}`;
}

export function splitCategoryTriStates(
  categoryStates: Record<string, FilterTriState>,
): { includeCatsCsv: string; excludeCatsCsv: string } {
  const inc: string[] = [];
  const exc: string[] = [];
  for (const [slug, st] of Object.entries(categoryStates)) {
    if (st === 'include') inc.push(slug);
    else if (st === 'exclude') exc.push(slug);
  }
  return {
    includeCatsCsv: inc.sort().join(','),
    excludeCatsCsv: exc.sort().join(','),
  };
}

export function buildFactorioVersionOptions(
  serverFv: string,
  selectedFv: string,
): string[] {
  const set = new Set<string>(BASE_FACTORIO_VERSIONS);
  if (serverFv && serverFv !== 'any' && serverFv !== 'all') set.add(serverFv);
  if (selectedFv && selectedFv !== 'any' && selectedFv !== 'all') {
    set.add(selectedFv);
  }
  return Array.from(set).sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true }),
  );
}

export function hasActivePortalCustomFilters(params: {
  spaceAgeState: FilterTriState;
  onlyBookmarked: boolean;
  onlyOfficial: boolean;
  onlyCommunity: boolean;
  includeDeprecated: boolean;
  hideInstalled: boolean;
  onlyInstalled: boolean;
  onlyUpdates: boolean;
  ownerFilter: string;
  selectedFv: string;
  serverFv: string;
  categoryStates: Record<string, FilterTriState>;
}): boolean {
  if (params.spaceAgeState !== 'neutral') return true;
  if (
    params.onlyBookmarked ||
    params.onlyOfficial ||
    params.onlyCommunity ||
    params.includeDeprecated ||
    params.hideInstalled ||
    params.onlyInstalled ||
    params.onlyUpdates
  ) {
    return true;
  }
  if (params.ownerFilter) return true;
  if (
    params.selectedFv &&
    params.serverFv &&
    params.selectedFv !== params.serverFv
  ) {
    return true;
  }
  for (const { slug } of PORTAL_CATEGORIES) {
    const cur = params.categoryStates[slug] || 'neutral';
    const def = DEFAULT_CATEGORY_STATES[slug] || 'neutral';
    if (cur !== def) return true;
  }
  return false;
}
