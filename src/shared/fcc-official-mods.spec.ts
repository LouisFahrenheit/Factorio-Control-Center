import {
  COMMUNITY_FCC_MODS,
  getFccModBadgeKind,
  isCommunityFccMod,
  isOfficialFccMod,
  OFFICIAL_FCC_MODS,
} from './fcc-official-mods';

describe('fcc-official-mods', () => {
  it('recognizes both official companion mods case-insensitively', () => {
    expect(OFFICIAL_FCC_MODS.has('fcc-metrics')).toBe(true);
    expect(OFFICIAL_FCC_MODS.has('fcc-global-chat')).toBe(true);
    expect(getFccModBadgeKind('fcc-metrics')).toBe('official');
    expect(getFccModBadgeKind(' FCC-Global-Chat ')).toBe('official');
    expect(isOfficialFccMod('fcc-metrics')).toBe(true);
    expect(isOfficialFccMod('fcc-global-chat')).toBe(true);
  });

  it('recognizes community mods when registered in COMMUNITY_FCC_MODS', () => {
    COMMUNITY_FCC_MODS.add('community-test-mod');
    try {
      expect(getFccModBadgeKind('Community-Test-Mod')).toBe('community');
      expect(isCommunityFccMod('community-test-mod')).toBe(true);
    } finally {
      COMMUNITY_FCC_MODS.delete('community-test-mod');
    }
  });

  it('returns null/false for third-party or empty mod names', () => {
    expect(getFccModBadgeKind('flib')).toBeNull();
    expect(getFccModBadgeKind('')).toBeNull();
    expect(getFccModBadgeKind(null)).toBeNull();
    expect(isOfficialFccMod('space-exploration')).toBe(false);
    expect(isCommunityFccMod('space-exploration')).toBe(false);
  });
});
