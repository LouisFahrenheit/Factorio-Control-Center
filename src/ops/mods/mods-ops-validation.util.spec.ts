import {
  checkVersionConstraint,
  createEmptyModCheckState,
  extractManifestPortalDependencies,
  isPortalMissingMod,
  isValidModIdentifier,
  isValidModVersion,
  parseCsvParam,
  parseDepOperatorAndVersion,
} from './mods-ops-validation.util';

describe('mods-ops-validation.util', () => {
  describe('createEmptyModCheckState', () => {
    it('returns default idle state with distinct results maps', () => {
      const a = createEmptyModCheckState();
      const b = createEmptyModCheckState();
      expect(a).toEqual({
        ok: true,
        running: false,
        started_at: 0,
        finished_at: 0,
        total: 0,
        done: 0,
        ok_count: 0,
        failed: 0,
        error: '',
        generation: 0,
        results: {},
      });
      a.results.flib = { ok: true, version: '0.14.0', error: '' };
      expect(b.results).toEqual({});
    });
  });

  describe('isValidModIdentifier', () => {
    it('accepts normal Factorio mod names', () => {
      expect(isValidModIdentifier('flib')).toBe(true);
      expect(isValidModIdentifier('space-exploration_postprocess')).toBe(true);
      expect(isValidModIdentifier('a'.repeat(120))).toBe(true);
    });

    it('rejects empty, oversized, traversal, forbidden and control chars', () => {
      expect(isValidModIdentifier('')).toBe(false);
      expect(isValidModIdentifier('a'.repeat(121))).toBe(false);
      expect(isValidModIdentifier('.')).toBe(false);
      expect(isValidModIdentifier('..')).toBe(false);
      expect(isValidModIdentifier('foo..bar')).toBe(false);
      expect(isValidModIdentifier('foo/bar')).toBe(false);
      expect(isValidModIdentifier('foo\\bar')).toBe(false);
      expect(isValidModIdentifier('foo:bar')).toBe(false);
      expect(isValidModIdentifier('foo*bar')).toBe(false);
      expect(isValidModIdentifier('foo?bar')).toBe(false);
      expect(isValidModIdentifier('foo"bar')).toBe(false);
      expect(isValidModIdentifier('foo<bar>')).toBe(false);
      expect(isValidModIdentifier('foo|bar')).toBe(false);
      expect(isValidModIdentifier('foo\x00bar')).toBe(false);
      expect(isValidModIdentifier('foo\x1fbar')).toBe(false);
    });
  });

  describe('isValidModVersion', () => {
    it('accepts 2 to 4 numeric segments', () => {
      expect(isValidModVersion('1.0')).toBe(true);
      expect(isValidModVersion('1.2.3')).toBe(true);
      expect(isValidModVersion('1.2.3.4')).toBe(true);
    });

    it('rejects invalid version formats', () => {
      expect(isValidModVersion('1')).toBe(false);
      expect(isValidModVersion('1.2.3.4.5')).toBe(false);
      expect(isValidModVersion('v1.0.0')).toBe(false);
      expect(isValidModVersion('1.0-beta')).toBe(false);
      expect(isValidModVersion('')).toBe(false);
    });
  });

  describe('parseCsvParam', () => {
    it('normalizes comma-separated strings and arrays', () => {
      expect(parseCsvParam(' Content, Utilities , , Combat ')).toEqual([
        'content',
        'utilities',
        'combat',
      ]);
      expect(parseCsvParam([' Content ', '', 'MOD-PACK'])).toEqual([
        'content',
        'mod-pack',
      ]);
      expect(parseCsvParam('')).toEqual([]);
      expect(parseCsvParam(null)).toEqual([]);
      expect(parseCsvParam(undefined)).toEqual([]);
    });
  });

  describe('checkVersionConstraint', () => {
    it('evaluates supported comparison operators', () => {
      expect(checkVersionConstraint('1.2.0', '>=', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.1.9', '>=', '1.2.0')).toBe(false);
      expect(checkVersionConstraint('1.2.0', '<=', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.2.1', '<=', '1.2.0')).toBe(false);
      expect(checkVersionConstraint('1.2.1', '!=', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.2.0', '!=', '1.2.0')).toBe(false);
      expect(checkVersionConstraint('1.2.1', '>', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.2.0', '>', '1.2.0')).toBe(false);
      expect(checkVersionConstraint('1.1.9', '<', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.2.0', '<', '1.2.0')).toBe(false);
      expect(checkVersionConstraint('1.2.0', '=', '1.2.0')).toBe(true);
      expect(checkVersionConstraint('1.2.1', '=', '1.2.0')).toBe(false);
    });

    it('returns true when operator or required version is empty or unknown', () => {
      expect(checkVersionConstraint('1.0.0', '', '2.0.0')).toBe(true);
      expect(checkVersionConstraint('1.0.0', '>=', '')).toBe(true);
      expect(checkVersionConstraint('1.0.0', '~=', '2.0.0')).toBe(true);
    });
  });

  describe('parseDepOperatorAndVersion', () => {
    it('extracts operator and version suffix from dependency strings', () => {
      expect(parseDepOperatorAndVersion('flib >= 0.14.0')).toEqual({
        op: '>=',
        version: '0.14.0',
      });
      expect(parseDepOperatorAndVersion('? some-mod <= 2.0 ')).toEqual({
        op: '<=',
        version: '2.0',
      });
      expect(parseDepOperatorAndVersion('! conflict-mod != 1.0.0')).toEqual({
        op: '!=',
        version: '1.0.0',
      });
      expect(parseDepOperatorAndVersion('other-mod > 0.5')).toEqual({
        op: '>',
        version: '0.5',
      });
      expect(parseDepOperatorAndVersion('other-mod < 3')).toEqual({
        op: '<',
        version: '3',
      });
      expect(parseDepOperatorAndVersion('other-mod = 1.2.3')).toEqual({
        op: '=',
        version: '1.2.3',
      });
      expect(parseDepOperatorAndVersion('flib')).toEqual({
        op: '',
        version: '',
      });
    });
  });

  describe('isPortalMissingMod', () => {
    it('recognizes missing-mod error codes case-insensitively', () => {
      expect(isPortalMissingMod('http_404')).toBe(true);
      expect(isPortalMissingMod('HTTP_404')).toBe(true);
      expect(isPortalMissingMod('not_found')).toBe(true);
      expect(isPortalMissingMod('no_release')).toBe(true);
      expect(isPortalMissingMod('builtin')).toBe(true);
    });

    it('rejects real failures and empty strings', () => {
      expect(isPortalMissingMod('auth_error')).toBe(false);
      expect(isPortalMissingMod('http_500')).toBe(false);
      expect(isPortalMissingMod('')).toBe(false);
      expect(isPortalMissingMod(undefined)).toBe(false);
    });
  });

  describe('extractManifestPortalDependencies', () => {
    const identity = (raw: string): string => raw.trim();

    it('returns empty array for missing or non-array dependencies', () => {
      expect(extractManifestPortalDependencies(null, true, identity)).toEqual(
        [],
      );
      expect(extractManifestPortalDependencies({}, true, identity)).toEqual([]);
      expect(
        extractManifestPortalDependencies(
          { dependencies: 'flib' },
          true,
          identity,
        ),
      ).toEqual([]);
    });

    it('filters optional, builtin and duplicate deps while passing through non-builtin portal mods', () => {
      const manifest = {
        dependencies: [
          'base >= 2.0',
          'space-age >= 2.0',
          '? optional-mod',
          '(?) hidden-optional-mod',
          'flib >= 0.14.0',
          'FLIB >= 0.14.0',
          'space-age-addon',
          'helper-mod',
        ],
      };

      expect(
        extractManifestPortalDependencies(manifest, false, identity),
      ).toEqual(['flib', 'space-age-addon', 'helper-mod']);

      expect(
        extractManifestPortalDependencies(manifest, true, identity),
      ).toEqual(['flib', 'space-age-addon', 'helper-mod']);
    });
  });
});
