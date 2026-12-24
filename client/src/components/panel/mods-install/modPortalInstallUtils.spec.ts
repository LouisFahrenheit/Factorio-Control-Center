import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATEGORY_STATES,
  PORTAL_ASSETS_BASE,
  buildFactorioVersionOptions,
  buildPageItems,
  formatCompactDownloads,
  hasActivePortalCustomFilters,
  resolvePortalThumbUrl,
  splitCategoryTriStates,
} from './modPortalInstallUtils';

describe('modPortalInstallUtils', () => {
  describe('buildPageItems', () => {
    it('returns full page list when total <= 7', () => {
      expect(buildPageItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
      expect(buildPageItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    it('renders start, middle, and end ellipsis windows for large totals', () => {
      expect(buildPageItems(2, 12)).toEqual([1, 2, 3, 4, 'ellipsis-end', 12]);
      expect(buildPageItems(6, 12)).toEqual([
        1,
        'ellipsis-start',
        5,
        6,
        7,
        'ellipsis-end',
        12,
      ]);
      expect(buildPageItems(11, 12)).toEqual([
        1,
        'ellipsis-start',
        9,
        10,
        11,
        12,
      ]);
    });
  });

  describe('formatCompactDownloads', () => {
    it('formats invalid, small, thousands, and millions download counts', () => {
      expect(formatCompactDownloads(0)).toBe('0');
      expect(formatCompactDownloads(-5)).toBe('0');
      expect(formatCompactDownloads(Number.NaN)).toBe('0');
      expect(formatCompactDownloads(420)).toBe('420');
      expect(formatCompactDownloads(1_500)).toBe('1.5K');
      expect(formatCompactDownloads(125_000)).toBe('125K');
      expect(formatCompactDownloads(2_400_000)).toBe('2.4M');
      expect(formatCompactDownloads(15_000_000)).toBe('15M');
    });
  });

  describe('resolvePortalThumbUrl', () => {
    it('resolves empty, absolute, leading-slash, and relative thumbnail paths', () => {
      expect(resolvePortalThumbUrl('')).toBe('');
      expect(resolvePortalThumbUrl('https://cdn.example.com/a.png')).toBe(
        'https://cdn.example.com/a.png',
      );
      expect(resolvePortalThumbUrl('/assets/thumb.png')).toBe(
        `${PORTAL_ASSETS_BASE}/assets/thumb.png`,
      );
      expect(resolvePortalThumbUrl('assets/thumb.png')).toBe(
        `${PORTAL_ASSETS_BASE}/assets/thumb.png`,
      );
    });
  });

  describe('splitCategoryTriStates', () => {
    it('groups included and excluded slugs into sorted CSV strings', () => {
      expect(
        splitCategoryTriStates({
          tweaks: 'include',
          content: 'include',
          internal: 'exclude',
          utilities: 'neutral',
          overhaul: 'exclude',
        }),
      ).toEqual({
        includeCatsCsv: 'content,tweaks',
        excludeCatsCsv: 'internal,overhaul',
      });
    });
  });

  describe('buildFactorioVersionOptions', () => {
    it('includes custom versions, ignores any/all, and sorts descending', () => {
      const opts = buildFactorioVersionOptions('2.2', 'any');
      expect(opts[0]).toBe('2.2');
      expect(opts).not.toContain('any');
      expect(opts).not.toContain('all');
      expect(opts).toContain('2.0');
      expect(opts[opts.length - 1]).toBe('0.13');
    });
  });

  describe('hasActivePortalCustomFilters', () => {
    const baseParams = {
      spaceAgeState: 'neutral' as const,
      onlyBookmarked: false,
      onlyOfficial: false,
      onlyCommunity: false,
      includeDeprecated: false,
      hideInstalled: false,
      onlyInstalled: false,
      onlyUpdates: false,
      ownerFilter: '',
      selectedFv: '2.0',
      serverFv: '2.0',
      categoryStates: { ...DEFAULT_CATEGORY_STATES },
    };

    it('returns false for default filters and true when any filter changes', () => {
      expect(hasActivePortalCustomFilters(baseParams)).toBe(false);
      expect(
        hasActivePortalCustomFilters({ ...baseParams, onlyOfficial: true }),
      ).toBe(true);
      expect(
        hasActivePortalCustomFilters({ ...baseParams, ownerFilter: 'wube' }),
      ).toBe(true);
      expect(
        hasActivePortalCustomFilters({ ...baseParams, selectedFv: '1.1' }),
      ).toBe(true);
      expect(
        hasActivePortalCustomFilters({
          ...baseParams,
          categoryStates: { internal: 'neutral' },
        }),
      ).toBe(true);
    });
  });
});
