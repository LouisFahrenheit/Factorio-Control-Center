import { FirewallService } from './firewall.service';
import { FccConfigService } from '../../config/fcc-config.service';
import { LocaleService } from '../../locale/locale.service';
import { WebPanelLogService } from '../../logging/web-panel-log.service';
import * as platformUtil from './platform-firewall.util';
import {
  normalizeWindowsFirewallProfile,
  windowsRuleOutputMatches,
} from './windows-firewall.util';

jest.mock('./platform-firewall.util', () => ({
  normalizeWindowsFirewallProfile: jest.fn((raw: unknown) => {
    const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (val === 'private') return 'private';
    if (val === 'private,public' || val === 'public,private') {
      return 'private,public';
    }
    return 'any';
  }),
  platformFirewallAddUdpAllow: jest.fn(),
  platformFirewallRemoveUdpAllow: jest.fn(),
  platformFirewallIsElevated: jest.fn(),
  platformFirewallSupported: jest.fn(),
}));

describe('FirewallService', () => {
  let service: FirewallService;
  let mockConfig: Partial<FccConfigService>;
  let mockLocale: Partial<LocaleService>;
  let mockWebLog: Partial<WebPanelLogService>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});

    mockConfig = {
      langCode: 'en',
      webPanel: {
        firewall_windows_profile: 'any',
      } as FccConfigService['webPanel'],
    };

    mockLocale = {
      readLang: jest.fn().mockReturnValue({
        firewall_web_startup_elevated: 'Firewall: running elevated',
        firewall_web_startup_not_elevated: 'Firewall: running non-elevated',
        firewall_rule_ok_log: 'Firewall rule added: port {} for {}',
        firewall_rule_failed_log: 'Firewall rule failed: {}',
        firewall_rule_removed_log: 'Firewall rule removed: port {}',
        firewall_rule_remove_failed_log: 'Firewall rule remove failed: {}',
      }),
    };

    mockWebLog = {
      appendFile: jest.fn(),
    };

    service = new FirewallService(
      mockConfig as FccConfigService,
      mockLocale as LocaleService,
      mockWebLog as WebPanelLogService,
    );
  });

  describe('logStartupNotice', () => {
    it('does nothing if platform firewall is not supported', () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        false,
      );

      service.logStartupNotice();
      expect(mockWebLog.appendFile).not.toHaveBeenCalled();
    });

    it('logs elevated notice when elevated', () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );

      service.logStartupNotice();
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall: running elevated',
      );
    });

    it('logs non-elevated notice when not elevated', () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        false,
      );

      service.logStartupNotice();
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall: running non-elevated',
      );
    });
  });

  describe('tryApplyOnGameStart', () => {
    it('skips if firewall not supported or not elevated or port is invalid', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        false,
      );
      await service.tryApplyOnGameStart('factorio.exe', 34197);
      expect(platformUtil.platformFirewallAddUdpAllow).not.toHaveBeenCalled();

      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        false,
      );
      await service.tryApplyOnGameStart('factorio.exe', 34197);
      expect(platformUtil.platformFirewallAddUdpAllow).not.toHaveBeenCalled();

      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      await service.tryApplyOnGameStart('factorio.exe', 0); // invalid port
      expect(platformUtil.platformFirewallAddUdpAllow).not.toHaveBeenCalled();
    });

    it('logs success when rule is newly created', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallAddUdpAllow as jest.Mock).mockResolvedValue(
        {
          ok: true,
          created: true,
        },
      );

      await service.tryApplyOnGameStart('/bin/factorio', 34197);
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall rule added: port 34197 for /bin/factorio',
      );
    });

    it('does not log if rule already existed and was not newly created', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallAddUdpAllow as jest.Mock).mockResolvedValue(
        {
          ok: true,
          created: false,
        },
      );

      await service.tryApplyOnGameStart('/bin/factorio', 34197);
      expect(mockWebLog.appendFile).not.toHaveBeenCalled();
    });

    it('logs failure if firewall rule addition failed', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallAddUdpAllow as jest.Mock).mockResolvedValue(
        {
          ok: false,
          detail: 'permission denied',
        },
      );

      await service.tryApplyOnGameStart('/bin/factorio', 34197);
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall rule failed: permission denied',
      );
    });

    it('passes configured Windows Firewall profile to platformFirewallAddUdpAllow', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallAddUdpAllow as jest.Mock).mockResolvedValue(
        {
          ok: true,
          created: true,
        },
      );
      (
        mockConfig.webPanel as { firewall_windows_profile: string }
      ).firewall_windows_profile = 'private';

      await service.tryApplyOnGameStart('C:\\Factorio\\factorio.exe', 34197);
      expect(platformUtil.platformFirewallAddUdpAllow).toHaveBeenCalledWith(
        'C:\\Factorio\\factorio.exe',
        34197,
        'private',
      );
    });
  });

  describe('tryRemoveUnusedGamePort', () => {
    it('removes unused UDP firewall rule and logs when removed', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (
        platformUtil.platformFirewallRemoveUdpAllow as jest.Mock
      ).mockResolvedValue({
        ok: true,
        detail: '',
        removed: true,
      });

      await service.tryRemoveUnusedGamePort(34197);
      expect(platformUtil.platformFirewallRemoveUdpAllow).toHaveBeenCalledWith(
        34197,
      );
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall rule removed: port 34197',
      );
    });

    it('logs failure when removal fails', async () => {
      (platformUtil.platformFirewallSupported as jest.Mock).mockReturnValue(
        true,
      );
      (platformUtil.platformFirewallIsElevated as jest.Mock).mockReturnValue(
        true,
      );
      (
        platformUtil.platformFirewallRemoveUdpAllow as jest.Mock
      ).mockResolvedValue({
        ok: false,
        detail: 'access denied',
        removed: false,
      });

      await service.tryRemoveUnusedGamePort(34198);
      expect(mockWebLog.appendFile).toHaveBeenCalledWith(
        'Firewall rule remove failed: access denied',
      );
    });
  });

  describe('windows-firewall.util helpers', () => {
    it('normalizes Windows Firewall profile values safely', () => {
      expect(normalizeWindowsFirewallProfile('private')).toBe('private');
      expect(normalizeWindowsFirewallProfile('private,public')).toBe(
        'private,public',
      );
      expect(normalizeWindowsFirewallProfile('PUBLIC,PRIVATE')).toBe(
        'private,public',
      );
      expect(normalizeWindowsFirewallProfile('invalid')).toBe('any');
      expect(normalizeWindowsFirewallProfile('')).toBe('any');
    });

    it('matches existing Windows rule output by executable path and ASCII profile marker', () => {
      const sample =
        'Rule Name: FCC-Server-UDP-34197\r\nProgram: C:\\Factorio\\bin\\x64\\factorio.exe\r\nDescription: FCC-Profile:private\r\n';
      expect(
        windowsRuleOutputMatches(
          sample,
          'C:\\Factorio\\bin\\x64\\factorio.exe',
          'private',
        ),
      ).toBe(true);
      expect(
        windowsRuleOutputMatches(
          sample,
          'C:\\Factorio\\bin\\x64\\factorio.exe',
          'private,public',
        ),
      ).toBe(false);
      expect(
        windowsRuleOutputMatches(
          sample,
          'D:\\Other\\bin\\x64\\factorio.exe',
          'private',
        ),
      ).toBe(false);

      const legacySample =
        'Rule Name: FCC-Server-UDP-34197\r\nProgram: C:\\Factorio\\bin\\x64\\factorio.exe\r\n';
      expect(
        windowsRuleOutputMatches(
          legacySample,
          'C:\\Factorio\\bin\\x64\\factorio.exe',
          'any',
        ),
      ).toBe(true);
      expect(
        windowsRuleOutputMatches(
          legacySample,
          'C:\\Factorio\\bin\\x64\\factorio.exe',
          'private',
        ),
      ).toBe(false);
    });
  });
});
