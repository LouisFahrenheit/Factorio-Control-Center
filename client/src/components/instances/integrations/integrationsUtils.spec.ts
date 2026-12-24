import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GLOBAL_NOTIF_CONFIG,
  countActiveGlobalEvents,
  normalizeGlobalNotifConfig,
  parseStringArray,
  parseWebhookTargets,
  resolveOverrideEventEnabled,
  toggleSilentEventJson,
} from './integrationsUtils';

describe('integrationsUtils', () => {
  describe('parseWebhookTargets', () => {
    it('parses valid webhook targets and normalizes optional fields', () => {
      const raw = JSON.stringify([
        { url: 'https://example.com/hook', secret: 'abc', enabled: false },
        { url: 'https://example.com/other' },
        { url: 123, secret: true, enabled: 'yes' },
        null,
      ]);
      expect(parseWebhookTargets(raw)).toEqual([
        { url: 'https://example.com/hook', secret: 'abc', enabled: false },
        {
          url: 'https://example.com/other',
          secret: undefined,
          enabled: undefined,
        },
        { url: '', secret: undefined, enabled: undefined },
      ]);
    });

    it('returns empty array for malformed or non-array JSON', () => {
      expect(parseWebhookTargets('{bad json')).toEqual([]);
      expect(parseWebhookTargets('{"url":"x"}')).toEqual([]);
      expect(parseWebhookTargets(null)).toEqual([]);
    });
  });

  describe('parseStringArray', () => {
    it('filters non-string items and handles invalid JSON', () => {
      expect(parseStringArray('["a", 1, "b", null]')).toEqual(['a', 'b']);
      expect(parseStringArray('not-json')).toEqual([]);
      expect(parseStringArray('{"a":true}')).toEqual([]);
      expect(parseStringArray(undefined)).toEqual([]);
    });
  });

  describe('toggleSilentEventJson', () => {
    it('adds missing events and removes existing events', () => {
      expect(toggleSilentEventJson(['player_join'], 'player_leave')).toBe(
        '["player_join","player_leave"]',
      );
      expect(
        toggleSilentEventJson(['player_join', 'player_leave'], 'player_join'),
      ).toBe('["player_leave"]');
    });
  });

  describe('normalizeGlobalNotifConfig', () => {
    it('preserves explicit values and applies threshold/backup defaults', () => {
      const cfg = normalizeGlobalNotifConfig({
        telegram_enabled: true,
        telegram_bot_token: 'tok',
        notif_low_ups_threshold: Number.NaN,
        notif_server_backup_failed: undefined,
        notif_server_backup_success: true,
      });
      expect(cfg.telegram_enabled).toBe(true);
      expect(cfg.telegram_bot_token).toBe('tok');
      expect(cfg.notif_low_ups_threshold).toBe(55);
      expect(cfg.notif_server_backup_failed).toBe(true);
      expect(cfg.notif_server_backup_success).toBe(true);
    });

    it('falls back to 55 when low UPS threshold is undefined', () => {
      const cfg = normalizeGlobalNotifConfig({
        notif_low_ups_threshold: undefined,
        notif_server_backup_failed: false,
      });
      expect(cfg.notif_low_ups_threshold).toBe(55);
      expect(cfg.notif_server_backup_failed).toBe(false);
    });
  });

  describe('countActiveGlobalEvents', () => {
    it('counts enabled global boolean event flags', () => {
      expect(countActiveGlobalEvents(DEFAULT_GLOBAL_NOTIF_CONFIG)).toBe(11);
      expect(
        countActiveGlobalEvents({
          ...DEFAULT_GLOBAL_NOTIF_CONFIG,
          notif_chat_relay: true,
          notif_server_backup_success: true,
        }),
      ).toBe(13);
    });
  });

  describe('resolveOverrideEventEnabled', () => {
    it('falls back to global value when override is null or undefined', () => {
      expect(resolveOverrideEventEnabled(null, true)).toBe(true);
      expect(resolveOverrideEventEnabled(undefined, false)).toBe(false);
    });

    it('prefers explicit boolean override value', () => {
      expect(resolveOverrideEventEnabled(false, true)).toBe(false);
      expect(resolveOverrideEventEnabled(true, false)).toBe(true);
    });
  });
});
