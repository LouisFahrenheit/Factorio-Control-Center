import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatElapsedGameTime,
  formatEta,
  formatTechName,
  isMetricsModName,
} from './monitoringUtils';

describe('monitoringUtils', () => {
  describe('formatElapsedGameTime', () => {
    it('returns 00:00:00 for null, undefined, or negative values', () => {
      expect(formatElapsedGameTime(null, true)).toBe('00:00:00');
      expect(formatElapsedGameTime(undefined, false)).toBe('00:00:00');
      expect(formatElapsedGameTime(-15, true)).toBe('00:00:00');
    });

    it('formats durations shorter than 24 hours as HH:MM:SS', () => {
      expect(formatElapsedGameTime(3661, true)).toBe('01:01:01');
      expect(formatElapsedGameTime(59, false)).toBe('00:00:59');
    });

    it('formats durations >= 24 hours with or without days', () => {
      const seconds = 26 * 3600 + 3 * 60 + 4;
      expect(formatElapsedGameTime(seconds, true)).toBe('1д 02:03:04');
      expect(formatElapsedGameTime(seconds, false)).toBe('26:03:04');
    });
  });

  describe('formatEta', () => {
    it('returns empty string for null, undefined, or negative values', () => {
      expect(formatEta(null)).toBe('');
      expect(formatEta(undefined)).toBe('');
      expect(formatEta(-1)).toBe('');
    });

    it('formats seconds, minutes, and hours', () => {
      expect(formatEta(45)).toBe('45с');
      expect(formatEta(135)).toBe('2м 15с');
      expect(formatEta(120)).toBe('2м');
      expect(formatEta(3900)).toBe('1ч 5м');
      expect(formatEta(7200)).toBe('2ч');
    });
  });

  describe('formatTechName', () => {
    it('prefers localisedName and appends level when greater than 1', () => {
      expect(formatTechName('automation', 1, 'Automation')).toBe('Automation');
      expect(
        formatTechName('mining-productivity', 4, 'Mining productivity'),
      ).toBe('Mining productivity 4');
    });

    it('falls back to formatted slug with replaced trailing level', () => {
      expect(formatTechName('mining-productivity-3', 4)).toBe(
        'Mining Productivity 4',
      );
      expect(formatTechName('logistics', 2)).toBe('Logistics 2');
      expect(formatTechName(undefined)).toBe('');
    });
  });

  describe('isMetricsModName', () => {
    it('matches known companion metrics mod names case-insensitively', () => {
      expect(isMetricsModName('fcc-metrics')).toBe(true);
      expect(isMetricsModName('FCC_METRICS')).toBe(true);
      expect(isMetricsModName('factorio-control-center-metrics')).toBe(true);
      expect(isMetricsModName('fcc-metrics-dev')).toBe(true);
    });

    it('returns false for unrelated or missing names', () => {
      expect(isMetricsModName('space-age')).toBe(false);
      expect(isMetricsModName(undefined)).toBe(false);
    });
  });

  describe('formatBytes', () => {
    it('formats byte values into readable units', () => {
      expect(formatBytes(0)).toBe('0 B');
      expect(formatBytes(1024)).toBe('1 KB');
      expect(formatBytes(1572864)).toBe('1.5 MB');
      expect(formatBytes(1073741824)).toBe('1 GB');
    });
  });
});
