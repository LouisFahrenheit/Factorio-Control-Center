import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PathsService } from '../../config/paths.service';
import { WebPanelLogService } from '../../logging/web-panel-log.service';
import {
  comparePanelVersions,
  PanelUpdateService,
} from './panel-update.service';

describe('PanelUpdateService', () => {
  let tempDir: string;
  let mockWebLog: { logEvent: jest.Mock };
  const originalFetch = global.fetch;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fcc-panel-update-test-'));
    mockWebLog = { logEvent: jest.fn() };
  });

  afterEach(() => {
    global.fetch = originalFetch;
    rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  function createService(rootDir: string): PanelUpdateService {
    const paths = { rootDir } as unknown as PathsService;
    return new PanelUpdateService(
      paths,
      mockWebLog as unknown as WebPanelLogService,
    );
  }

  describe('comparePanelVersions', () => {
    it('compares semantic version strings with or without leading v', () => {
      expect(comparePanelVersions('v1.4.0', '1.3.4')).toBe(1);
      expect(comparePanelVersions('1.3.5', '1.3.4')).toBe(1);
      expect(comparePanelVersions('1.3.4', '1.3.4')).toBe(0);
      expect(comparePanelVersions('1.2.9', '1.3.4')).toBe(-1);
    });
  });

  describe('eligibility and status checks', () => {
    it('marks source checkouts (with client/package.json) as ineligible for self-update', async () => {
      mkdirSync(join(tempDir, 'client'), { recursive: true });
      writeFileSync(join(tempDir, 'client', 'package.json'), '{}', 'utf8');
      mkdirSync(join(tempDir, 'dist'), { recursive: true });
      writeFileSync(join(tempDir, 'dist', 'main.js'), '', 'utf8');

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            tag_name: 'v9.9.9',
            html_url: 'https://github.com/example/releases/tag/v9.9.9',
            name: 'Release 9.9.9',
            body: "## What's New\n* **Feature**: Added changelog preview",
            body: "## What's New\n* **Feature**: Added changelog preview",
            published_at: '2026-12-27T00:00:00Z',
          }),
      });

      const svc = createService(tempDir);
      const status = await svc.getStatus(true);

      expect(status.ok).toBe(true);
      expect(status.latestVersion).toBe('9.9.9');
      expect(status.releaseNotes).toContain('Added changelog preview');
      expect(status.updateAvailable).toBe(true);
      expect(status.canSelfUpdate).toBe(false);
      expect(status.ineligibleReason).toBe('source_checkout');

      const applyRes = svc.startSelfUpdate('alice');
      expect(applyRes.ok).toBe(false);
      expect(applyRes.error).toBe('panel_update_not_supported_source_checkout');
    });

    it('marks release archive layouts with updater scripts as eligible', async () => {
      mkdirSync(join(tempDir, 'dist'), { recursive: true });
      mkdirSync(join(tempDir, 'scripts'), { recursive: true });
      writeFileSync(join(tempDir, 'dist', 'main.js'), '', 'utf8');
      writeFileSync(
        join(tempDir, 'scripts', 'verify-release-archive.mjs'),
        '',
        'utf8',
      );
      writeFileSync(
        join(
          tempDir,
          'scripts',
          process.platform === 'win32' ? 'update-panel.bat' : 'update-panel.sh',
        ),
        '',
        'utf8',
      );

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            tag_name: 'v1.0.0',
            html_url: 'https://github.com/example/releases/tag/v1.0.0',
          }),
      });

      const svc = createService(tempDir);
      const status = await svc.getStatus(true);

      expect(status.canSelfUpdate).toBe(true);
      expect(status.ineligibleReason).toBeNull();
      expect(status.updateAvailable).toBe(false);
    });
  });
});
