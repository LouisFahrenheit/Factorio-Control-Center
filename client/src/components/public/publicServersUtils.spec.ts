import { describe, expect, it } from 'vitest';
import {
  buildPublicConnectAddress,
  combinePublicServerDescriptions,
  detectContactLinkKind,
  filterPublicServerMods,
  isSafeContactLink,
} from './publicServersUtils';

describe('publicServersUtils', () => {
  describe('detectContactLinkKind', () => {
    it('classifies Discord, Telegram, GitHub, and generic links', () => {
      expect(detectContactLinkKind('https://discord.gg/factorio')).toBe(
        'discord',
      );
      expect(detectContactLinkKind('https://t.me/fcc_group')).toBe('telegram');
      expect(detectContactLinkKind('https://telegram.org/channel')).toBe(
        'telegram',
      );
      expect(detectContactLinkKind('https://github.com/org/repo')).toBe(
        'github',
      );
      expect(detectContactLinkKind('https://example.com')).toBe('web');
    });
  });

  describe('isSafeContactLink', () => {
    it('accepts http, https, and mailto links and rejects unsafe schemes', () => {
      expect(isSafeContactLink('https://example.com')).toBe(true);
      expect(isSafeContactLink('http://example.com')).toBe(true);
      expect(isSafeContactLink('mailto:admin@example.com')).toBe(true);
      expect(isSafeContactLink('javascript:alert(1)')).toBe(false);
      expect(isSafeContactLink('')).toBe(false);
      expect(isSafeContactLink(null)).toBe(false);
    });
  });

  describe('buildPublicConnectAddress', () => {
    it('prefers publicConnectionAddress when set', () => {
      const res = buildPublicConnectAddress(
        {
          publicConnectionAddress: 'play.example.com',
          ip: '0.0.0.0',
          port: 34197,
        },
        'localhost',
      );
      expect(res.connectStr).toBe('play.example.com:34197');
      expect(res.steamUrl).toBe(
        'steam://run/427520//--mp-connect%20play.example.com%3A34197/',
      );
    });

    it('falls back to currentHostname for wildcard/loopback IPs and preserves explicit IPs', () => {
      expect(
        buildPublicConnectAddress(
          { publicConnectionAddress: '', ip: '0.0.0.0', port: 34198 },
          'panel.lan',
        ).connectStr,
      ).toBe('panel.lan:34198');
      expect(
        buildPublicConnectAddress(
          { publicConnectionAddress: '', ip: '127.0.0.1', port: 34199 },
          'panel.lan',
        ).connectStr,
      ).toBe('panel.lan:34199');
      expect(
        buildPublicConnectAddress(
          { publicConnectionAddress: '', ip: '203.0.113.10', port: 34200 },
          'panel.lan',
        ).connectStr,
      ).toBe('203.0.113.10:34200');
    });
  });

  describe('filterPublicServerMods', () => {
    const mods = [
      { name: 'space-age', title: 'Space Age', version: '2.0.28' },
      { name: 'flib', title: 'Factorio Library', version: '0.14.2' },
    ];

    it('returns all mods when query is blank and matches by name or title', () => {
      expect(filterPublicServerMods(mods, '  ')).toEqual(mods);
      expect(filterPublicServerMods(mods, 'flib').map((m) => m.name)).toEqual([
        'flib',
      ]);
      expect(
        filterPublicServerMods(mods, 'SPACE AGE').map((m) => m.name),
      ).toEqual(['space-age']);
    });
  });

  describe('combinePublicServerDescriptions', () => {
    it('joins distinct descriptions and deduplicates identical or missing ones', () => {
      expect(
        combinePublicServerDescriptions('Public text', 'Settings text'),
      ).toBe('Public text\n\nSettings text');
      expect(combinePublicServerDescriptions('Same text', 'Same text')).toBe(
        'Same text',
      );
      expect(combinePublicServerDescriptions('', 'Only settings')).toBe(
        'Only settings',
      );
      expect(combinePublicServerDescriptions(null, undefined)).toBe('');
    });
  });
});
