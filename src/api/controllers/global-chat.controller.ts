import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthGuard, AUTH_USER_KEY } from '../../auth/auth.guard';
import { AdminGuard } from '../../auth/admin.guard';
import type { SessionUser } from '../../common/types';
import {
  AuditLogService,
  type AuditRecordOptions,
} from '../../maintenance/audit-log.service';
import { GlobalChatService } from '../../ops/global-chat/global-chat.service';

const AUDIT_TEXT_MAX = 120;

function auditSnippet(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return text.length > AUDIT_TEXT_MAX
    ? `${text.slice(0, AUDIT_TEXT_MAX)}…`
    : text;
}

@ApiTags('Global Chat')
@ApiBearerAuth('SessionCookie')
@UseGuards(AuthGuard, AdminGuard)
@Controller('api/global-chat')
export class GlobalChatController {
  constructor(
    private readonly globalChat: GlobalChatService,
    @Optional() private readonly auditLog?: AuditLogService,
  ) {}

  private actor(req: Request): string {
    const user = (req as Request & { [AUTH_USER_KEY]?: SessionUser })[
      AUTH_USER_KEY
    ];
    return user?.username || 'Admin';
  }

  private audit(
    req: Request,
    opts: Omit<AuditRecordOptions, 'actor' | 'trigger'>,
  ): void {
    this.auditLog?.record({
      ...opts,
      actor: this.actor(req),
      trigger: 'manual',
    });
  }

  @Get('config')
  @ApiOperation({
    summary: 'Get Global Chat configuration and mod connection statuses',
  })
  getConfig() {
    return {
      ok: true,
      config: this.globalChat.getConfig(),
      statuses: this.globalChat.getStatuses(),
    };
  }

  @Put('config')
  @ApiOperation({ summary: 'Update Global Chat configuration' })
  async saveConfig(@Req() req: Request, @Body() body: unknown) {
    const config = await this.globalChat.saveConfig(body);
    this.audit(req, {
      event_kind: 'global_chat_config',
      success: true,
      detail: {
        message: `Updated Global Chat settings (chat ${config.enabled ? 'on' : 'off'}, PM ${config.allowPm ? 'on' : 'off'}, ${config.channels.length} channel(s), ${config.broadcasts.length} announcement(s))`,
      },
    });
    return {
      ok: true,
      config,
      statuses: this.globalChat.getStatuses(),
    };
  }

  @Post('handshake')
  @ApiOperation({
    summary: 'Re-run FCC: Global Chat mod handshake on all running servers',
  })
  async handshakeAll() {
    const statuses = await this.globalChat.handshakeAllRunning();
    return {
      ok: true,
      statuses,
    };
  }

  @Post('install-mod')
  @ApiOperation({
    summary:
      'Install FCC: Global Chat mod from Factorio Mod Portal onto selected servers',
  })
  async installMod(@Req() req: Request, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const res = await this.globalChat.installModOnInstances(
      payload.instanceIds,
      Boolean(payload.restartRunning),
    );
    if (!res.ok) {
      this.audit(req, {
        event_kind: 'global_chat_mod_install',
        success: false,
        error: res.error || 'install_failed',
        detail: { message: 'Install FCC: Global Chat' },
      });
      throw new BadRequestException(res.error || 'install_failed');
    }
    for (const item of res.results ?? []) {
      this.audit(req, {
        event_kind: 'global_chat_mod_install',
        instance_id: item.instanceId,
        instance_name: item.instanceName,
        success: item.ok,
        error: item.ok ? undefined : item.error,
        detail: {
          message: item.ok
            ? `Installed FCC: Global Chat${item.version ? ` v${item.version}` : ''}${item.restarted ? ' and restarted server' : ''}`
            : 'Install FCC: Global Chat',
          restarted: item.restarted,
        },
      });
    }
    return res;
  }

  @Get('feed')
  @ApiOperation({ summary: 'Get recent Global Chat messages feed' })
  getFeed(@Query('channelId') channelId?: string) {
    return {
      ok: true,
      entries: this.globalChat.getFeed(channelId?.trim() || undefined),
    };
  }

  @Delete('feed')
  @ApiOperation({ summary: 'Clear recent Global Chat messages feed' })
  clearFeed(@Req() req: Request) {
    this.globalChat.clearFeed();
    this.audit(req, {
      event_kind: 'global_chat_feed_clear',
      success: true,
      detail: { message: 'Cleared Global Chat feed' },
    });
    return { ok: true };
  }

  @Post('send')
  @ApiOperation({ summary: 'Send a Global Chat message from the web panel' })
  async sendFromPanel(@Req() req: Request, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const res = await this.globalChat.sendFromPanel(
      payload.channelId,
      payload.message,
      this.actor(req),
    );
    this.audit(req, {
      event_kind: 'global_chat_message',
      success: res.ok,
      error: res.ok ? undefined : res.error,
      detail: {
        message: `Panel message${res.entry ? ` to channel "${res.entry.channelName}"` : ''}: ${auditSnippet(payload.message)}`,
      },
    });
    if (!res.ok) {
      throw new BadRequestException(res.error || 'send_failed');
    }
    return res;
  }

  @Post('broadcast')
  @ApiOperation({
    summary: 'Broadcast an in-game visual announcement banner via FCC mod',
  })
  async sendBroadcast(@Req() req: Request, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const res = await this.globalChat.sendBroadcast({
      title: payload.title,
      message: payload.message,
      level: payload.level,
      textColor: payload.textColor,
      ttlSec: payload.ttlSec,
      target: payload.target,
      showBanner: payload.showBanner,
      sendChat: payload.sendChat,
    });
    const title = auditSnippet(payload.title) || auditSnippet(payload.message);
    this.audit(req, {
      event_kind: 'global_chat_broadcast',
      success: res.ok,
      error: res.ok ? undefined : res.error,
      detail: {
        message: `Announcement "${title}" sent to ${res.deliveredCount} server(s)`,
        target: typeof payload.target === 'string' ? payload.target : 'all',
      },
    });
    if (!res.ok) {
      throw new BadRequestException(res.error || 'broadcast_failed');
    }
    return res;
  }
}
