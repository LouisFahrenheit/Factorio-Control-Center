import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard, AUTH_USER_KEY } from '../auth/auth.guard';
import type { SessionUser } from '../common/types';
import { CloudBackupService } from './cloud-backup.service';

@ApiTags('Backup Storages')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/backup-storages')
export class CloudBackupController {
  constructor(private readonly cloudBackups: CloudBackupService) {}

  private me(req: Request): SessionUser {
    const user = (req as Request & { [AUTH_USER_KEY]?: SessionUser })[
      AUTH_USER_KEY
    ];
    if (!user) throw new ForbiddenException('unauthorized');
    return user;
  }

  private assertBackupTabAccess(req: Request): SessionUser {
    const user = this.me(req);
    const isAdmin = String(user.role || '') === 'administrator';
    const hasMaintTab =
      isAdmin ||
      (Array.isArray(user.tabs) && user.tabs.includes('maintenance'));
    if (!hasMaintTab) {
      throw new ForbiddenException('backup_access_denied');
    }
    return user;
  }

  private actorOf(user: SessionUser): string {
    return user.username ? `User: ${user.username}` : 'Web';
  }

  @Get('options')
  @ApiOperation({
    summary:
      'List minimal external storage target options for backup selectors',
  })
  async listOptions(@Req() req: Request) {
    this.assertBackupTabAccess(req);
    const items = await this.cloudBackups.listPublicTargetOptions();
    return { ok: true, items };
  }

  @UseGuards(AdminGuard)
  @Get()
  @ApiOperation({ summary: 'List configured external backup storage targets' })
  async list(@Req() req: Request) {
    this.me(req);
    const items = await this.cloudBackups.listTargets();
    return { ok: true, items };
  }

  @UseGuards(AdminGuard)
  @Post()
  @ApiOperation({ summary: 'Create an external backup storage target' })
  async create(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const user = this.me(req);
    const target = await this.cloudBackups.createTarget(
      body,
      this.actorOf(user),
    );
    return { ok: true, target };
  }

  @UseGuards(AdminGuard)
  @Put(':id')
  @ApiOperation({ summary: 'Update an external backup storage target' })
  @ApiParam({ name: 'id', description: 'Storage target UUID' })
  async update(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const user = this.me(req);
    const target = await this.cloudBackups.updateTarget(
      id,
      body,
      this.actorOf(user),
    );
    return { ok: true, target };
  }

  @UseGuards(AdminGuard)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete an external backup storage target' })
  @ApiParam({ name: 'id', description: 'Storage target UUID' })
  async remove(@Req() req: Request, @Param('id') id: string) {
    const user = this.me(req);
    await this.cloudBackups.deleteTarget(id, this.actorOf(user));
    return { ok: true };
  }

  @UseGuards(AdminGuard)
  @Post('test-draft')
  @ApiOperation({
    summary: 'Test connection for draft external storage credentials',
  })
  async testDraft(@Req() req: Request, @Body() body: Record<string, unknown>) {
    this.me(req);
    return this.cloudBackups.testDraftConnection(body);
  }

  @UseGuards(AdminGuard)
  @Post(':id/test')
  @ApiOperation({ summary: 'Test connection for a saved external storage' })
  @ApiParam({ name: 'id', description: 'Storage target UUID' })
  async testSaved(@Req() req: Request, @Param('id') id: string) {
    this.me(req);
    return this.cloudBackups.testSavedTargetConnection(id);
  }

  @UseGuards(AdminGuard)
  @Post(':id/discover')
  @ApiOperation({
    summary: 'Scan S3 or WebDAV storage and import discovered remote backups',
  })
  @ApiParam({ name: 'id', description: 'Storage target UUID' })
  async discover(@Req() req: Request, @Param('id') id: string) {
    const user = this.me(req);
    return this.cloudBackups.discoverFromTarget(id, this.actorOf(user));
  }

  @Post('replicas/:replicaId/retry')
  @ApiOperation({ summary: 'Retry a failed cloud backup replica upload' })
  @ApiParam({ name: 'replicaId', description: 'Replica UUID' })
  async retryReplica(
    @Req() req: Request,
    @Param('replicaId') replicaId: string,
  ) {
    this.assertBackupTabAccess(req);
    await this.cloudBackups.retryReplica(replicaId);
    return { ok: true };
  }
}
