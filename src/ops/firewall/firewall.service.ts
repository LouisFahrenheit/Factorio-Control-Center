import { Injectable } from '@nestjs/common';
import { existsSync } from 'fs';
import { FccConfigService } from '../../config/fcc-config.service';
import { LocaleService } from '../../locale/locale.service';
import { WebPanelLogService } from '../../logging/web-panel-log.service';
import {
  normalizeWindowsFirewallProfile,
  platformFirewallAddUdpAllow,
  platformFirewallIsElevated,
  platformFirewallRemoveUdpAllow,
  platformFirewallSupported,
} from './platform-firewall.util';

@Injectable()
export class FirewallService {
  constructor(
    private readonly config: FccConfigService,
    private readonly locale: LocaleService,
    private readonly webLog: WebPanelLogService,
  ) {}

  logStartupNotice(): void {
    if (existsSync('/.dockerenv')) return;
    if (!platformFirewallSupported()) return;
    const key = platformFirewallIsElevated()
      ? 'firewall_web_startup_elevated'
      : 'firewall_web_startup_not_elevated';
    this.logHeadless(key);
  }

  async tryApplyOnGameStart(factorioExe: string, port: number): Promise<void> {
    if (!platformFirewallSupported()) return;
    if (!platformFirewallIsElevated()) return;
    if (port < 1 || port > 65535) return;

    const windowsProfile = normalizeWindowsFirewallProfile(
      this.config.webPanel?.firewall_windows_profile,
    );
    const { ok, detail, created } = await platformFirewallAddUdpAllow(
      factorioExe,
      port,
      windowsProfile,
    );
    if (ok) {
      // Only log if the rule was actually newly created or recreated
      if (created) {
        this.logHeadless('firewall_rule_ok_log', port, factorioExe);
      }
    } else {
      this.logHeadless('firewall_rule_failed_log', detail || 'unknown');
    }
  }

  async tryRemoveUnusedGamePort(port: number): Promise<void> {
    if (!platformFirewallSupported()) return;
    if (!platformFirewallIsElevated()) return;
    if (port < 1 || port > 65535) return;

    const { ok, detail, removed } = await platformFirewallRemoveUdpAllow(port);
    if (ok) {
      if (removed) {
        this.logHeadless('firewall_rule_removed_log', port);
      }
    } else {
      this.logHeadless('firewall_rule_remove_failed_log', detail || 'unknown');
    }
  }

  private logHeadless(key: string, ...args: (string | number)[]): void {
    const text = this.formatLocale(key, ...args);
    console.log(text);
    this.webLog.appendFile(text);
  }

  private formatLocale(key: string, ...args: (string | number)[]): string {
    const strings =
      this.locale.readLang(this.config.langCode) ||
      this.locale.readLang('en') ||
      {};
    let text = strings[key] || key;
    for (const arg of args) {
      text = text.replace('{}', String(arg));
    }
    return text;
  }
}
