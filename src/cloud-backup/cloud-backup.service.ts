import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BackupEntry } from '../backup/backup.service';
import { decryptString, encryptString } from '../common/crypto.util';
import { safeStr, safeTrim } from '../common/trim.util';
import { FccConfigService } from '../config/fcc-config.service';
import { PathsService } from '../config/paths.service';
import { AuditLogService } from '../maintenance/audit-log.service';
import { safeJoin } from '../ops/ops-utils';
import { resolveInstanceVaultDir } from '../server-backup/server-backup-dto.util';
import { ServerBackupRecord } from '../server-backup/server-backup-record.entity';
import type {
  BackupModsSummaryItem,
  ServerBackupMetaDisk,
} from '../server-backup/server-backup.types';
import { BackupCloudReplica } from './backup-cloud-replica.entity';
import { BackupStorageTarget } from './backup-storage-target.entity';
import {
  decryptFileStreamToPath,
  encryptFileStreamToPath,
  hashFileSha256Stream,
  isEncryptedFccBackupFile,
} from './cloud-backup-crypto.util';
import type {
  BackupCloudReplicaFileItem,
  BackupCloudReplicaSummaryDto,
  BackupDeleteScope,
  BackupStorageConfig,
  BackupStorageProviderType,
  BackupStorageTargetDto,
  CachedPanelBackupSummary,
  CloudBackupKind,
  CloudDiscoveryResultDto,
  CloudPanelBackupManifest,
  CloudServerBackupManifest,
  S3StorageConfig,
  TelegramStorageConfig,
  WebDavStorageConfig,
} from './cloud-backup.types';
import { S3StorageProvider } from './providers/s3.provider';
import { TelegramStorageProvider } from './providers/telegram.provider';
import {
  type UrlSafetyChecker,
  WebDavStorageProvider,
} from './providers/webdav.provider';

export interface PublicStorageTargetOption {
  id: string;
  name: string;
  provider: BackupStorageProviderType;
  enabled: boolean;
  bidirectional: boolean;
  encryptionEnabled: boolean;
}

function isBidirectionalProvider(p: BackupStorageProviderType): boolean {
  return p === 'webdav' || p === 's3';
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function safeUnlink(filePath: string): void {
  try {
    if (filePath && existsSync(filePath)) unlinkSync(filePath);
  } catch {
    /* ignore */
  }
}

@Injectable()
export class CloudBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CloudBackupService.name);
  private workerPromise: Promise<void> | null = null;
  private destroyed = false;
  private urlChecker?: UrlSafetyChecker;
  private telegramApiBaseUrl = 'https://api.telegram.org';
  private telegramVolumeMaxBytes?: number;

  constructor(
    @InjectRepository(BackupStorageTarget)
    private readonly targetRepo: Repository<BackupStorageTarget>,
    @InjectRepository(BackupCloudReplica)
    private readonly replicaRepo: Repository<BackupCloudReplica>,
    @InjectRepository(ServerBackupRecord)
    private readonly serverRecordRepo: Repository<ServerBackupRecord>,
    private readonly paths: PathsService,
    private readonly config: FccConfigService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Overrides outbound URL checker and Telegram transport parameters in tests. */
  configureTransportForTesting(opts: {
    urlChecker?: UrlSafetyChecker;
    telegramApiBaseUrl?: string;
    telegramVolumeMaxBytes?: number;
  }): void {
    this.urlChecker = opts.urlChecker;
    if (opts.telegramApiBaseUrl) {
      this.telegramApiBaseUrl = opts.telegramApiBaseUrl;
    }
    this.telegramVolumeMaxBytes = opts.telegramVolumeMaxBytes;
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.replicaRepo.update(
        { status: 'uploading' },
        { status: 'pending' },
      );
      this.kickQueue();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(`Cloud backup queue init skipped: ${msg}`);
    }
  }

  onModuleDestroy(): void {
    this.destroyed = true;
  }

  async waitForIdle(): Promise<void> {
    while (this.workerPromise) {
      await this.workerPromise;
    }
  }

  private decodeTargetConfig(target: BackupStorageTarget): BackupStorageConfig {
    const raw = decryptString(target.configEncrypted, this.config.appSecret);
    if (!raw) {
      throw new BadRequestException('cloud_storage_invalid_config');
    }
    return JSON.parse(raw) as BackupStorageConfig;
  }

  private decodeEncryptionPassword(target: BackupStorageTarget): string {
    if (!target.encryptionPasswordEncrypted) return '';
    return decryptString(
      target.encryptionPasswordEncrypted,
      this.config.appSecret,
    ).trim();
  }

  private resolveTelegramToken(cfg: TelegramStorageConfig): string {
    if (cfg.useNotificationBot) {
      return safeTrim(this.config.notifications.telegram_bot_token);
    }
    return safeTrim(cfg.botToken);
  }

  private createWebDavClient(cfg: WebDavStorageConfig): WebDavStorageProvider {
    return new WebDavStorageProvider(cfg, this.urlChecker);
  }

  private createS3Client(cfg: S3StorageConfig): S3StorageProvider {
    return new S3StorageProvider(cfg, this.urlChecker);
  }

  private createTelegramClient(): TelegramStorageProvider {
    return new TelegramStorageProvider(
      this.telegramApiBaseUrl,
      this.telegramVolumeMaxBytes,
    );
  }

  private mapTargetToDto(
    target: BackupStorageTarget,
    counts?: { synced: number; pending: number; failed: number },
  ): BackupStorageTargetDto {
    let parsed: Record<string, unknown> = {};
    try {
      const raw = decryptString(target.configEncrypted, this.config.appSecret);
      if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }

    const dto: BackupStorageTargetDto = {
      id: target.id,
      name: target.name,
      provider: target.provider,
      enabled: Boolean(target.enabled),
      bidirectional: isBidirectionalProvider(target.provider),
      maxCount: target.maxCount !== null ? Number(target.maxCount) : null,
      encryptionEnabled: Boolean(this.decodeEncryptionPassword(target)),
      lastTestAt: target.lastTestAt,
      lastTestOk: target.lastTestOk,
      lastTestError: target.lastTestError,
      syncedCount: counts?.synced ?? 0,
      pendingCount: counts?.pending ?? 0,
      failedCount: counts?.failed ?? 0,
      createdAt:
        target.createdAt instanceof Date
          ? target.createdAt.toISOString()
          : String(target.createdAt || ''),
      updatedAt:
        target.updatedAt instanceof Date
          ? target.updatedAt.toISOString()
          : String(target.updatedAt || ''),
    };

    if (target.provider === 'webdav') {
      dto.webdav = {
        url: safeStr(parsed.url),
        username: safeStr(parsed.username),
        hasPassword: Boolean(safeTrim(parsed.password)),
        basePath: safeStr(parsed.basePath),
      };
    } else if (target.provider === 's3') {
      dto.s3 = {
        endpoint: safeStr(parsed.endpoint),
        region: safeStr(parsed.region) || 'auto',
        bucket: safeStr(parsed.bucket),
        accessKeyId: safeStr(parsed.accessKeyId),
        hasSecretAccessKey: Boolean(safeTrim(parsed.secretAccessKey)),
        prefix: safeStr(parsed.prefix),
        forcePathStyle: Boolean(parsed.forcePathStyle),
      };
    } else if (target.provider === 'telegram') {
      dto.telegram = {
        useNotificationBot: Boolean(parsed.useNotificationBot),
        hasCustomBotToken: Boolean(safeTrim(parsed.botToken)),
        notificationBotConfigured: Boolean(
          safeTrim(this.config.notifications.telegram_bot_token),
        ),
        chatId: safeStr(parsed.chatId),
        topicId:
          typeof parsed.topicId === 'number' && parsed.topicId > 0
            ? parsed.topicId
            : null,
      };
    }

    return dto;
  }

  async listTargets(): Promise<BackupStorageTargetDto[]> {
    const targets = await this.targetRepo.find({
      order: { createdAt: 'ASC' },
    });
    const replicas = await this.replicaRepo.find();
    const statsByTarget = new Map<
      string,
      { synced: number; pending: number; failed: number }
    >();
    for (const r of replicas) {
      const cur = statsByTarget.get(r.targetId) ?? {
        synced: 0,
        pending: 0,
        failed: 0,
      };
      if (r.status === 'synced') cur.synced += 1;
      else if (r.status === 'failed') cur.failed += 1;
      else cur.pending += 1;
      statsByTarget.set(r.targetId, cur);
    }

    return targets.map((t) => this.mapTargetToDto(t, statsByTarget.get(t.id)));
  }

  async listPublicTargetOptions(): Promise<PublicStorageTargetOption[]> {
    const targets = await this.targetRepo.find({
      order: { createdAt: 'ASC' },
    });
    return targets.map((t) => ({
      id: t.id,
      name: t.name,
      provider: t.provider,
      enabled: Boolean(t.enabled),
      bidirectional: isBidirectionalProvider(t.provider),
      encryptionEnabled: Boolean(this.decodeEncryptionPassword(t)),
    }));
  }

  private buildValidatedProviderConfig(
    provider: BackupStorageProviderType,
    body: Record<string, unknown>,
    existingCfg?: Record<string, unknown>,
  ): BackupStorageConfig {
    if (provider === 'webdav') {
      const sub =
        body.webdav && typeof body.webdav === 'object'
          ? (body.webdav as Record<string, unknown>)
          : body;
      const url = safeTrim(sub.url ?? existingCfg?.url);
      if (!url || !/^https?:\/\//i.test(url)) {
        throw new BadRequestException('cloud_storage_invalid_url');
      }
      const username = safeTrim(sub.username ?? existingCfg?.username);
      const rawPassword = safeTrim(sub.password);
      const password = rawPassword || safeTrim(existingCfg?.password);
      const basePath = safeTrim(sub.basePath ?? existingCfg?.basePath);
      return { url, username, password, basePath };
    }

    if (provider === 's3') {
      const sub =
        body.s3 && typeof body.s3 === 'object'
          ? (body.s3 as Record<string, unknown>)
          : body;
      const endpoint = safeTrim(sub.endpoint ?? existingCfg?.endpoint);
      const bucket = safeTrim(sub.bucket ?? existingCfg?.bucket);
      const region = safeTrim(sub.region ?? existingCfg?.region) || 'auto';
      const accessKeyId = safeTrim(sub.accessKeyId ?? existingCfg?.accessKeyId);
      const rawSecret = safeTrim(sub.secretAccessKey);
      const secretAccessKey =
        rawSecret || safeTrim(existingCfg?.secretAccessKey);
      const prefix = safeTrim(sub.prefix ?? existingCfg?.prefix);
      const forcePathStyle =
        sub.forcePathStyle !== undefined
          ? Boolean(sub.forcePathStyle)
          : Boolean(existingCfg?.forcePathStyle);
      if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
        throw new BadRequestException('cloud_storage_invalid_config');
      }
      return {
        endpoint,
        region,
        bucket,
        accessKeyId,
        secretAccessKey,
        prefix,
        forcePathStyle,
      };
    }

    if (provider === 'telegram') {
      const sub =
        body.telegram && typeof body.telegram === 'object'
          ? (body.telegram as Record<string, unknown>)
          : body;
      const useNotificationBot =
        sub.useNotificationBot !== undefined
          ? Boolean(sub.useNotificationBot)
          : Boolean(existingCfg?.useNotificationBot ?? true);
      const rawToken = safeTrim(sub.botToken);
      const botToken = rawToken || safeTrim(existingCfg?.botToken);
      const chatId = safeTrim(sub.chatId ?? existingCfg?.chatId);
      const rawTopic = sub.topicId ?? existingCfg?.topicId;
      let topicId: number | null = null;
      if (rawTopic !== null && rawTopic !== undefined && safeTrim(rawTopic)) {
        const parsed = parseInt(safeTrim(rawTopic), 10);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new BadRequestException('cloud_storage_invalid_config');
        }
        topicId = parsed;
      }
      if (!chatId) {
        throw new BadRequestException('cloud_storage_invalid_config');
      }
      if (!useNotificationBot && !botToken) {
        throw new BadRequestException('cloud_storage_invalid_config');
      }
      return {
        useNotificationBot,
        botToken,
        chatId,
        topicId,
      };
    }

    throw new BadRequestException('cloud_storage_invalid_provider');
  }

  private parseMaxCount(
    provider: BackupStorageProviderType,
    raw: unknown,
    fallback: number | null,
  ): number | null {
    if (!isBidirectionalProvider(provider)) return null;
    if (raw === null || raw === '') return null;
    if (raw === undefined) return fallback;
    const n = typeof raw === 'number' ? raw : parseInt(safeTrim(raw), 10);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.max(1, Math.min(1000, Math.floor(n)));
  }

  async createTarget(
    body: Record<string, unknown>,
    actor?: string,
  ): Promise<BackupStorageTargetDto> {
    const name = safeTrim(body.name).slice(0, 80);
    if (!name) throw new BadRequestException('cloud_storage_name_required');
    const rawProvider = safeTrim(body.provider) as BackupStorageProviderType;
    if (!['webdav', 's3', 'telegram'].includes(rawProvider)) {
      throw new BadRequestException('cloud_storage_invalid_provider');
    }

    const cfg = this.buildValidatedProviderConfig(rawProvider, body);
    const encPass = safeTrim(body.encryptionPassword);
    const maxCount = this.parseMaxCount(rawProvider, body.maxCount, 20);

    const entity = this.targetRepo.create({
      id: randomUUID(),
      name,
      provider: rawProvider,
      enabled: body.enabled !== false,
      maxCount,
      configEncrypted: encryptString(
        JSON.stringify(cfg),
        this.config.appSecret,
      ),
      encryptionPasswordEncrypted: encPass
        ? encryptString(encPass, this.config.appSecret)
        : '',
      lastTestAt: null,
      lastTestOk: null,
      lastTestError: null,
    });
    await this.targetRepo.save(entity);

    this.auditLog.record({
      event_kind: 'cloud_storage_create',
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        target_id: entity.id,
        name: entity.name,
        provider: entity.provider,
        encrypted: Boolean(encPass),
      },
    });

    return this.mapTargetToDto(entity);
  }

  async updateTarget(
    id: string,
    body: Record<string, unknown>,
    actor?: string,
  ): Promise<BackupStorageTargetDto> {
    const existing = await this.targetRepo.findOneBy({ id });
    if (!existing) throw new NotFoundException('cloud_storage_not_found');

    const name =
      body.name !== undefined
        ? safeTrim(body.name).slice(0, 80)
        : existing.name;
    if (!name) throw new BadRequestException('cloud_storage_name_required');

    const provider =
      body.provider !== undefined
        ? (safeTrim(body.provider) as BackupStorageProviderType)
        : existing.provider;
    if (!['webdav', 's3', 'telegram'].includes(provider)) {
      throw new BadRequestException('cloud_storage_invalid_provider');
    }

    let prevCfg: Record<string, unknown> | undefined;
    if (provider === existing.provider) {
      try {
        prevCfg = this.decodeTargetConfig(existing) as unknown as Record<
          string,
          unknown
        >;
      } catch {
        prevCfg = undefined;
      }
    }

    const nextCfg = this.buildValidatedProviderConfig(provider, body, prevCfg);
    existing.name = name;
    existing.provider = provider;
    if (body.enabled !== undefined) {
      existing.enabled = Boolean(body.enabled);
    }
    existing.maxCount = this.parseMaxCount(
      provider,
      body.maxCount,
      existing.maxCount,
    );
    existing.configEncrypted = encryptString(
      JSON.stringify(nextCfg),
      this.config.appSecret,
    );

    if (body.clearEncryptionPassword === true) {
      existing.encryptionPasswordEncrypted = '';
    } else if (safeTrim(body.encryptionPassword)) {
      existing.encryptionPasswordEncrypted = encryptString(
        safeTrim(body.encryptionPassword),
        this.config.appSecret,
      );
    }

    await this.targetRepo.save(existing);

    this.auditLog.record({
      event_kind: 'cloud_storage_update',
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        target_id: existing.id,
        name: existing.name,
        provider: existing.provider,
      },
    });

    return this.mapTargetToDto(existing);
  }

  async deleteTarget(id: string, actor?: string): Promise<void> {
    const existing = await this.targetRepo.findOneBy({ id });
    if (!existing) throw new NotFoundException('cloud_storage_not_found');

    const replicas = await this.replicaRepo.find({ where: { targetId: id } });
    const serverIdsToCheck = [
      ...new Set(
        replicas
          .filter((r) => r.backupKind === 'server')
          .map((r) => r.backupId),
      ),
    ];

    await this.replicaRepo.delete({ targetId: id });
    await this.targetRepo.delete(id);
    await this.cleanupOrphanCloudOnlyServerRecords(serverIdsToCheck);

    this.auditLog.record({
      event_kind: 'cloud_storage_delete',
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        target_id: id,
        name: existing.name,
        provider: existing.provider,
      },
    });
  }

  private async executeProviderConnectionTest(
    provider: BackupStorageProviderType,
    cfg: BackupStorageConfig,
  ): Promise<void> {
    if (provider === 'webdav') {
      await this.createWebDavClient(
        cfg as WebDavStorageConfig,
      ).testConnection();
      return;
    }
    if (provider === 's3') {
      await this.createS3Client(cfg as S3StorageConfig).testConnection();
      return;
    }
    const tgCfg = cfg as TelegramStorageConfig;
    const token = this.resolveTelegramToken(tgCfg);
    if (!token) {
      throw new Error('telegram_bot_token_missing');
    }
    await this.createTelegramClient().testConnection(
      token,
      tgCfg.chatId,
      tgCfg.topicId,
    );
  }

  async testDraftConnection(
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string }> {
    const provider = safeTrim(body.provider) as BackupStorageProviderType;
    if (!['webdav', 's3', 'telegram'].includes(provider)) {
      throw new BadRequestException('cloud_storage_invalid_provider');
    }

    let prevCfg: Record<string, unknown> | undefined;
    const editId = safeTrim(body.editId);
    if (editId) {
      const existing = await this.targetRepo.findOneBy({ id: editId });
      if (existing && existing.provider === provider) {
        try {
          prevCfg = this.decodeTargetConfig(existing) as unknown as Record<
            string,
            unknown
          >;
        } catch {
          prevCfg = undefined;
        }
      }
    }

    const cfg = this.buildValidatedProviderConfig(provider, body, prevCfg);
    try {
      await this.executeProviderConnectionTest(provider, cfg);
      return { ok: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || 'cloud_storage_test_failed' };
    }
  }

  async testSavedTargetConnection(
    id: string,
  ): Promise<{ ok: boolean; error?: string; target: BackupStorageTargetDto }> {
    const target = await this.targetRepo.findOneBy({ id });
    if (!target) throw new NotFoundException('cloud_storage_not_found');

    const cfg = this.decodeTargetConfig(target);
    const testedAt = new Date().toISOString();
    try {
      await this.executeProviderConnectionTest(target.provider, cfg);
      target.lastTestAt = testedAt;
      target.lastTestOk = true;
      target.lastTestError = null;
      await this.targetRepo.save(target);
      return { ok: true, target: this.mapTargetToDto(target) };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      target.lastTestAt = testedAt;
      target.lastTestOk = false;
      target.lastTestError = message;
      await this.targetRepo.save(target);
      return {
        ok: false,
        error: message,
        target: this.mapTargetToDto(target),
      };
    }
  }

  async filterValidEnabledTargetIds(rawIds?: unknown): Promise<string[]> {
    if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
    const requested = [
      ...new Set(rawIds.map((x) => safeTrim(x)).filter(Boolean)),
    ];
    if (requested.length === 0) return [];
    const targets = await this.targetRepo.find({
      where: { id: In(requested), enabled: true },
    });
    return targets.map((t) => t.id);
  }

  async enqueueServerBackup(
    rec: ServerBackupRecord,
    rawTargetIds: string[],
  ): Promise<void> {
    const targetIds = await this.filterValidEnabledTargetIds(rawTargetIds);
    if (targetIds.length === 0) return;

    const createdIso =
      rec.createdAt instanceof Date
        ? rec.createdAt.toISOString()
        : String(rec.createdAt || new Date().toISOString());

    for (const targetId of targetIds) {
      const existing = await this.replicaRepo.findOneBy({
        backupKind: 'server',
        backupId: rec.id,
        targetId,
      });
      if (existing) {
        if (existing.status === 'failed') {
          existing.status = 'pending';
          existing.lastError = null;
          await this.replicaRepo.save(existing);
        }
        continue;
      }

      const replica = this.replicaRepo.create({
        id: randomUUID(),
        backupKind: 'server',
        backupId: rec.id,
        sourceInstanceId: rec.sourceInstanceId,
        targetId,
        status: 'pending',
        encrypted: false,
        remotePrefix: `server_backups/${rec.sourceInstanceId}/${rec.id}`,
        remoteFilesJson: '[]',
        backupMetaJson: null,
        lastError: null,
        attempts: 0,
        syncedAt: null,
        backupCreatedAt: createdIso,
      });
      await this.replicaRepo.save(replica);
    }

    this.kickQueue();
  }

  async enqueuePanelBackup(
    entry: BackupEntry,
    rawTargetIds: string[],
  ): Promise<void> {
    const targetIds = await this.filterValidEnabledTargetIds(rawTargetIds);
    if (targetIds.length === 0) return;

    const summary: CachedPanelBackupSummary = {
      id: entry.id,
      filename: entry.filename,
      createdAt: entry.createdAt,
      sizeBytes: entry.sizeBytes,
      sections: entry.sections,
      fccVersion: entry.fccVersion,
      type: entry.type,
      pinned: Boolean(entry.pinned),
      pinNote: entry.pinNote || '',
    };

    for (const targetId of targetIds) {
      const existing = await this.replicaRepo.findOneBy({
        backupKind: 'panel',
        backupId: entry.id,
        targetId,
      });
      if (existing) {
        if (existing.status === 'failed') {
          existing.status = 'pending';
          existing.lastError = null;
          await this.replicaRepo.save(existing);
        }
        continue;
      }

      const replica = this.replicaRepo.create({
        id: randomUUID(),
        backupKind: 'panel',
        backupId: entry.id,
        sourceInstanceId: 'panel',
        targetId,
        status: 'pending',
        encrypted: false,
        remotePrefix: 'panel_backups',
        remoteFilesJson: '[]',
        backupMetaJson: JSON.stringify(summary),
        lastError: null,
        attempts: 0,
        syncedAt: null,
        backupCreatedAt: entry.createdAt || new Date().toISOString(),
      });
      await this.replicaRepo.save(replica);
    }

    this.kickQueue();
  }

  async retryReplica(replicaId: string): Promise<void> {
    const rep = await this.replicaRepo.findOneBy({ id: replicaId });
    if (!rep) throw new NotFoundException('cloud_replica_not_found');
    if (rep.status === 'uploading') return;
    rep.status = 'pending';
    rep.lastError = null;
    await this.replicaRepo.save(rep);
    this.kickQueue();
  }

  private kickQueue(): void {
    if (this.destroyed || this.workerPromise) return;
    this.workerPromise = this.drainQueueLoop().finally(() => {
      this.workerPromise = null;
    });
  }

  private async drainQueueLoop(): Promise<void> {
    while (!this.destroyed) {
      const next = await this.replicaRepo.findOne({
        where: { status: 'pending' },
        order: { createdAt: 'ASC' },
      });
      if (!next) return;

      next.status = 'uploading';
      next.attempts = Number(next.attempts || 0) + 1;
      await this.replicaRepo.save(next);

      try {
        await this.processPendingReplica(next);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log.warn(
          `Cloud backup upload failed (${next.backupKind}:${next.backupId} -> ${next.targetId}): ${msg}`,
        );
        next.status = 'failed';
        next.lastError = msg.slice(0, 400);
        await this.replicaRepo.save(next);
      }
    }
  }

  private buildServerMetaFromRecord(
    rec: ServerBackupRecord,
  ): ServerBackupMetaDisk {
    const dir = resolveInstanceVaultDir(
      this.paths.saveBackupsDir,
      rec.sourceInstanceId,
    );
    if (rec.metaFileName) {
      const metaPath = safeJoin(dir, rec.metaFileName);
      if (metaPath && existsSync(metaPath)) {
        try {
          return JSON.parse(
            readFileSync(metaPath, 'utf-8'),
          ) as ServerBackupMetaDisk;
        } catch {
          /* fall back to entity projection */
        }
      }
    }

    let modsSummary: BackupModsSummaryItem[] = [];
    if (rec.modsSummaryJson) {
      try {
        const arr = JSON.parse(rec.modsSummaryJson) as BackupModsSummaryItem[];
        if (Array.isArray(arr)) modsSummary = arr;
      } catch {
        modsSummary = [];
      }
    }

    return {
      version: 1,
      id: rec.id,
      sourceInstanceId: rec.sourceInstanceId,
      sourceServerName: rec.sourceServerName,
      policyId: rec.policyId,
      triggerType: rec.triggerType,
      displayName: rec.displayName,
      sections: Array.isArray(rec.sections) ? rec.sections : [],
      originalSaveName: rec.originalSaveName,
      saveFileName: rec.saveFileName,
      configFileName: rec.configFileName,
      modsFileName: rec.modsFileName,
      saveSizeBytes: Number(rec.saveSizeBytes || 0),
      configSizeBytes: Number(rec.configSizeBytes || 0),
      modsSizeBytes: Number(rec.modsSizeBytes || 0),
      totalSizeBytes: Number(rec.totalSizeBytes || 0),
      saveSha256: rec.saveSha256,
      configSha256: rec.configSha256,
      modsSha256: rec.modsSha256,
      sourceSaveMtimeMs: rec.sourceSaveMtimeMs,
      pinned: Boolean(rec.pinned),
      pinNote: rec.pinNote || '',
      factorioVersion: rec.factorioVersion,
      baseMod: rec.baseMod,
      modsCount: Number(rec.modsCount || 0),
      modsSummary,
      createdAt:
        rec.createdAt instanceof Date
          ? rec.createdAt.toISOString()
          : String(rec.createdAt || new Date().toISOString()),
    };
  }

  private async prepareArtifactForUpload(
    localPath: string,
    role: BackupCloudReplicaFileItem['role'],
    localFileName: string,
    remotePrefix: string,
    knownSha256: string | null,
    encryptionPassword: string,
  ): Promise<{
    uploadPath: string;
    cleanupTemp: boolean;
    remoteFileName: string;
    descriptor: BackupCloudReplicaFileItem;
  }> {
    const plainSizeBytes = statSync(localPath).size;
    const encrypted = Boolean(encryptionPassword);
    const remoteFileName = encrypted
      ? `${localFileName}.fccenc`
      : localFileName;
    const remoteRelPath = [remotePrefix, remoteFileName]
      .filter(Boolean)
      .join('/');

    if (!encrypted) {
      const plainSha256 =
        knownSha256 || (await hashFileSha256Stream(localPath));
      return {
        uploadPath: localPath,
        cleanupTemp: false,
        remoteFileName,
        descriptor: {
          role,
          localFileName,
          remoteRelPath,
          plainSizeBytes,
          plainSha256,
          storedSizeBytes: plainSizeBytes,
          encrypted: false,
        },
      };
    }

    const tempEncPath = join(
      tmpdir(),
      `fcc-cloud-${randomUUID()}-${remoteFileName}`,
    );
    const encRes = await encryptFileStreamToPath(
      localPath,
      tempEncPath,
      encryptionPassword,
    );
    return {
      uploadPath: tempEncPath,
      cleanupTemp: true,
      remoteFileName,
      descriptor: {
        role,
        localFileName,
        remoteRelPath,
        plainSizeBytes,
        plainSha256: knownSha256 || encRes.plainSha256,
        storedSizeBytes: encRes.storedSizeBytes,
        encrypted: true,
      },
    };
  }

  private async uploadPreparedToTarget(
    target: BackupStorageTarget,
    cfg: BackupStorageConfig,
    uploadPath: string,
    remoteRelPath: string,
    telegramDisplayName: string,
    telegramCaption: string,
  ): Promise<void> {
    if (target.provider === 'webdav') {
      await this.createWebDavClient(cfg as WebDavStorageConfig).uploadFile(
        uploadPath,
        remoteRelPath,
      );
      return;
    }
    if (target.provider === 's3') {
      await this.createS3Client(cfg as S3StorageConfig).uploadFile(
        uploadPath,
        remoteRelPath,
      );
      return;
    }
    const tgCfg = cfg as TelegramStorageConfig;
    const token = this.resolveTelegramToken(tgCfg);
    if (!token) throw new Error('telegram_bot_token_missing');
    await this.createTelegramClient().uploadFile({
      botToken: token,
      chatId: tgCfg.chatId,
      topicId: tgCfg.topicId,
      localPath: uploadPath,
      fileName: telegramDisplayName,
      caption: telegramCaption,
    });
  }

  private async uploadManifestTextToTarget(
    target: BackupStorageTarget,
    cfg: BackupStorageConfig,
    remoteRelPath: string,
    jsonText: string,
  ): Promise<void> {
    if (target.provider === 'webdav') {
      await this.createWebDavClient(cfg as WebDavStorageConfig).uploadText(
        jsonText,
        remoteRelPath,
      );
    } else if (target.provider === 's3') {
      await this.createS3Client(cfg as S3StorageConfig).uploadText(
        jsonText,
        remoteRelPath,
      );
    }
  }

  private async processPendingReplica(
    replica: BackupCloudReplica,
  ): Promise<void> {
    const target = await this.targetRepo.findOneBy({ id: replica.targetId });
    if (!target || !target.enabled) {
      throw new Error('cloud_storage_disabled_or_missing');
    }

    const cfg = this.decodeTargetConfig(target);
    const encPassword = this.decodeEncryptionPassword(target);
    const encrypted = Boolean(encPassword);

    if (replica.backupKind === 'server') {
      const rec = await this.serverRecordRepo.findOneBy({
        id: replica.backupId,
      });
      if (!rec) throw new Error('backup_not_found');

      const vaultDir = resolveInstanceVaultDir(
        this.paths.saveBackupsDir,
        rec.sourceInstanceId,
      );
      const parts: {
        role: 'save' | 'config' | 'mods';
        fileName: string;
        sha256: string | null;
      }[] = [];
      if (rec.saveFileName) {
        parts.push({
          role: 'save',
          fileName: rec.saveFileName,
          sha256: rec.saveSha256,
        });
      }
      if (rec.configFileName) {
        parts.push({
          role: 'config',
          fileName: rec.configFileName,
          sha256: rec.configSha256,
        });
      }
      if (rec.modsFileName) {
        parts.push({
          role: 'mods',
          fileName: rec.modsFileName,
          sha256: rec.modsSha256,
        });
      }
      if (parts.length === 0) {
        throw new Error('backup_file_missing');
      }

      const remotePrefix = `server_backups/${rec.sourceInstanceId}/${rec.id}`;
      const uploadedFiles: BackupCloudReplicaFileItem[] = [];
      const meta = this.buildServerMetaFromRecord(rec);

      for (const part of parts) {
        const localPath = safeJoin(vaultDir, part.fileName);
        if (!localPath || !existsSync(localPath)) {
          throw new Error('backup_file_missing');
        }
        const prepared = await this.prepareArtifactForUpload(
          localPath,
          part.role,
          part.fileName,
          remotePrefix,
          part.sha256,
          encPassword,
        );
        try {
          const caption = [
            `📦 Server Backup: ${rec.displayName}`,
            `🖥 Server: ${rec.sourceServerName}`,
            `🧩 Part: ${part.role}${encrypted ? ' (AES-256-GCM)' : ''}`,
            `📏 Size: ${formatBytesShort(prepared.descriptor.plainSizeBytes)}`,
          ].join('\n');

          await this.uploadPreparedToTarget(
            target,
            cfg,
            prepared.uploadPath,
            prepared.descriptor.remoteRelPath,
            prepared.remoteFileName,
            caption,
          );
          uploadedFiles.push(prepared.descriptor);
        } finally {
          if (prepared.cleanupTemp) safeUnlink(prepared.uploadPath);
        }
      }

      const nowIso = new Date().toISOString();
      if (isBidirectionalProvider(target.provider)) {
        const cloudManifest: CloudServerBackupManifest = {
          schema: 'fcc_cloud_server_backup_v1',
          backupId: rec.id,
          encrypted,
          uploadedAt: nowIso,
          meta,
          files: uploadedFiles,
        };
        await this.uploadManifestTextToTarget(
          target,
          cfg,
          `${remotePrefix}/backup.cloud-meta.json`,
          JSON.stringify(cloudManifest, null, 2) + '\n',
        );
      }

      replica.status = 'synced';
      replica.encrypted = encrypted;
      replica.remotePrefix = remotePrefix;
      replica.remoteFilesJson = JSON.stringify(uploadedFiles);
      replica.backupMetaJson = JSON.stringify(meta);
      replica.lastError = null;
      replica.syncedAt = nowIso;
      replica.backupCreatedAt = meta.createdAt;
      await this.replicaRepo.save(replica);

      await this.pruneCloudTargetRetention(
        target,
        'server',
        rec.sourceInstanceId,
      );
      return;
    }

    // Panel backup upload
    const panelFilePath = safeJoin(this.paths.backupsDir, replica.backupId);
    if (!panelFilePath || !existsSync(panelFilePath)) {
      throw new Error('backup_file_missing');
    }

    let summary: CachedPanelBackupSummary = {
      id: replica.backupId,
      filename: replica.backupId,
      createdAt: replica.backupCreatedAt || new Date().toISOString(),
      sizeBytes: statSync(panelFilePath).size,
      sections: ['database'],
      fccVersion: 'unknown',
      type: 'manual',
      pinned: false,
      pinNote: '',
    };
    if (replica.backupMetaJson) {
      try {
        summary = JSON.parse(
          replica.backupMetaJson,
        ) as CachedPanelBackupSummary;
      } catch {
        /* use fallback summary */
      }
    }

    const remotePrefix = 'panel_backups';
    const prepared = await this.prepareArtifactForUpload(
      panelFilePath,
      'panel',
      summary.filename,
      remotePrefix,
      null,
      encPassword,
    );
    try {
      const caption = [
        `🗄 Panel Backup: ${summary.filename}`,
        `🏷 Version: v${summary.fccVersion}${encrypted ? ' (AES-256-GCM)' : ''}`,
        `📏 Size: ${formatBytesShort(prepared.descriptor.plainSizeBytes)}`,
      ].join('\n');

      await this.uploadPreparedToTarget(
        target,
        cfg,
        prepared.uploadPath,
        prepared.descriptor.remoteRelPath,
        prepared.remoteFileName,
        caption,
      );
    } finally {
      if (prepared.cleanupTemp) safeUnlink(prepared.uploadPath);
    }

    const nowIso = new Date().toISOString();
    if (isBidirectionalProvider(target.provider)) {
      const panelManifest: CloudPanelBackupManifest = {
        schema: 'fcc_cloud_panel_backup_v1',
        backupId: summary.id,
        filename: summary.filename,
        createdAt: summary.createdAt,
        sizeBytes: summary.sizeBytes,
        sections: summary.sections,
        fccVersion: summary.fccVersion,
        type: summary.type,
        pinned: Boolean(summary.pinned),
        pinNote: summary.pinNote || '',
        encrypted,
        uploadedAt: nowIso,
        file: prepared.descriptor,
      };
      await this.uploadManifestTextToTarget(
        target,
        cfg,
        `${remotePrefix}/${summary.filename}.cloud-meta.json`,
        JSON.stringify(panelManifest, null, 2) + '\n',
      );
    }

    replica.status = 'synced';
    replica.encrypted = encrypted;
    replica.remotePrefix = remotePrefix;
    replica.remoteFilesJson = JSON.stringify([prepared.descriptor]);
    replica.backupMetaJson = JSON.stringify(summary);
    replica.lastError = null;
    replica.syncedAt = nowIso;
    replica.backupCreatedAt = summary.createdAt;
    await this.replicaRepo.save(replica);

    await this.pruneCloudTargetRetention(target, 'panel', 'panel');
  }

  private async isReplicaBackupPinned(
    replica: BackupCloudReplica,
  ): Promise<boolean> {
    if (replica.backupKind === 'server') {
      const rec = await this.serverRecordRepo.findOneBy({
        id: replica.backupId,
      });
      return Boolean(rec?.pinned);
    }
    if (replica.backupMetaJson) {
      try {
        const parsed = JSON.parse(
          replica.backupMetaJson,
        ) as CachedPanelBackupSummary;
        if (parsed.pinned) return true;
      } catch {
        /* ignore */
      }
    }
    const pinnedPath = join(this.paths.backupsDir, 'pinned.json');
    if (existsSync(pinnedPath)) {
      try {
        const map = JSON.parse(readFileSync(pinnedPath, 'utf-8')) as Record<
          string,
          unknown
        >;
        return Boolean(map[replica.backupId]);
      } catch {
        return false;
      }
    }
    return false;
  }

  private async deleteRemoteReplicaArtifacts(
    target: BackupStorageTarget,
    replica: BackupCloudReplica,
  ): Promise<void> {
    if (!isBidirectionalProvider(target.provider)) return;
    const cfg = this.decodeTargetConfig(target);
    let files: BackupCloudReplicaFileItem[] = [];
    try {
      files = JSON.parse(
        replica.remoteFilesJson || '[]',
      ) as BackupCloudReplicaFileItem[];
    } catch {
      files = [];
    }

    if (target.provider === 'webdav') {
      const client = this.createWebDavClient(cfg as WebDavStorageConfig);
      if (replica.backupKind === 'server' && replica.remotePrefix) {
        for (const f of files) {
          await client.deletePath(f.remoteRelPath, false);
        }
        await client.deletePath(
          `${replica.remotePrefix}/backup.cloud-meta.json`,
          false,
        );
        await client.deletePath(replica.remotePrefix, true);
      } else {
        for (const f of files) {
          await client.deletePath(f.remoteRelPath, false);
        }
        await client.deletePath(
          `panel_backups/${replica.backupId}.cloud-meta.json`,
          false,
        );
      }
      return;
    }

    if (target.provider === 's3') {
      const client = this.createS3Client(cfg as S3StorageConfig);
      if (replica.backupKind === 'server' && replica.remotePrefix) {
        await client.deletePrefix(replica.remotePrefix);
      } else {
        for (const f of files) {
          await client.deleteKey(f.remoteRelPath);
        }
        await client.deleteKey(
          `panel_backups/${replica.backupId}.cloud-meta.json`,
        );
      }
    }
  }

  private async pruneCloudTargetRetention(
    target: BackupStorageTarget,
    backupKind: CloudBackupKind,
    sourceInstanceId: string,
  ): Promise<void> {
    if (
      !isBidirectionalProvider(target.provider) ||
      target.maxCount === null ||
      target.maxCount <= 0
    ) {
      return;
    }

    const synced = await this.replicaRepo.find({
      where: {
        targetId: target.id,
        backupKind,
        sourceInstanceId,
        status: 'synced',
      },
    });
    if (synced.length <= target.maxCount) return;

    synced.sort((a, b) => {
      const ta = new Date(a.backupCreatedAt || a.createdAt).getTime() || 0;
      const tb = new Date(b.backupCreatedAt || b.createdAt).getTime() || 0;
      return tb - ta;
    });

    const unpinned: BackupCloudReplica[] = [];
    for (const r of synced) {
      if (!(await this.isReplicaBackupPinned(r))) {
        unpinned.push(r);
      }
    }

    const pinnedCount = synced.length - unpinned.length;
    const allowedUnpinned = Math.max(0, target.maxCount - pinnedCount);
    const toPrune = unpinned.slice(allowedUnpinned);
    if (toPrune.length === 0) return;

    const prunedServerIds: string[] = [];
    for (const rep of toPrune) {
      try {
        await this.deleteRemoteReplicaArtifacts(target, rep);
        await this.replicaRepo.delete(rep.id);
        if (rep.backupKind === 'server') {
          prunedServerIds.push(rep.backupId);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log.warn(
          `Cloud retention prune failed (${target.name} / ${rep.backupId}): ${msg}`,
        );
      }
    }

    if (prunedServerIds.length > 0) {
      await this.cleanupOrphanCloudOnlyServerRecords(prunedServerIds);
    }
  }

  private async cleanupOrphanCloudOnlyServerRecords(
    backupIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(backupIds.filter(Boolean))];
    for (const id of uniqueIds) {
      const rec = await this.serverRecordRepo.findOneBy({ id });
      if (!rec || rec.hasLocalFiles !== false) continue;
      const hasBidir = await this.hasSyncedBidirectionalReplica('server', id);
      if (!hasBidir) {
        await this.serverRecordRepo.delete(id);
      }
    }
  }

  async hasSyncedBidirectionalReplica(
    backupKind: CloudBackupKind,
    backupId: string,
  ): Promise<boolean> {
    const replicas = await this.replicaRepo.find({
      where: { backupKind, backupId, status: 'synced' },
    });
    if (replicas.length === 0) return false;
    const targets = await this.targetRepo.find({
      where: { id: In(replicas.map((r) => r.targetId)) },
    });
    return targets.some((t) => isBidirectionalProvider(t.provider));
  }

  async getSyncedBidirectionalBackupIdSet(
    backupKind: CloudBackupKind,
  ): Promise<Set<string>> {
    const targets = await this.targetRepo.find();
    const bidirIds = new Set(
      targets
        .filter((t) => isBidirectionalProvider(t.provider))
        .map((t) => t.id),
    );
    if (bidirIds.size === 0) return new Set();

    const replicas = await this.replicaRepo.find({
      where: { backupKind, status: 'synced' },
    });
    const out = new Set<string>();
    for (const r of replicas) {
      if (bidirIds.has(r.targetId)) out.add(r.backupId);
    }
    return out;
  }

  async getReplicasSummaryMap(
    backupKind: CloudBackupKind,
    backupIds?: string[],
  ): Promise<Map<string, BackupCloudReplicaSummaryDto[]>> {
    const out = new Map<string, BackupCloudReplicaSummaryDto[]>();
    if (backupIds && backupIds.length === 0) return out;

    const replicas = backupIds
      ? await this.replicaRepo.find({
          where: { backupKind, backupId: In(backupIds) },
          order: { createdAt: 'ASC' },
        })
      : await this.replicaRepo.find({
          where: { backupKind },
          order: { createdAt: 'ASC' },
        });
    if (replicas.length === 0) return out;

    const targets = await this.targetRepo.find();
    const targetMap = new Map(targets.map((t) => [t.id, t]));

    for (const r of replicas) {
      const target = targetMap.get(r.targetId);
      if (!target) continue;
      const list = out.get(r.backupId) ?? [];
      list.push({
        replicaId: r.id,
        targetId: target.id,
        targetName: target.name,
        provider: target.provider,
        bidirectional: isBidirectionalProvider(target.provider),
        status: r.status,
        encrypted: Boolean(r.encrypted),
        error: r.lastError,
        syncedAt: r.syncedAt,
      });
      out.set(r.backupId, list);
    }
    return out;
  }

  async listCloudOnlyPanelBackups(
    localIds: ReadonlySet<string>,
  ): Promise<BackupEntry[]> {
    const targets = await this.targetRepo.find();
    const bidirIds = new Set(
      targets
        .filter((t) => isBidirectionalProvider(t.provider))
        .map((t) => t.id),
    );
    if (bidirIds.size === 0) return [];

    const replicas = await this.replicaRepo.find({
      where: { backupKind: 'panel', status: 'synced' },
      order: { backupCreatedAt: 'DESC' },
    });

    const seen = new Set<string>();
    const entries: BackupEntry[] = [];
    for (const r of replicas) {
      if (!bidirIds.has(r.targetId)) continue;
      if (localIds.has(r.backupId) || seen.has(r.backupId)) continue;
      seen.add(r.backupId);

      let meta: CachedPanelBackupSummary | null = null;
      if (r.backupMetaJson) {
        try {
          meta = JSON.parse(r.backupMetaJson) as CachedPanelBackupSummary;
        } catch {
          meta = null;
        }
      }
      entries.push({
        id: r.backupId,
        filename: meta?.filename || r.backupId,
        createdAt:
          meta?.createdAt || r.backupCreatedAt || r.createdAt.toISOString(),
        sizeBytes: Number(meta?.sizeBytes || 0),
        sections: Array.isArray(meta?.sections) ? meta.sections : ['database'],
        fccVersion: meta?.fccVersion || 'unknown',
        type: meta?.type || 'manual',
        pinned: Boolean(meta?.pinned),
        pinNote: meta?.pinNote || '',
      });
    }
    return entries;
  }

  private async downloadAndUnpackArtifact(
    target: BackupStorageTarget,
    file: BackupCloudReplicaFileItem,
    destPlainPath: string,
  ): Promise<void> {
    const cfg = this.decodeTargetConfig(target);
    const encPassword = this.decodeEncryptionPassword(target);
    const dlTempPath = join(
      tmpdir(),
      `fcc-cloud-dl-${randomUUID()}-${file.localFileName}`,
    );
    const verifyTempPath = `${dlTempPath}.plain`;

    try {
      if (target.provider === 'webdav') {
        await this.createWebDavClient(cfg as WebDavStorageConfig).downloadFile(
          file.remoteRelPath,
          dlTempPath,
        );
      } else if (target.provider === 's3') {
        await this.createS3Client(cfg as S3StorageConfig).downloadFile(
          file.remoteRelPath,
          dlTempPath,
        );
      } else {
        throw new BadRequestException('cloud_provider_download_unsupported');
      }

      const needsDecrypt =
        Boolean(file.encrypted) || isEncryptedFccBackupFile(dlTempPath);
      let plainFilePath = dlTempPath;
      let computedSha = '';

      if (needsDecrypt) {
        if (!encPassword) {
          throw new BadRequestException(
            'cloud_backup_decryption_password_required',
          );
        }
        const dec = await decryptFileStreamToPath(
          dlTempPath,
          verifyTempPath,
          encPassword,
        );
        plainFilePath = verifyTempPath;
        computedSha = dec.plainSha256;
      } else if (file.plainSha256) {
        computedSha = await hashFileSha256Stream(plainFilePath);
      }

      if (
        file.plainSha256 &&
        computedSha &&
        computedSha.toLowerCase() !== file.plainSha256.toLowerCase()
      ) {
        throw new BadRequestException('cloud_backup_checksum_mismatch');
      }

      mkdirSync(join(destPlainPath, '..'), { recursive: true });
      try {
        renameSync(plainFilePath, destPlainPath);
      } catch {
        copyFileSync(plainFilePath, destPlainPath);
      }
    } finally {
      safeUnlink(dlTempPath);
      safeUnlink(verifyTempPath);
    }
  }

  async ensureServerBackupLocalFiles(rec: ServerBackupRecord): Promise<void> {
    const vaultDir = resolveInstanceVaultDir(
      this.paths.saveBackupsDir,
      rec.sourceInstanceId,
    );
    const expectedNames = [
      rec.saveFileName,
      rec.configFileName,
      rec.modsFileName,
    ].filter((x): x is string => Boolean(x));

    const allPresent =
      expectedNames.length > 0 &&
      expectedNames.every((fname) => {
        const p = safeJoin(vaultDir, fname);
        return Boolean(p && existsSync(p));
      });

    if (allPresent) {
      if (rec.hasLocalFiles === false) {
        rec.hasLocalFiles = true;
        await this.serverRecordRepo.save(rec);
      }
      return;
    }

    const replicas = await this.replicaRepo.find({
      where: { backupKind: 'server', backupId: rec.id, status: 'synced' },
    });
    const targets = await this.targetRepo.find();
    const targetMap = new Map(targets.map((t) => [t.id, t]));

    const bidirCandidate = replicas.find((r) => {
      const t = targetMap.get(r.targetId);
      return Boolean(t && isBidirectionalProvider(t.provider));
    });
    if (!bidirCandidate) {
      throw new NotFoundException('backup_file_missing');
    }

    const target = targetMap.get(bidirCandidate.targetId)!;
    const files = JSON.parse(
      bidirCandidate.remoteFilesJson || '[]',
    ) as BackupCloudReplicaFileItem[];
    if (files.length === 0) {
      throw new NotFoundException('backup_file_missing');
    }

    mkdirSync(vaultDir, { recursive: true });
    for (const f of files) {
      const destPath = safeJoin(vaultDir, f.localFileName);
      if (!destPath) throw new BadRequestException('invalid_backup_filename');
      if (!existsSync(destPath)) {
        await this.downloadAndUnpackArtifact(target, f, destPath);
      }
    }

    const metaFileName = rec.metaFileName || `${rec.id}.meta.json`;
    const metaPath = safeJoin(vaultDir, metaFileName);
    if (metaPath && !existsSync(metaPath)) {
      const meta = this.buildServerMetaFromRecord(rec);
      writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
      rec.metaFileName = metaFileName;
    }

    rec.hasLocalFiles = true;
    await this.serverRecordRepo.save(rec);
  }

  async ensurePanelBackupLocalFile(backupId: string): Promise<string> {
    const cleanId = safeTrim(backupId);
    const localPath = safeJoin(this.paths.backupsDir, cleanId);
    if (!localPath) throw new BadRequestException('invalid_backup_id');
    if (existsSync(localPath)) return localPath;

    const replicas = await this.replicaRepo.find({
      where: { backupKind: 'panel', backupId: cleanId, status: 'synced' },
    });
    const targets = await this.targetRepo.find();
    const targetMap = new Map(targets.map((t) => [t.id, t]));

    const bidirCandidate = replicas.find((r) => {
      const t = targetMap.get(r.targetId);
      return Boolean(t && isBidirectionalProvider(t.provider));
    });
    if (!bidirCandidate) {
      throw new NotFoundException('backup_not_found');
    }

    const target = targetMap.get(bidirCandidate.targetId)!;
    const files = JSON.parse(
      bidirCandidate.remoteFilesJson || '[]',
    ) as BackupCloudReplicaFileItem[];
    const panelFile = files[0];
    if (!panelFile) {
      throw new NotFoundException('backup_not_found');
    }

    mkdirSync(this.paths.backupsDir, { recursive: true });
    await this.downloadAndUnpackArtifact(target, panelFile, localPath);
    return localPath;
  }

  async handleBackupDeletion(
    backupKind: CloudBackupKind,
    backupId: string,
    scope: BackupDeleteScope,
  ): Promise<{ keptBidirectionalReplicas: number }> {
    const replicas = await this.replicaRepo.find({
      where: { backupKind, backupId },
    });
    if (replicas.length === 0) {
      return { keptBidirectionalReplicas: 0 };
    }

    const targets = await this.targetRepo.find();
    const targetMap = new Map(targets.map((t) => [t.id, t]));

    if (scope === 'local_only') {
      let keptBidir = 0;
      const unsyncedIds: string[] = [];
      for (const rep of replicas) {
        if (rep.status !== 'synced') {
          unsyncedIds.push(rep.id);
          continue;
        }
        const target = targetMap.get(rep.targetId);
        if (target && isBidirectionalProvider(target.provider)) {
          keptBidir += 1;
        }
      }
      if (unsyncedIds.length > 0) {
        await this.replicaRepo.delete(unsyncedIds);
      }
      return { keptBidirectionalReplicas: keptBidir };
    }

    for (const rep of replicas) {
      const target = targetMap.get(rep.targetId);
      if (
        rep.status === 'synced' &&
        target &&
        isBidirectionalProvider(target.provider)
      ) {
        try {
          await this.deleteRemoteReplicaArtifacts(target, rep);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.log.warn(
            `Failed to delete remote replica (${target.name} / ${backupId}): ${msg}`,
          );
        }
      }
    }
    await this.replicaRepo.delete({ backupKind, backupId });
    return { keptBidirectionalReplicas: 0 };
  }

  async discoverFromTarget(
    targetId: string,
    actor?: string,
  ): Promise<CloudDiscoveryResultDto> {
    const target = await this.targetRepo.findOneBy({ id: targetId });
    if (!target) throw new NotFoundException('cloud_storage_not_found');
    if (!isBidirectionalProvider(target.provider)) {
      throw new BadRequestException('cloud_discovery_not_supported');
    }

    const cfg = this.decodeTargetConfig(target);
    const metaPaths =
      target.provider === 'webdav'
        ? await this.createWebDavClient(
            cfg as WebDavStorageConfig,
          ).listCloudMetaPaths()
        : await this.createS3Client(cfg as S3StorageConfig).listCloudMetaKeys();

    let importedServerBackups = 0;
    let importedPanelBackups = 0;
    let linkedExistingBackups = 0;

    for (const relMetaPath of metaPaths) {
      try {
        const rawText =
          target.provider === 'webdav'
            ? await this.createWebDavClient(
                cfg as WebDavStorageConfig,
              ).downloadText(relMetaPath)
            : await this.createS3Client(cfg as S3StorageConfig).downloadText(
                relMetaPath,
              );
        const parsed = JSON.parse(rawText) as { schema?: string };

        if (parsed?.schema === 'fcc_cloud_server_backup_v1') {
          const manifest = parsed as CloudServerBackupManifest;
          const meta = manifest.meta;
          if (!meta?.id || !Array.isArray(manifest.files)) continue;

          let rec = await this.serverRecordRepo.findOneBy({ id: meta.id });
          if (!rec) {
            rec = this.serverRecordRepo.create({
              id: meta.id,
              sourceInstanceId: meta.sourceInstanceId,
              sourceServerName: meta.sourceServerName || meta.sourceInstanceId,
              policyId: meta.policyId ?? null,
              triggerType: meta.triggerType || 'manual',
              displayName: meta.displayName || meta.id,
              sections: Array.isArray(meta.sections) ? meta.sections : [],
              originalSaveName: meta.originalSaveName ?? null,
              saveFileName: meta.saveFileName ?? null,
              configFileName: meta.configFileName ?? null,
              modsFileName: meta.modsFileName ?? null,
              metaFileName: `${meta.id}.meta.json`,
              saveSizeBytes: Number(meta.saveSizeBytes || 0),
              configSizeBytes: Number(meta.configSizeBytes || 0),
              modsSizeBytes: Number(meta.modsSizeBytes || 0),
              totalSizeBytes: Number(meta.totalSizeBytes || 0),
              saveSha256: meta.saveSha256 ?? null,
              configSha256: meta.configSha256 ?? null,
              modsSha256: meta.modsSha256 ?? null,
              sourceSaveMtimeMs: meta.sourceSaveMtimeMs ?? null,
              pinned: Boolean(meta.pinned),
              pinNote: safeStr(meta.pinNote),
              factorioVersion: meta.factorioVersion ?? null,
              baseMod: meta.baseMod ?? null,
              modsCount: Number(meta.modsCount || 0),
              modsSummaryJson: JSON.stringify(meta.modsSummary ?? []),
              hasLocalFiles: false,
              createdAt: meta.createdAt ? new Date(meta.createdAt) : new Date(),
            });
            await this.serverRecordRepo.save(rec);
            importedServerBackups += 1;
          } else {
            linkedExistingBackups += 1;
          }

          const remotePrefix = relMetaPath.replace(
            /\/backup\.cloud-meta\.json$/,
            '',
          );
          const existingReplica = await this.replicaRepo.findOneBy({
            backupKind: 'server',
            backupId: meta.id,
            targetId: target.id,
          });
          if (existingReplica) {
            existingReplica.status = 'synced';
            existingReplica.encrypted = Boolean(manifest.encrypted);
            existingReplica.remotePrefix = remotePrefix;
            existingReplica.remoteFilesJson = JSON.stringify(manifest.files);
            existingReplica.backupMetaJson = JSON.stringify(meta);
            existingReplica.lastError = null;
            existingReplica.syncedAt =
              manifest.uploadedAt || new Date().toISOString();
            existingReplica.backupCreatedAt = meta.createdAt;
            await this.replicaRepo.save(existingReplica);
          } else {
            await this.replicaRepo.save(
              this.replicaRepo.create({
                id: randomUUID(),
                backupKind: 'server',
                backupId: meta.id,
                sourceInstanceId: meta.sourceInstanceId,
                targetId: target.id,
                status: 'synced',
                encrypted: Boolean(manifest.encrypted),
                remotePrefix,
                remoteFilesJson: JSON.stringify(manifest.files),
                backupMetaJson: JSON.stringify(meta),
                lastError: null,
                attempts: 1,
                syncedAt: manifest.uploadedAt || new Date().toISOString(),
                backupCreatedAt: meta.createdAt,
              }),
            );
          }
        } else if (parsed?.schema === 'fcc_cloud_panel_backup_v1') {
          const manifest = parsed as CloudPanelBackupManifest;
          if (!manifest.backupId || !manifest.file) continue;

          const localExists = Boolean(
            safeJoin(this.paths.backupsDir, manifest.backupId) &&
            existsSync(join(this.paths.backupsDir, manifest.backupId)),
          );
          const existingReplica = await this.replicaRepo.findOneBy({
            backupKind: 'panel',
            backupId: manifest.backupId,
            targetId: target.id,
          });

          const summary: CachedPanelBackupSummary = {
            id: manifest.backupId,
            filename: manifest.filename || manifest.backupId,
            createdAt: manifest.createdAt,
            sizeBytes: Number(manifest.sizeBytes || 0),
            sections: Array.isArray(manifest.sections)
              ? manifest.sections
              : ['database'],
            fccVersion: manifest.fccVersion || 'unknown',
            type: manifest.type || 'manual',
            pinned: Boolean(manifest.pinned),
            pinNote: safeStr(manifest.pinNote),
          };

          if (existingReplica) {
            existingReplica.status = 'synced';
            existingReplica.encrypted = Boolean(manifest.encrypted);
            existingReplica.remotePrefix = 'panel_backups';
            existingReplica.remoteFilesJson = JSON.stringify([manifest.file]);
            existingReplica.backupMetaJson = JSON.stringify(summary);
            existingReplica.lastError = null;
            existingReplica.syncedAt =
              manifest.uploadedAt || new Date().toISOString();
            existingReplica.backupCreatedAt = manifest.createdAt;
            await this.replicaRepo.save(existingReplica);
            linkedExistingBackups += 1;
          } else {
            await this.replicaRepo.save(
              this.replicaRepo.create({
                id: randomUUID(),
                backupKind: 'panel',
                backupId: manifest.backupId,
                sourceInstanceId: 'panel',
                targetId: target.id,
                status: 'synced',
                encrypted: Boolean(manifest.encrypted),
                remotePrefix: 'panel_backups',
                remoteFilesJson: JSON.stringify([manifest.file]),
                backupMetaJson: JSON.stringify(summary),
                lastError: null,
                attempts: 1,
                syncedAt: manifest.uploadedAt || new Date().toISOString(),
                backupCreatedAt: manifest.createdAt,
              }),
            );
            if (localExists) linkedExistingBackups += 1;
            else importedPanelBackups += 1;
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log.warn(`Skipped invalid cloud manifest ${relMetaPath}: ${msg}`);
      }
    }

    this.auditLog.record({
      event_kind: 'cloud_backup_discover',
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        target_id: target.id,
        target_name: target.name,
        imported_server: importedServerBackups,
        imported_panel: importedPanelBackups,
        linked_existing: linkedExistingBackups,
      },
    });

    return {
      ok: true,
      targetId: target.id,
      importedServerBackups,
      importedPanelBackups,
      linkedExistingBackups,
    };
  }
}
