import { Injectable } from '@nestjs/common';
import { copyFileSync, existsSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { FccConfigService } from '../../config/fcc-config.service';
import { PathsService } from '../../config/paths.service';
import { InstancesService } from '../../instances/instances.service';
import { InstanceItem } from '../../common/types';
import {
  OpResult,
  readLogFile,
  safeZipName,
  LOG_HISTORY_DEFAULT_TAIL,
} from '../ops-utils';
import { LogRotationService } from '../../logging/log-rotation.service';
import { WebPanelListenerService } from '../../http/web-panel-listener.service';
import { tlsFilesExist } from '../../http/tls-path.util';
import {
  parsePublicUrl,
  resolveBindPort,
  resolveDisplayHost,
  resolveDisplayPort,
  resolveDisplayUrl,
} from '../../http/web-panel-bind.util';
import { trimHost, safeStr, safeTrim } from '../../common/trim.util';
import { sanitizeContactLinkUrl } from '../../common/url-guard';
import {
  isValidGameBindIp,
  isValidGamePort,
  resolveGameBindIp,
} from '../../common/network-validation';
import { listHostIPv4 } from '../../http/lan-address.util';
import { ModPortalService } from '../mod-portal/mod-portal.service';
import { normalizeWindowsFirewallProfile } from '../firewall/windows-firewall.util';

const RUNTIME_TOUCH_KEYS = new Set([
  'tls_enabled',
  'tls_certfile',
  'tls_keyfile',
  'tls_key_password',
  'listen_host',
  'listen_port',
]);

const KNOWN_THEMES = [
  'fcc_classic',
  'dark_space',
  'vulcanus',
  'ion_storm',
  'cryogenics',
];

const TLS_UPLOAD_MAX_BYTES = 2 * 1024 * 1024;

import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemPreference } from '../../config/system-preference.entity';

@Injectable()
export class ProgramOpsService {
  constructor(
    private readonly paths: PathsService,
    private readonly config: FccConfigService,
    private readonly instances: InstancesService,
    private readonly logRotation: LogRotationService,
    private readonly listener: WebPanelListenerService,
    private readonly portal: ModPortalService,
    @InjectRepository(SystemPreference)
    private readonly sysPrefs: Repository<SystemPreference>,
  ) {}

  get(): OpResult {
    const shared = this.config.section('shared');
    const languageSection = this.config.section('language');
    const wp = this.config.webPanel;
    const langs = this.availableLanguages();
    const theme = this.normalizeTheme(shared.theme);
    const language = this.normalizeLang(languageSection.code, langs);

    return {
      ok: true,
      translate_mod_names: this.bool(shared.translate_mod_names, true),
      web_disable_effects: wp.web_disable_effects,
      sync_bans_across_instances: wp.sync_bans_across_instances,
      sync_admins_across_instances: wp.sync_admins_across_instances,
      sync_whitelist_across_instances: wp.sync_whitelist_across_instances,
      require_unique_instance_game_ports: wp.require_unique_instance_game_ports,
      block_hybrid_downgrade: wp.block_hybrid_downgrade !== false,
      server_settings_default_public_off: wp.server_settings_default_public_off,
      server_settings_apply_global_credentials:
        wp.server_settings_apply_global_credentials,
      auto_download_missing_startup_deps:
        wp.auto_download_missing_startup_deps !== false,
      modpack_activate_use_symlinks: this.bool(
        shared.modpack_activate_use_symlinks,
        true,
      ),
      toast_duration_sec: wp.toast_duration_sec,
      log_rotation_max_mb: wp.log_rotation_max_mb,
      log_rotation_interval_hours: wp.log_rotation_interval_hours,
      log_rotation_backup_count: wp.log_rotation_backup_count,
      log_write_instance: wp.log_write_instance,
      log_write_web: wp.log_write_web,
      log_write_maintenance: wp.log_write_maintenance,
      log_write_audit: wp.log_write_audit,
      log_reformat_timestamps: wp.log_reformat_timestamps,
      public_page_enabled: wp.public_page_enabled,
      public_page_allow_mod_downloads: wp.public_page_allow_mod_downloads,
      public_page_route: wp.public_page_route,
      public_page_title: wp.public_page_title,
      public_page_subtitle: wp.public_page_subtitle,
      public_page_theme: wp.public_page_theme,
      public_page_hide_title: wp.public_page_hide_title,
      public_page_hide_subtitle: wp.public_page_hide_subtitle,
      public_page_show_players: wp.public_page_show_players,
      public_page_contact_link:
        sanitizeContactLinkUrl(wp.public_page_contact_link) ?? '',
      theme,
      available_themes: [...KNOWN_THEMES],
      language,
      available_languages: langs,
      global_username: wp.global_username,
      global_token: wp.global_token,
      factorio_global_credentials_present: !!(
        wp.global_username && wp.global_token
      ),
      tls_enabled: wp.tls_enabled,
      tls_certfile: wp.tls_certfile,
      tls_keyfile: wp.tls_keyfile,
      tls_key_password: wp.tls_key_password,
      public_url: wp.public_url,
      public_host: wp.public_host,
      public_port: wp.public_port,
      firewall_windows_profile: wp.firewall_windows_profile,
      listen_host: wp.listen_host,
      listen_port: wp.listen_port,
      effective_listen_host: trimHost(wp.listen_host),
      effective_listen_port: resolveBindPort(wp),
      effective_public_url: resolveDisplayUrl(wp, resolveBindPort(wp)),
      effective_public_host: resolveDisplayHost(wp),
      effective_public_port: resolveDisplayPort(wp, resolveBindPort(wp)),
      is_docker: existsSync('/.dockerenv'),
      is_windows: process.platform === 'win32',
    };
  }

  async verifyGlobalFactorioCredentials(): Promise<OpResult> {
    const username = String(this.config.webPanel.global_username || '').trim();
    const token = String(this.config.webPanel.global_token || '').trim();
    if (!username || !token) {
      return { ok: true, verified: false, portal_username: '' };
    }
    const verified = await this.portal.verifyCredentials(username, token);
    return {
      ok: true,
      verified: verified.ok,
      portal_username: verified.ok ? verified.username : '',
    };
  }

  async set(kwargs: Record<string, unknown>): Promise<OpResult> {
    const runtimeSnapshot = this.listener.captureSnapshot();
    const runtimeTouch = Object.keys(kwargs).some((k) =>
      RUNTIME_TOUCH_KEYS.has(k),
    );

    const wp = this.config.webPanel;
    const shared = this.config.section('shared');
    const changes: Record<string, string> = {};
    const settingsChanges: { key: string; from: string; to: string }[] = [];

    if ('global_username' in kwargs || 'global_token' in kwargs) {
      const username = safeTrim(kwargs.global_username ?? wp.global_username);
      const token = safeTrim(kwargs.global_token ?? wp.global_token);
      if (username || token) {
        if (!username || !token) {
          return { ok: false, error: 'factorio_credentials_incomplete' };
        }
        const verified = await this.portal.verifyCredentials(username, token);
        if (!verified.ok) {
          return { ok: false, error: 'factorio_credentials_invalid' };
        }
      } else {
        if (shared.global_username) changes['shared.global_username'] = '';
        if (shared.global_token) changes['shared.global_token'] = '';
      }
      this.portal.clearVerifyCache();
    }

    if ('translate_mod_names' in kwargs) {
      changes['shared.translate_mod_names'] = this.bool(
        kwargs.translate_mod_names,
      )
        ? 'true'
        : 'false';
    }
    if ('modpack_activate_use_symlinks' in kwargs) {
      const prev = this.bool(shared.modpack_activate_use_symlinks, true);
      const next = this.bool(kwargs.modpack_activate_use_symlinks, true);
      if (prev !== next) {
        settingsChanges.push({
          key: 'modpack_activate_use_symlinks',
          from: prev ? 'true' : 'false',
          to: next ? 'true' : 'false',
        });
      }
      changes['shared.modpack_activate_use_symlinks'] = next ? 'true' : 'false';
    }
    if ('theme' in kwargs) {
      changes['shared.theme'] = this.normalizeTheme(kwargs.theme);
    }
    if ('language' in kwargs) {
      changes['language.code'] = this.normalizeLang(
        kwargs.language,
        this.availableLanguages(),
      );
    }

    if ('public_url' in kwargs) {
      const rawUrl = safeTrim(kwargs.public_url);
      if (rawUrl) {
        const parsed = parsePublicUrl(rawUrl);
        if (!parsed) {
          return { ok: false, error: 'web_panel_invalid_public_url' };
        }
        kwargs = { ...kwargs, public_url: parsed.origin };
      } else {
        kwargs = { ...kwargs, public_url: '' };
      }
    }

    if ('firewall_windows_profile' in kwargs) {
      kwargs = {
        ...kwargs,
        firewall_windows_profile: normalizeWindowsFirewallProfile(
          kwargs.firewall_windows_profile,
        ),
      };
    }

    const wpKeys = [
      'web_disable_effects',
      'sync_bans_across_instances',
      'sync_admins_across_instances',
      'sync_whitelist_across_instances',
      'require_unique_instance_game_ports',
      'block_hybrid_downgrade',
      'server_settings_default_public_off',
      'server_settings_apply_global_credentials',
      'auto_download_missing_startup_deps',
      'toast_duration_sec',
      'log_rotation_max_mb',
      'log_rotation_interval_hours',
      'log_rotation_backup_count',
      'log_write_instance',
      'log_write_web',
      'log_write_maintenance',
      'log_write_audit',
      'log_reformat_timestamps',
      'global_username',
      'global_token',
      'tls_enabled',
      'tls_certfile',
      'tls_keyfile',
      'tls_key_password',
      'public_url',
      'public_host',
      'public_port',
      'firewall_windows_profile',
      'listen_host',
      'listen_port',
      'public_page_enabled',
      'public_page_allow_mod_downloads',
      'public_page_route',
      'public_page_title',
      'public_page_subtitle',
      'public_page_theme',
      'public_page_hide_title',
      'public_page_hide_subtitle',
      'public_page_show_players',
      'public_page_contact_link',
    ] as const;

    for (const key of wpKeys) {
      if (!(key in kwargs)) continue;
      const raw = kwargs[key];
      const changesKey = `web_panel.${key}`;

      if (
        key === 'web_disable_effects' ||
        key.startsWith('sync_') ||
        key === 'require_unique_instance_game_ports' ||
        key === 'block_hybrid_downgrade' ||
        key === 'server_settings_default_public_off' ||
        key === 'server_settings_apply_global_credentials' ||
        key === 'auto_download_missing_startup_deps' ||
        key.startsWith('log_write_') ||
        key === 'log_reformat_timestamps' ||
        key === 'tls_enabled' ||
        key === 'public_page_enabled' ||
        key === 'public_page_allow_mod_downloads' ||
        key === 'public_page_hide_title' ||
        key === 'public_page_hide_subtitle' ||
        key === 'public_page_show_players'
      ) {
        changes[changesKey] =
          typeof raw === 'boolean'
            ? raw
              ? 'true'
              : 'false'
            : this.bool(raw)
              ? 'true'
              : 'false';
      } else if (key === 'toast_duration_sec') {
        const n =
          typeof raw === 'number' ? raw : parseInt(safeStr(raw, '5'), 10);
        changes[changesKey] = String(
          Math.max(1, Math.min(20, Number.isFinite(n) ? n : 5)),
        );
      } else if (
        key === 'log_rotation_max_mb' ||
        key === 'log_rotation_interval_hours' ||
        key === 'log_rotation_backup_count'
      ) {
        const n = typeof raw === 'number' ? raw : parseInt(safeStr(raw), 10);
        if (key === 'log_rotation_max_mb') {
          changes[changesKey] = String(
            Math.max(1, Math.min(2048, Number.isFinite(n) ? n : 50)),
          );
        } else if (key === 'log_rotation_interval_hours') {
          changes[changesKey] = String(
            Math.max(1, Math.min(8760, Number.isFinite(n) ? n : 24)),
          );
        } else {
          changes[changesKey] = String(
            Math.max(1, Math.min(20, Number.isFinite(n) ? n : 3)),
          );
        }
      } else if (key === 'listen_port') {
        const n =
          typeof raw === 'number' ? raw : parseInt(safeStr(raw, '8080'), 10);
        changes[changesKey] = String(
          Math.max(1, Math.min(65535, Number.isFinite(n) ? n : 8080)),
        );
      } else if (key === 'public_page_contact_link') {
        const sanitized = sanitizeContactLinkUrl(safeTrim(raw));
        if (sanitized === null) {
          return { ok: false, error: 'invalid_url' };
        }
        changes[changesKey] = sanitized;
      } else {
        changes[changesKey] = safeTrim(raw);
      }
    }

    const prevTls = wp.tls_enabled;
    const nextTls =
      changes['web_panel.tls_enabled'] !== undefined
        ? this.bool(changes['web_panel.tls_enabled'])
        : wp.tls_enabled;

    const listenPortRaw =
      changes['web_panel.listen_port'] !== undefined
        ? changes['web_panel.listen_port']
        : String(wp.listen_port || '8080');

    let listenPort = parseInt(listenPortRaw, 10);
    if (!Number.isFinite(listenPort)) listenPort = 8080;

    if (prevTls !== nextTls) {
      if (nextTls) {
        if (listenPort === 80) changes['web_panel.listen_port'] = '443';
        else if (listenPort === 8080) changes['web_panel.listen_port'] = '8443';
      } else {
        if (listenPort === 443) changes['web_panel.listen_port'] = '80';
        else if (listenPort === 8443) changes['web_panel.listen_port'] = '8080';
      }
    }

    const tlsEnabled =
      changes['web_panel.tls_enabled'] !== undefined
        ? this.bool(changes['web_panel.tls_enabled'])
        : wp.tls_enabled;

    if (tlsEnabled) {
      const cert = (
        changes['web_panel.tls_certfile'] !== undefined
          ? changes['web_panel.tls_certfile']
          : wp.tls_certfile || ''
      ).trim();
      const key = (
        changes['web_panel.tls_keyfile'] !== undefined
          ? changes['web_panel.tls_keyfile']
          : wp.tls_keyfile || ''
      ).trim();

      if (!tlsFilesExist(cert, key, this.paths.rootDir)) {
        return { ok: false, error: 'tls_cert_or_key_missing' };
      }
    }

    if (Object.keys(changes).length > 0) {
      await this.config.updatePreferences(changes);
    }

    this.logRotation.syncFromConfig();

    if (runtimeTouch) {
      const restarted = await this.listener.restartIfNeeded(runtimeSnapshot);
      if (!restarted.ok) {
        return {
          ok: false,
          error: restarted.error || 'web_panel_restart_failed',
        };
      }
    }

    return { ok: true, settings_changes: settingsChanges };
  }

  async restartWebPanel(): Promise<OpResult> {
    const restarted = await this.listener.restart();
    if (!restarted.ok)
      return {
        ok: false,
        error: restarted.error || 'web_panel_restart_failed',
      };
    return { ok: true };
  }

  programLogHistory(
    kind: string,
    tail = LOG_HISTORY_DEFAULT_TAIL,
    full = false,
  ): OpResult {
    const k = String(kind || '')
      .trim()
      .toLowerCase();
    if (k !== 'web' && k !== 'maintenance' && k !== 'audit')
      return { ok: false, error: 'invalid_log_kind' };
    const enabled =
      k === 'web'
        ? this.logRotation.logWriteWebEnabled()
        : k === 'maintenance'
          ? this.logRotation.logWriteMaintenanceEnabled()
          : this.logRotation.logWriteAuditEnabled();
    const path =
      k === 'web'
        ? this.paths.webPanelLogPath()
        : k === 'maintenance'
          ? this.paths.maintenanceSchedulerLogPath()
          : this.paths.auditLogPath();
    if (!enabled) {
      return {
        ok: true,
        lines: [],
        path,
        truncated: false,
        line_capped: false,
        full_loaded: false,
        file_missing: true,
        file_bytes: 0,
        program_log_disabled: true,
      };
    }
    const tailLimit = Math.max(
      1,
      Math.min(
        Number(tail) || LOG_HISTORY_DEFAULT_TAIL,
        LOG_HISTORY_DEFAULT_TAIL,
      ),
    );
    const res = readLogFile(path, full ? { full: true } : { tail: tailLimit });
    if (res.tooLarge) {
      return {
        ok: false,
        error: 'log_file_too_large',
        path,
        file_bytes: res.fileBytes,
      };
    }
    return {
      ok: true,
      lines: res.lines,
      path,
      truncated: res.truncated,
      line_capped: res.lineCapped,
      full_loaded: full,
      file_missing: res.fileMissing,
      file_bytes: res.fileBytes,
    };
  }

  getServerIni(): OpResult {
    const selected = this.instances.getSelected();
    if (!selected) return { ok: false, error: 'instance_not_found' };
    return {
      ok: true,
      ip: String(selected.ip || '0.0.0.0').trim() || '0.0.0.0',
      port: String(selected.port || '34197').trim() || '34197',
      save: String(selected.launchSave || 'latest').trim() || 'latest',
      latest_label: 'latest',
      host_ips: listHostIPv4(),
    };
  }

  uploadWebTlsFile(tmpPath: string, kind: string): OpResult {
    const k = String(kind || '')
      .trim()
      .toLowerCase();
    if (k !== 'cert' && k !== 'key')
      return { ok: false, error: 'tls_upload_invalid_kind' };
    if (!existsSync(tmpPath))
      return { ok: false, error: 'tls_upload_missing_tmp' };
    let size = 0;
    try {
      size = statSync(tmpPath).size;
    } catch {
      return { ok: false, error: 'tls_upload_missing_tmp' };
    }
    if (size <= 0 || size > TLS_UPLOAD_MAX_BYTES)
      return { ok: false, error: 'tls_upload_too_large' };
    const destName = k === 'cert' ? 'panel-cert.pem' : 'panel-key.pem';
    const dest = join(this.paths.tlsDir, destName);
    try {
      copyFileSync(tmpPath, dest);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    let rel = dest;
    try {
      rel = relative(this.paths.rootDir, dest).replace(/\\/g, '/');
    } catch {
      /* keep absolute */
    }
    return { ok: true, path: rel, kind: k };
  }

  modpackActivateUseSymlinks(): boolean {
    const shared = this.config.section('shared');
    return this.bool(shared.modpack_activate_use_symlinks, true);
  }

  async setServerIni(kwargs: Record<string, unknown>): Promise<OpResult> {
    const id = this.instances.getSelectedId();
    if (!id) return { ok: false, error: 'instance_not_found' };
    const selected = this.instances.getSelected();
    if (!selected) return { ok: false, error: 'instance_not_found' };

    const patch: Partial<InstanceItem> = {};
    const changes: { key: string; from: string; to: string }[] = [];

    if ('ip' in kwargs) {
      const raw = safeTrim(kwargs.ip);
      if (raw && !isValidGameBindIp(raw)) {
        return { ok: false, error: 'invalid_ip' };
      }
      const next = resolveGameBindIp(raw);
      const prev = String(selected.ip || '0.0.0.0');
      if (next !== prev) changes.push({ key: 'ip', from: prev, to: next });
      patch.ip = next;
    }
    if ('port' in kwargs) {
      const port = safeTrim(kwargs.port);
      if (!isValidGamePort(port)) {
        return { ok: false, error: 'invalid_port' };
      }
      if (this.config.webPanel.require_unique_instance_game_ports) {
        const busy = this.instances
          .load()
          .items.some((x) => x.id !== id && String(x.port || '') === port);
        if (busy) return { ok: false, error: 'port_in_use' };
      }
      const prev = String(selected.port || '');
      if (port !== prev)
        changes.push({ key: 'port', from: prev || '—', to: port });
      patch.port = port;
    }
    if ('save' in kwargs) {
      const rawSave = safeTrim(kwargs.save);
      let next = 'latest';
      if (rawSave && rawSave !== 'latest') {
        if (
          /[/\\]/.test(rawSave) ||
          rawSave === '.' ||
          rawSave.includes('..') ||
          !safeZipName(rawSave)
        ) {
          return { ok: false, error: 'invalid_name' };
        }
        next = rawSave;
      }
      const prev = String(selected.launchSave || 'latest');
      if (next !== prev) changes.push({ key: 'save', from: prev, to: next });
      patch.launchSave = next;
    }

    if (!Object.keys(patch).length) return { ok: true, settings_changes: [] };
    const updated = await this.instances.update(id, patch);
    if (updated.ok === false) return updated;
    return { ok: true, settings_changes: changes };
  }

  private availableLanguages(): string[] {
    const codes = new Set<string>();
    try {
      for (const f of readdirSync(this.paths.localeDir)) {
        const m = /^server_lang_([a-z]{2}(?:-[a-z0-9]{2,8})?)\.json$/i.exec(f);
        if (m?.[1]) codes.add(m[1].toLowerCase());
      }
    } catch {
      /* ignore */
    }
    if (!codes.size) codes.add('en');
    return [...codes].sort();
  }

  private bool(value: unknown, defaultTrue = false): boolean {
    if (value === undefined || value === null || value === '')
      return defaultTrue;
    if (typeof value === 'boolean') return value;
    return ['1', 'true', 'yes', 'on'].includes(safeTrim(value).toLowerCase());
  }

  private normalizeTheme(raw: unknown): string {
    const t = safeTrim(raw, 'fcc_classic');
    return KNOWN_THEMES.includes(t) ? t : 'fcc_classic';
  }

  private normalizeLang(raw: unknown, available: string[]): string {
    const c = safeTrim(raw, 'en').toLowerCase().replace(/_/g, '-').slice(0, 12);
    if (!c) return available.includes('en') ? 'en' : available[0] || 'en';
    if (available.includes(c)) return c;
    const short = c.slice(0, 2);
    if (available.includes(short)) return short;
    return available.includes('en') ? 'en' : available[0] || 'en';
  }
}
