import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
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
import { GlobalChatService } from '../../ops/global-chat/global-chat.service';

@ApiTags('Global Chat')
@ApiBearerAuth('SessionCookie')
@UseGuards(AuthGuard, AdminGuard)
@Controller('api/global-chat')
export class GlobalChatController {
  constructor(private readonly globalChat: GlobalChatService) {}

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
  async saveConfig(@Body() body: unknown) {
    const config = await this.globalChat.saveConfig(body);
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
  async installMod(@Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const res = await this.globalChat.installModOnInstances(
      payload.instanceIds,
      Boolean(payload.restartRunning),
    );
    if (!res.ok) {
      throw new BadRequestException(res.error || 'install_failed');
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
  clearFeed() {
    this.globalChat.clearFeed();
    return { ok: true };
  }

  @Post('send')
  @ApiOperation({ summary: 'Send a Global Chat message from the web panel' })
  async sendFromPanel(@Req() req: Request, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const user = (req as Request & { [AUTH_USER_KEY]?: SessionUser })[
      AUTH_USER_KEY
    ];
    const res = await this.globalChat.sendFromPanel(
      payload.channelId,
      payload.message,
      user?.username || 'Admin',
    );
    if (!res.ok) {
      throw new BadRequestException(res.error || 'send_failed');
    }
    return res;
  }

  @Post('broadcast')
  @ApiOperation({
    summary: 'Broadcast an in-game visual announcement banner via FCC mod',
  })
  async sendBroadcast(@Body() body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid payload');
    }
    const payload = body as Record<string, unknown>;
    const res = await this.globalChat.sendBroadcast({
      title: payload.title,
      message: payload.message,
      level: payload.level,
      ttlSec: payload.ttlSec,
      target: payload.target,
      showBanner: payload.showBanner,
      sendChat: payload.sendChat,
    });
    if (!res.ok) {
      throw new BadRequestException(res.error || 'broadcast_failed');
    }
    return res;
  }
}
