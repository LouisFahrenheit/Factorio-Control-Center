import { timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AdminGuard } from '../../auth/admin.guard';
import { AuthGuard, AUTH_USER_KEY } from '../../auth/auth.guard';
import { normalizeClientIp } from '../../auth/auth-rate-limiter.service';
import {
  extractBearerToken,
  extractClientIp,
  isPrivateOrLoopbackIp,
} from '../../auth/auth.util';
import { SessionService } from '../../auth/session.service';
import { UsersService } from '../../auth/users.service';
import { resolveAppBuild } from '../../common/app-build.util';
import { getDockerVolumes, isDockerContainer } from '../../common/docker.util';
import { ChatSendDto } from '../../common/dto/api.dto';
import { safeStr, trimHost } from '../../common/trim.util';
import { diskUpload, UPLOAD_LIMITS } from '../../common/upload.config';
import { sanitizeContactLinkUrl } from '../../common/url-guard';
import { SessionUser } from '../../common/types';
import { FccConfigService } from '../../config/fcc-config.service';
import { ALL_TABS, APP_VERSION } from '../../constants/fcc.constants';
import {
  parsePublicUrl,
  resolveBindPort,
  resolveDisplayUrl,
} from '../../http/web-panel-bind.util';
import { InstanceSummaryService } from '../../instances/instance-summary.service';
import { InstancesService } from '../../instances/instances.service';
import { LocaleService } from '../../locale/locale.service';
import { MaintenanceService } from '../../maintenance/maintenance.service';
import { GlobalChatService } from '../../ops/global-chat/global-chat.service';
import {
  getModDetailsCached,
  modPackagePathsForInternalName,
} from '../../ops/mod-display-titles.util';
import { listHostIPv4 } from '../../http/lan-address.util';
import { UdpPortCheckService } from '../../ops/firewall/udp-port-check.service';
import { PanelUpdateService } from '../../ops/panel-update/panel-update.service';
import { ServerBackupSchedulerService } from '../../server-backup/server-backup-scheduler.service';
import { ApiBridgeService } from '../api-bridge.service';

const DOWNLOAD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const DOWNLOAD_RATE_LIMIT_MAX_REQUESTS = 3;

@ApiTags('System')
@Controller('api')
export class SystemController {
  private readonly downloadRateLimits = new Map<string, number[]>();

  constructor(
    private readonly bridge: ApiBridgeService,
    private readonly locale: LocaleService,
    private readonly config: FccConfigService,
    private readonly users: UsersService,
    private readonly instances: InstancesService,
    @Optional() private readonly sessions?: SessionService,
    @Optional() private readonly instanceSummary?: InstanceSummaryService,
    @Optional() private readonly maintenance?: MaintenanceService,
    @Optional()
    private readonly serverBackupScheduler?: ServerBackupSchedulerService,
    @Optional() private readonly globalChat?: GlobalChatService,
    @Optional() private readonly panelUpdate?: PanelUpdateService,
    @Optional() private readonly udpPortCheck?: UdpPortCheckService,
  ) {}

  private user(req: Request): SessionUser {
    return (req as Request & { [AUTH_USER_KEY]: SessionUser })[AUTH_USER_KEY];
  }

  private async resolveAuthenticatedUser(
    req?: Request,
  ): Promise<SessionUser | null> {
    const incoming = extractBearerToken(req?.headers?.authorization);
    if (!incoming) return null;
    if (this.sessions) {
      const user = await this.sessions.resolve(incoming);
      if (user?.enabled) return user;
    }
    const expected = (this.config.webPanel.api_token || '').trim();
    if (expected) {
      const a = Buffer.from(incoming);
      const b = Buffer.from(expected);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        return {
          username: 'api-token',
          role: 'administrator',
          tabs: [...ALL_TABS],
          instance_ids: ['*'],
          enabled: true,
        };
      }
    }
    return null;
  }

  private resolveTrustProxyMode(): 'auto' | 'true' | 'false' {
    const raw = (process.env.TRUST_PROXY || '').trim().toLowerCase();
    if (!raw) return 'auto';
    return ['1', 'true', 'yes', 'on'].includes(raw) ? 'true' : 'false';
  }

  private async buildDiagnostics(
    user: SessionUser,
    dockerVolumesCount: number,
  ) {
    const isAdmin = user.role === 'administrator';
    const hasWildcard = user.instance_ids.includes('*');
    const summary = this.instanceSummary ? this.instanceSummary.list() : null;
    const mem = process.memoryUsage();

    let schedulesActive: number | null = null;
    let schedulesTotal: number | null = null;
    if (this.maintenance) {
      try {
        const schedRes = await this.maintenance.get(
          isAdmin ? {} : { allowed_instance_ids: user.instance_ids },
        );
        if (Array.isArray(schedRes.tasks)) {
          const tasks = schedRes.tasks as { active?: boolean }[];
          schedulesTotal = tasks.length;
          schedulesActive = tasks.filter((t) => Boolean(t.active)).length;
        }
      } catch {
        /* ignore diagnostics lookup failure */
      }
    }

    let backupPoliciesActive: number | null = null;
    let backupPoliciesTotal: number | null = null;
    if (this.serverBackupScheduler) {
      try {
        const policies = await this.serverBackupScheduler.listPolicies({
          username: user.username,
          isAdmin,
          allowedInstanceIds: user.instance_ids,
          actor: user.username,
        });
        backupPoliciesTotal = policies.length;
        backupPoliciesActive = policies.filter((p) => p.enabled).length;
      } catch {
        /* ignore diagnostics lookup failure */
      }
    }

    const servers = summary
      ? summary.items
          .filter((row) => hasWildcard || user.instance_ids.includes(row.id))
          .map((row, idx) => {
            const flags: string[] = [];
            if (row.autostartServer) flags.push('autostart');
            if (row.experimentalUpdates) flags.push('experimental');
            if (row.blockUpdates) flags.push('updates-blocked');
            if (row.collectGameMetrics) flags.push('metrics');
            if (row.visibilityLan) flags.push('lan');
            if (row.visibilityPublic) flags.push('factorio-public');
            if (row.isPublic) flags.push('panel-public');
            if (row.requireUserVerification) flags.push('user-verify');
            if (row.serverSettingsAutoPause === false) {
              flags.push('no-auto-pause');
            }
            if (row.maintenanceLock) flags.push('maintenance-lock');
            if (row.modJobRunning) flags.push('mod-job-running');

            return {
              index: idx + 1,
              status: row.status,
              gameVersion: row.gameVersion || '',
              hasSpaceAge: row.hasSpaceAge,
              modsCount: row.modsCount,
              modBadges: [...row.modBadges],
              onlinePlayers: row.onlineCount,
              maxPlayers: row.serverSettingsMaxPlayers ?? 0,
              uptimeSeconds: row.uptimeSeconds,
              flags,
            };
          })
      : (this.instances.load()?.items ?? [])
          .filter((item) => hasWildcard || user.instance_ids.includes(item.id))
          .map((item, idx) => {
            const flags: string[] = [];
            if (item.autostartServer) flags.push('autostart');
            if (item.experimentalUpdates) flags.push('experimental');
            if (item.blockUpdates) flags.push('updates-blocked');
            if (item.collectGameMetrics) flags.push('metrics');
            if (item.isPublic) flags.push('panel-public');
            if (item.maintenanceLock) flags.push('maintenance-lock');
            return {
              index: idx + 1,
              status: 'unknown',
              gameVersion: '',
              hasSpaceAge: false,
              modsCount: 0,
              modBadges: [] as string[],
              onlinePlayers: 0,
              maxPlayers: 0,
              uptimeSeconds: null,
              flags,
            };
          });

    let safeHostUptime = 0;
    try {
      safeHostUptime = Math.max(0, Math.floor(os.uptime()));
    } catch {
      safeHostUptime = 0;
    }

    return {
      role: user.role,
      deployment: {
        tlsEnabled: Boolean(this.config.webPanel.tls_enabled),
        trustProxy: this.resolveTrustProxyMode(),
        dockerVolumesCount,
      },
      host: {
        arch: os.arch(),
        osRelease: os.release(),
        cpuCores: summary ? summary.hostCpu.cores : os.cpus().length,
        cpuPercent: summary ? summary.hostCpu.percent : null,
        ramTotalBytes: summary ? summary.hostMemory.total : os.totalmem(),
        ramFreeBytes: summary ? summary.hostMemory.free : os.freemem(),
        diskTotalBytes: summary ? summary.hostDisk.total : 0,
        diskFreeBytes: summary ? summary.hostDisk.free : 0,
        uptimeSeconds: summary ? summary.hostUptime : safeHostUptime,
      },
      process: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
      features: {
        publicPageEnabled: Boolean(this.config.webPanel.public_page_enabled),
        globalChatEnabled: Boolean(this.globalChat?.getConfig().enabled),
        schedulesActive,
        schedulesTotal,
        backupPoliciesActive,
        backupPoliciesTotal,
      },
      servers,
    };
  }

  @Get('health')
  @ApiOperation({
    summary: 'Check API and panel health',
    description:
      'Returns basic status and version publicly, plus platform and runtime info when authenticated',
  })
  @ApiResponse({ status: 200, description: 'Panel is healthy' })
  async health(@Req() req?: Request) {
    const authUser = await this.resolveAuthenticatedUser(req);
    if (!authUser) {
      return {
        ok: true,
        version: APP_VERSION,
      };
    }

    const plat = process.platform;
    const is_docker = isDockerContainer();
    const docker_volumes = is_docker ? getDockerVolumes() : [];

    return {
      ok: true,
      version: APP_VERSION,
      build: resolveAppBuild(),
      host_os: plat.startsWith('win')
        ? 'windows'
        : plat.startsWith('linux')
          ? 'linux'
          : 'unix',
      is_docker,
      docker_volumes,
      host_ips: listHostIPv4(),
      uptime: Math.floor(process.uptime()),
      node_version: process.version,
      diagnostics: await this.buildDiagnostics(authUser, docker_volumes.length),
    };
  }

  private firstHeaderValue(raw: string | string[] | undefined): string {
    const val = Array.isArray(raw) ? raw[0] : raw;
    return typeof val === 'string' ? val.trim() : '';
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Get('system/proxy-diagnostics')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Inspect reverse proxy headers and resolved client IP (admin)',
    description:
      'Returns the direct socket IP, resolved client IP, forwarded HTTP headers, trust-proxy status, and configuration warnings for troubleshooting reverse proxies.',
  })
  @ApiResponse({ status: 200, description: 'Proxy diagnostics snapshot' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  proxyDiagnostics(@Req() req: Request) {
    const directIp = normalizeClientIp(req?.socket?.remoteAddress || req?.ip);
    const resolvedClientIp = extractClientIp(req);
    const trustProxyMode = this.resolveTrustProxyMode();
    const directIpIsPrivateOrLoopback = isPrivateOrLoopbackIp(directIp);
    const proxyTrusted =
      trustProxyMode === 'true'
        ? true
        : trustProxyMode === 'false'
          ? false
          : directIpIsPrivateOrLoopback;

    const host = this.firstHeaderValue(req?.headers?.['host']);
    const xForwardedHost = this.firstHeaderValue(
      req?.headers?.['x-forwarded-host'],
    );
    const xForwardedProto = this.firstHeaderValue(
      req?.headers?.['x-forwarded-proto'],
    );
    const xForwardedFor = this.firstHeaderValue(
      req?.headers?.['x-forwarded-for'],
    );
    const xRealIp = this.firstHeaderValue(req?.headers?.['x-real-ip']);
    const origin = this.firstHeaderValue(req?.headers?.['origin']);

    const firstProto = xForwardedProto.split(',')[0].trim().toLowerCase();
    const isSecure = Boolean(req?.secure || firstProto === 'https');
    const wp = this.config.webPanel;
    const tlsEnabled = Boolean(wp.tls_enabled);
    const listenHost = trimHost(wp.listen_host || '0.0.0.0');
    const listenPort = resolveBindPort(wp);
    const publicUrl = String(wp.public_url || '').trim();
    const publicHost = String(wp.public_host || '').trim();
    const publicPort = String(wp.public_port || '').trim();
    const effectivePublicUrl = resolveDisplayUrl(wp, listenPort);

    const proxyHeadersPresent = Boolean(
      xForwardedFor || xRealIp || xForwardedProto || xForwardedHost,
    );

    const warnings: string[] = [];
    if (proxyHeadersPresent && !proxyTrusted) {
      warnings.push('proxy_headers_ignored');
    }
    if (proxyHeadersPresent && !isSecure && !tlsEnabled) {
      warnings.push('https_proto_missing');
    }
    if (proxyHeadersPresent && !publicUrl && !publicHost) {
      warnings.push('public_host_unset');
    }
    if (
      proxyHeadersPresent &&
      (listenHost === '0.0.0.0' || listenHost === '::') &&
      !isDockerContainer()
    ) {
      warnings.push('direct_bind_exposed');
    }

    return {
      ok: true,
      directIp,
      resolvedClientIp,
      trustProxyMode,
      directIpIsPrivateOrLoopback,
      proxyTrusted,
      isSecure,
      tlsEnabled,
      listenHost,
      listenPort,
      publicUrl,
      publicHost,
      publicPort,
      effectivePublicUrl,
      proxyHeadersPresent,
      headers: {
        host,
        xForwardedHost,
        xForwardedProto,
        xForwardedFor,
        xRealIp,
        origin,
      },
      warnings,
    };
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Get('system/panel-update')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Check for Factorio Control Center panel updates (admin)',
  })
  @ApiQuery({
    name: 'force',
    required: false,
    description: 'Bypass cache (1/true)',
  })
  @ApiResponse({ status: 200, description: 'Panel update status' })
  async panelUpdateStatus(@Query('force') force?: string) {
    if (!this.panelUpdate) {
      throw new NotFoundException('panel_update_service_unavailable');
    }
    const forceCheck = ['1', 'true', 'yes'].includes(
      String(force || '')
        .trim()
        .toLowerCase(),
    );
    return this.panelUpdate.getStatus(forceCheck);
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Post('system/panel-update/apply')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Download, verify SHA-256, and apply latest panel update (admin)',
  })
  @ApiResponse({ status: 200, description: 'Self-update started' })
  panelUpdateApply(@Req() req: Request) {
    if (!this.panelUpdate) {
      throw new NotFoundException('panel_update_service_unavailable');
    }
    const actor = this.user(req)?.username || 'admin';
    const result = this.panelUpdate.startSelfUpdate(actor);
    if (!result.ok) {
      throw new BadRequestException(result.error || 'panel_update_failed');
    }
    return result;
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Get('system/udp-port-check')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary:
      'Inspect Factorio UDP game port binding, firewall rule, NAT topology, and Wube pingpong reachability (admin)',
  })
  @ApiQuery({ name: 'instanceId', required: false })
  @ApiResponse({
    status: 200,
    description: 'UDP port reachability diagnostics',
  })
  async udpPortDiagnostics(@Query('instanceId') instanceId?: string) {
    if (!this.udpPortCheck) {
      throw new NotFoundException('udp_port_check_unavailable');
    }
    const res = await this.udpPortCheck.checkInstance(instanceId);
    if (!res.ok) {
      throw new BadRequestException(res.error);
    }
    return res;
  }

  @UseGuards(AuthGuard)
  @Get('host-ips')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'List host network IPv4 addresses',
    description:
      'Returns list of non-loopback IPv4 addresses available on the host machine',
  })
  @ApiResponse({ status: 200, description: 'List of host IPv4 addresses' })
  @ApiResponse({ status: 401, description: 'Missing bearer token' })
  hostIps() {
    return {
      ok: true,
      host_ips: listHostIPv4(),
    };
  }

  @Get('locale-bootstrap')
  @ApiOperation({
    summary: 'Bootstrap locale and UI config',
    description:
      'Returns locale strings, theme, panel settings. No authentication required.',
  })
  @ApiQuery({
    name: 'lang',
    required: false,
    description: 'Preferred language code (e.g. en, ru, uk)',
  })
  @ApiResponse({ status: 200, description: 'Locale and bootstrap data' })
  async localeBootstrap(@Query('lang') lang?: string) {
    const loc = this.locale.getLocale(lang);
    const w = this.config.webPanel;
    return {
      ok: true,
      lang: loc.lang,
      strings: loc.strings,
      theme: this.config.sharedTheme,
      web_disable_effects: w.web_disable_effects,
      needs_setup: !(await this.users.hasAnyUser()),
      available_languages: this.locale.listAvailableLanguages(),
      default_toast_duration_sec: w.toast_duration_sec,
      panel_default_language: this.config.langCode,
      public_page_enabled: w.public_page_enabled,
      public_page_route: w.public_page_route,
      public_page_title: w.public_page_title || '',
      public_page_subtitle: w.public_page_subtitle || '',
      public_page_theme: w.public_page_theme || '',
      public_page_hide_title: w.public_page_hide_title || false,
      public_page_hide_subtitle: w.public_page_hide_subtitle || false,
      public_page_allow_mod_downloads: w.public_page_allow_mod_downloads,
      public_page_show_players: w.public_page_show_players,
      public_page_contact_link:
        sanitizeContactLinkUrl(w.public_page_contact_link) ?? '',
    };
  }

  @UseGuards(AuthGuard)
  @Get('locale')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get locale strings for authenticated session' })
  @ApiQuery({
    name: 'lang',
    required: false,
    description: 'Language code override',
  })
  @ApiResponse({ status: 200, description: 'Locale data' })
  getLocale(@Query('lang') lang?: string) {
    return this.locale.getLocale(lang);
  }

  @UseGuards(AuthGuard)
  @Get('status')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Get current Factorio server status and all instance states',
  })
  @ApiResponse({ status: 200, description: 'Server status data' })
  status() {
    return this.bridge.submit('status');
  }

  @Get('public-servers')
  @ApiTags('Public')
  @ApiOperation({
    summary: 'Get list of public Factorio servers',
    description:
      'Returns servers marked as public. No authentication required. Requires public page to be enabled in settings.',
  })
  @ApiHeader({
    name: 'x-fcc-ui-lang',
    required: false,
    description: 'UI language code for mod title translation',
  })
  @ApiResponse({ status: 200, description: 'List of public servers' })
  @ApiResponse({ status: 403, description: 'Public page is disabled' })
  async publicServers(@Headers('x-fcc-ui-lang') uiLang?: string) {
    if (!this.config.webPanel.public_page_enabled) {
      throw new ForbiddenException('Public servers page is disabled');
    }
    const data = (await this.bridge.submit('instances_list')) as {
      ok: boolean;
      items?: Record<string, unknown>[];
    };
    if (!data.ok || !Array.isArray(data.items)) {
      return { ok: false, items: [] };
    }
    const lang = uiLang || this.config.langCode || 'en';
    const publicItems = data.items
      .filter((it) => it.isPublic)
      .map((it) => {
        const publicMods = Array.isArray(it.publicMods)
          ? it.publicMods.map(
              (m: { name: string; title: string; version?: string }) => {
                const sp = safeStr(it.serverPath);
                if (!sp) return m;
                const modsDir = join(sp, 'mods');
                const packages = modPackagePathsForInternalName(
                  modsDir,
                  m.name,
                );
                const details =
                  packages.length > 0
                    ? getModDetailsCached(packages[0], lang)
                    : { title: m.title, version: m.version };
                return {
                  name: m.name,
                  title: details.title,
                  version: details.version,
                };
              },
            )
          : [];
        return {
          id: it.id,
          name: it.name,
          publicDescription: it.publicDescription,
          publicConnectionAddress:
            it.publicConnectionAddress ||
            parsePublicUrl(this.config.webPanel.public_url)?.host ||
            this.config.webPanel.public_host ||
            '',
          status: it.status,
          ip: it.ip,
          port: it.port,
          gameVersion: it.gameVersion,
          hasSpaceAge: it.hasSpaceAge,
          modBadges: it.modBadges,
          modsCount: it.modsCount,
          publicMods,
          onlineCount: it.onlineCount,
          publicPlayers: this.config.webPanel.public_page_show_players
            ? it.publicPlayers
            : [],
          uptimeSeconds: it.uptimeSeconds,
          requireUserVerification: it.requireUserVerification,
          serverSettingsName: it.serverSettingsName,
          serverSettingsDesc: it.serverSettingsDesc,
          serverSettingsAutoPause: it.serverSettingsAutoPause,
          serverSettingsMaxPlayers: it.serverSettingsMaxPlayers,
          serverSettingsAfkAutokick: it.serverSettingsAfkAutokick,
          hasPassword: Boolean(it.hasPassword),
        };
      });
    return { ok: true, items: publicItems };
  }

  @Get('public-servers/:id/download-mods')
  @ApiTags('Public')
  @ApiOperation({
    summary: 'Download mods archive for a public server',
    description:
      'Rate limited: 3 requests per 15 minutes per IP. Requires public mod downloads to be enabled.',
  })
  @ApiParam({ name: 'id', description: 'Public server instance ID' })
  @ApiResponse({ status: 200, description: 'ZIP file with server mods' })
  private pruneDownloadRateLimits(
    now: number = Date.now(),
    windowMs: number = DOWNLOAD_RATE_LIMIT_WINDOW_MS,
  ): void {
    for (const [ip, timestamps] of this.downloadRateLimits.entries()) {
      const valid = timestamps.filter((t) => now - t < windowMs);
      if (valid.length === 0) {
        this.downloadRateLimits.delete(ip);
      } else if (valid.length !== timestamps.length) {
        this.downloadRateLimits.set(ip, valid);
      }
    }
  }

  @ApiResponse({
    status: 403,
    description:
      'Public page or mod downloads disabled, or rate limit exceeded',
  })
  @ApiResponse({ status: 404, description: 'Server not found or not public' })
  async downloadInstanceModsPublic(
    @Param('id') id: string,
    @Res() res: Response,
    @Req() req: Request,
  ) {
    if (!this.config.webPanel.public_page_enabled) {
      throw new ForbiddenException('Public page is disabled');
    }
    if (!this.config.webPanel.public_page_allow_mod_downloads) {
      throw new ForbiddenException('Public mod downloads are disabled');
    }

    const ip = extractClientIp(req) || 'unknown';
    const now = Date.now();
    const windowMs = DOWNLOAD_RATE_LIMIT_WINDOW_MS;
    const maxRequests = DOWNLOAD_RATE_LIMIT_MAX_REQUESTS;

    this.pruneDownloadRateLimits(now, windowMs);

    const timestamps = this.downloadRateLimits.get(ip) || [];
    if (timestamps.length >= maxRequests) {
      throw new ForbiddenException(
        'Rate limit exceeded. Please try again in 15 minutes.',
      );
    }
    timestamps.push(now);
    this.downloadRateLimits.set(ip, timestamps);

    const inst = this.instances.getById(id);
    if (!inst || !inst.isPublic) {
      throw new NotFoundException('Public server not found');
    }

    const data = await this.instances.withInstance(id, () =>
      this.bridge.submit('build_mods_archive'),
    );

    const path = safeStr(data.path);
    if (!path || !fs.existsSync(path)) {
      throw new NotFoundException('Mods archive not found');
    }

    return res.download(path, safeStr(data.name, 'mods.zip'));
  }

  @UseGuards(AuthGuard)
  @Get('files/server-settings')
  @ApiTags('Files')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Read server-settings.json' })
  @ApiResponse({ status: 200, description: 'Server settings JSON' })
  serverSettings(@Req() req?: Request) {
    const actorIsAdmin = !req || this.user(req)?.role === 'administrator';
    return actorIsAdmin
      ? this.bridge.submit('read_server_settings')
      : this.bridge.submit('read_server_settings', { actor_is_admin: false });
  }

  @UseGuards(AuthGuard)
  @Put('files/server-settings')
  @ApiTags('Files')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Write server-settings.json' })
  @ApiResponse({ status: 200, description: 'Settings saved' })
  serverSettingsWrite(@Body() body: unknown, @Req() req: Request) {
    const u = this.user(req);
    const actorIsAdmin = !u || u.role === 'administrator';
    return this.bridge.submit('write_server_settings', {
      data: body,
      actor: this.bridge.webActor(u),
      ...(actorIsAdmin ? {} : { actor_is_admin: false }),
    });
  }

  @UseGuards(AuthGuard)
  @Post('chat/send')
  @ApiTags('Server')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Send a message to the in-game chat' })
  @ApiBody({ type: ChatSendDto })
  @ApiResponse({ status: 200, description: 'Message sent' })
  @ApiResponse({ status: 400, description: 'Empty message' })
  chatSend(@Body() body: { message?: string }) {
    const msg = String(body.message || '').trim();
    if (!msg) throw new BadRequestException('empty_message');
    return this.bridge.submit('chat_send_text', { message: msg });
  }

  @UseGuards(AuthGuard)
  @Get('chat-log')
  @ApiTags('Logs')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get recent in-game chat log' })
  @ApiQuery({
    name: 'tail',
    required: false,
    description: 'Number of lines (default: 500)',
  })
  @ApiResponse({ status: 200, description: 'Chat log lines' })
  chatLog(@Query('tail') tail?: string) {
    return this.bridge.submit('chat_log_tail', {
      tail: parseInt(tail || '500', 10),
    });
  }

  @UseGuards(AuthGuard)
  @Get('commands/catalog')
  @ApiTags('Server')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get RCON commands catalog' })
  @ApiResponse({ status: 200, description: 'Commands catalog' })
  commandsCatalog(@Req() req: Request) {
    const lang = String(req.headers['x-fcc-ui-lang'] || '').slice(0, 12);
    return this.bridge.submit('read_commands_catalog', { ui_lang: lang });
  }

  @UseGuards(AuthGuard)
  @Put('commands/catalog')
  @ApiTags('Server')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Save the RCON commands catalog' })
  @ApiResponse({ status: 200, description: 'Catalog saved' })
  commandsPut(@Body() body: unknown, @Req() req: Request) {
    const u = this.user(req);
    if (
      u &&
      u.role !== 'administrator' &&
      !(Array.isArray(u.instance_ids) && u.instance_ids.includes('*'))
    ) {
      throw new ForbiddenException('admin_required');
    }
    const lang = String(req.headers['x-fcc-ui-lang'] || '').slice(0, 12);
    return this.bridge.submit('write_commands_catalog', {
      data: body,
      ui_lang: lang,
      web_actor: this.bridge.webActor(u),
    });
  }

  @UseGuards(AuthGuard)
  @Get('factorio/update/check')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Check for Factorio updates for the current instance',
  })
  @ApiResponse({ status: 200, description: 'Update availability info' })
  factorioCheck() {
    return this.bridge.submit('factorio_update_check');
  }

  @UseGuards(AuthGuard)
  @Get('factorio/update/check-all')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Check for Factorio updates across all instances' })
  @ApiResponse({
    status: 200,
    description: 'Update availability info for all instances',
  })
  factorioCheckAll(@Req() req?: Request) {
    const u = req ? this.user(req) : undefined;
    if (u && u.role !== 'administrator' && !u.instance_ids?.includes('*')) {
      return this.bridge.submit('factorio_update_check_all', {
        allowed_instance_ids: u.instance_ids ?? [],
      });
    }
    return this.bridge.submit('factorio_update_check_all');
  }

  @UseGuards(AuthGuard)
  @Get('factorio/releases')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get list of available Factorio releases' })
  @ApiResponse({ status: 200, description: 'Factorio releases list' })
  factorioReleases() {
    return this.bridge.submit('factorio_releases');
  }

  @UseGuards(AuthGuard)
  @Post('factorio/update')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Start Factorio update process' })
  @ApiResponse({ status: 200, description: 'Update started' })
  factorioUpdate(@Body() body: Record<string, unknown>, @Req() req: Request) {
    return this.bridge.submit('factorio_update', {
      ...body,
      actor: this.bridge.webActor(this.user(req)),
    });
  }

  @UseGuards(AuthGuard)
  @Get('factorio/update/status')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get Factorio update process status' })
  @ApiResponse({ status: 200, description: 'Update status' })
  factorioUpdateStatus() {
    return this.bridge.submit('factorio_update_status');
  }

  @UseGuards(AuthGuard)
  @Post('factorio/update/stop')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Stop the Factorio update process' })
  @ApiResponse({ status: 200, description: 'Update stopped' })
  factorioUpdateStop() {
    return this.bridge.submit('factorio_update_stop');
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Get('factorio/update/hybrid-clients')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'List local Windows Factorio clients for hybrid core rebuild',
  })
  @ApiResponse({ status: 200, description: 'Discovered Windows clients' })
  hybridClients(@Req() req: Request) {
    const u = this.user(req);
    if (u && u.role !== 'administrator') {
      throw new ForbiddenException('admin_required');
    }
    const excludeInstanceId = safeStr(req.query?.excludeInstanceId || '');
    return this.bridge.submit('instance_bootstrap_windows_clients', {
      excludeInstanceId,
    });
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Post('factorio/update/rebuild-hybrid')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Rebuild Windows hybrid headless core from client' })
  @ApiResponse({ status: 200, description: 'Rebuild started' })
  rebuildHybrid(@Body() body: Record<string, unknown>, @Req() req: Request) {
    const u = this.user(req);
    if (u?.role !== 'administrator') {
      throw new ForbiddenException('admin_required');
    }
    return this.bridge.submit('instance_bootstrap_rebuild_hybrid', {
      instanceId: safeStr(body?.instanceId),
      hybridClientPath: safeStr(body?.hybridClientPath),
      actor: this.bridge.webActor(u),
    });
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Post('factorio/update/rebuild-hybrid/upload')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload factorio.exe from browser and rebuild Windows hybrid core',
  })
  @ApiResponse({ status: 200, description: 'Rebuild started' })
  @UseInterceptors(FileInterceptor('file', diskUpload(UPLOAD_LIMITS.hybridExe)))
  async rebuildHybridUpload(
    @UploadedFile() file: Express.Multer.File,
    @Body('instanceId') instanceId: string,
    @Req() req: Request,
  ) {
    const u = this.user(req);
    const cleanup = () => {
      if (file?.path) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          /* ignore */
        }
      }
    };
    if (u?.role !== 'administrator') {
      cleanup();
      throw new ForbiddenException('admin_required');
    }
    if (!file?.path) {
      throw new BadRequestException('hybrid_rebuild_upload_exe_only');
    }
    const origName = safeStr(file.originalname || '').toLowerCase();
    if (!origName.endsWith('.exe')) {
      cleanup();
      throw new BadRequestException('hybrid_rebuild_upload_exe_only');
    }
    try {
      const res = await this.bridge.submit(
        'instance_bootstrap_rebuild_hybrid',
        {
          instanceId: safeStr(instanceId || ''),
          hybridClientPath: file.path,
          cleanupSourcePath: true,
          actor: this.bridge.webActor(u),
        },
      );
      if (res?.ok === false) {
        cleanup();
      }
      return res;
    } catch (err: unknown) {
      cleanup();
      throw err;
    }
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Get('factorio/update/rebuild-hybrid/status')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Get hybrid core rebuild status' })
  @ApiResponse({ status: 200, description: 'Rebuild status' })
  rebuildHybridStatus() {
    return this.bridge.submit('instance_bootstrap_status');
  }

  @UseGuards(AuthGuard, AdminGuard)
  @Post('factorio/update/rebuild-hybrid/stop')
  @ApiTags('Factorio')
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Stop hybrid core rebuild process' })
  @ApiResponse({ status: 200, description: 'Rebuild stopped' })
  rebuildHybridStop() {
    return this.bridge.submit('instance_bootstrap_stop');
  }
}
