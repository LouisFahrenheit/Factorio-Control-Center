export type FccModBadgeKind = 'official' | 'community';

export const OFFICIAL_FCC_MODS = new Set<string>([
  'fcc-metrics',
  'fcc-global-chat',
]);

export const COMMUNITY_FCC_MODS = new Set<string>();

export function getFccModBadgeKind(
  name: string | undefined | null,
): FccModBadgeKind | null {
  const key = String(name || '')
    .trim()
    .toLowerCase();
  if (!key) return null;
  if (OFFICIAL_FCC_MODS.has(key)) return 'official';
  if (COMMUNITY_FCC_MODS.has(key)) return 'community';
  return null;
}

export function isOfficialFccMod(name: string | undefined | null): boolean {
  return getFccModBadgeKind(name) === 'official';
}

export function isCommunityFccMod(name: string | undefined | null): boolean {
  return getFccModBadgeKind(name) === 'community';
}
