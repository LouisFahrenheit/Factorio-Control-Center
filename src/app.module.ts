import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join, resolve } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';

// Entities
import { User } from './auth/user.entity';
import { UserSession } from './auth/user-session.entity';
import { SystemPreference } from './config/system-preference.entity';
import { GameInstance } from './instances/game-instance.entity';
import { MaintenanceSchedule } from './maintenance/maintenance-schedule.entity';
import { ServerBackupPolicy } from './server-backup/server-backup-policy.entity';
import { ServerBackupRecord } from './server-backup/server-backup-record.entity';
import { BackupStorageTarget } from './cloud-backup/backup-storage-target.entity';
import { BackupCloudReplica } from './cloud-backup/backup-cloud-replica.entity';

import { trimPath } from './common/trim.util';
import { FileSystemController } from './api/controllers/filesystem.controller';
import { LogsController } from './api/controllers/logs.controller';
import { InstancesController } from './api/controllers/instances.controller';
import { ConfigController } from './api/controllers/config.controller';
import { ServerOpsController } from './api/controllers/server-ops.controller';
import { SavesController } from './api/controllers/saves.controller';
import { MapGenController } from './api/controllers/map-gen.controller';
import { ModsController } from './api/controllers/mods.controller';
import { PlayersController } from './api/controllers/players.controller';
import { MaintenanceController } from './api/controllers/maintenance.controller';
import { SystemController } from './api/controllers/system.controller';
import { GlobalChatController } from './api/controllers/global-chat.controller';
import { ApiBridgeService } from './api/api-bridge.service';
import { InstanceContextInterceptor } from './api/instance-context.interceptor';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AdminGuard } from './auth/admin.guard';
import { SessionService } from './auth/session.service';
import { UsersService } from './auth/users.service';
import { TwoFactorService } from './auth/two-factor.service';
import { AuthRateLimiterService } from './auth/auth-rate-limiter.service';
import { FccConfigService } from './config/fcc-config.service';
import { PathsService } from './config/paths.service';
import { InstancesService } from './instances/instances.service';
import { InstanceSummaryService } from './instances/instance-summary.service';
import { InstanceBootstrapService } from './instances/instance-bootstrap.service';
import { InstanceAutostartService } from './instances/instance-autostart.service';
import { LocaleService } from './locale/locale.service';
import { MaintenanceService } from './maintenance/maintenance.service';
import { AuditLogService } from './maintenance/audit-log.service';
import { DispatchService } from './ops/dispatch.service';
import { RconService } from './ops/rcon.service';
import { RuntimeService } from './ops/runtime.service';
import { SaveInspectService } from './ops/save-inspect/save-inspect.service';
import { ModPortalService } from './ops/mod-portal/mod-portal.service';
import { ServerOpsService } from './ops/server/server-ops.service';
import { MapGenOpsService } from './ops/map-gen/map-gen-ops.service';
import { SavesOpsService } from './ops/saves/saves-ops.service';
import { FilesOpsService } from './ops/files/files-ops.service';
import { ModSettingsSchemaService } from './ops/files/mod-settings-schema.service';
import { PlayersOpsService } from './ops/players/players-ops.service';
import { ModsOpsService } from './ops/mods/mods-ops.service';
import { ModsJobService } from './ops/mods/mods-job.service';
import { ModPlanService } from './ops/mods/mod-plan.service';
import { ModsRollbackService } from './ops/mods/mods-rollback.service';
import { ModpacksOpsService } from './ops/modpacks/modpacks-ops.service';
import { MapPresetsOpsService } from './ops/map-presets/map-presets-ops.service';
import { FactorioUpdateService } from './ops/factorio-update/factorio-update.service';
import { GlobalChatService } from './ops/global-chat/global-chat.service';
import { ProgramOpsService } from './ops/program/program-ops.service';
import { CommandsCatalogService } from './ops/commands-catalog.service';
import { InstancePropagateService } from './ops/instance-propagate.service';
import { InstanceHistoryService } from './ops/instance-history.service';
import { PagesController } from './pages/pages.controller';
import { FallbackController } from './pages/fallback.controller';
import { LogRotationService } from './logging/log-rotation.service';
import { WebPanelLogService } from './logging/web-panel-log.service';
import { WebPanelEventLogService } from './logging/web-panel-event-log.service';
import { PanelStartupLogService } from './logging/panel-startup-log.service';
import { WebPanelListenerService } from './http/web-panel-listener.service';
import { FirewallService } from './ops/firewall/firewall.service';
import { UdpPortCheckService } from './ops/firewall/udp-port-check.service';
import { PanelUpdateService } from './ops/panel-update/panel-update.service';
import { EventsGateway } from './ws/events.gateway';
import { BackupModule } from './backup/backup.module';
import { BackupController } from './backup/backup.controller';
import { ServerBackupService } from './server-backup/server-backup.service';
import { ServerBackupSchedulerService } from './server-backup/server-backup-scheduler.service';
import { ServerBackupController } from './server-backup/server-backup.controller';
import { CloudBackupService } from './cloud-backup/cloud-backup.service';
import { CloudBackupController } from './cloud-backup/cloud-backup.controller';
import { NotificationsService } from './notifications/notifications.service';
import { TelegramService } from './notifications/telegram.service';
import { WebhookService } from './notifications/webhook.service';

// Metrics
import { InstanceRawMetric } from './metrics/entities/instance-raw-metric.entity';
import { InstanceHourlyMetric } from './metrics/entities/instance-hourly-metric.entity';
import { MetricsCollectorService } from './metrics/metrics-collector.service';
import { MetricsController } from './metrics/metrics.controller';

const fccRoot = resolve(trimPath(process.env.FCC_ROOT_DIR) || process.cwd());
const publicAssets = join(fccRoot, 'public', 'assets');
const reactAssets = join(fccRoot, 'client', 'dist', 'vite-assets');
const clientDist = join(fccRoot, 'client', 'dist');

// Ensure data/db directory exists
const dataDir = resolve(
  trimPath(process.env.FCC_DATA_DIR) || join(fccRoot, 'data'),
);
const dbDir = join(dataDir, 'db');
if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true });

interface SqliteDatabaseConnection {
  pragma: (sql: string, options?: { simple?: boolean }) => unknown;
}

const applyDatabasePatches = (sqlite: SqliteDatabaseConnection): void => {
  const userVersion = Number(
    sqlite.pragma('user_version', { simple: true }) ?? 0,
  );
  if (userVersion === 0) {
    sqlite.pragma('user_version = 1');
  }
};

const configureSqlitePragmas = (db: unknown): void => {
  const sqlite = db as SqliteDatabaseConnection;
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  applyDatabasePatches(sqlite);
};

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: join(fccRoot, '.env'),
    }),
    BackupModule,
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: join(dbDir, 'fcc_database.sqlite'),
      entities: [
        User,
        UserSession,
        SystemPreference,
        GameInstance,
        MaintenanceSchedule,
        ServerBackupPolicy,
        ServerBackupRecord,
        BackupStorageTarget,
        BackupCloudReplica,
      ],
      synchronize: true, // Auto-create tables (good for this use-case, but use migrations in prod ideally)
      enableWAL: true,
      timeout: 5000,
      prepareDatabase: configureSqlitePragmas,
    }),
    TypeOrmModule.forRoot({
      name: 'metricsConnection',
      type: 'better-sqlite3',
      database: join(dbDir, 'fcc_metrics.sqlite'),
      entities: [InstanceRawMetric, InstanceHourlyMetric],
      synchronize: true,
      enableWAL: true,
      timeout: 5000,
      prepareDatabase: configureSqlitePragmas,
    }),
    TypeOrmModule.forFeature([
      User,
      UserSession,
      SystemPreference,
      GameInstance,
      MaintenanceSchedule,
      ServerBackupPolicy,
      ServerBackupRecord,
      BackupStorageTarget,
      BackupCloudReplica,
    ]),
    TypeOrmModule.forFeature(
      [InstanceRawMetric, InstanceHourlyMetric],
      'metricsConnection',
    ),
    // Static images (icons, server-list, …) at /assets/*
    ServeStaticModule.forRoot({
      rootPath: publicAssets,
      serveRoot: '/assets',
    }),
    // Vite build chunks at /vite-assets/* (when client is built)
    ServeStaticModule.forRoot({
      rootPath: reactAssets,
      serveRoot: '/vite-assets',
      serveStaticOptions: { fallthrough: true },
    }),
    // PWA icons, favicon, web manifest, and other Vite public/ assets at /*
    ServeStaticModule.forRoot({
      rootPath: clientDist,
      serveRoot: '/',
      serveStaticOptions: {
        index: false,
        fallthrough: true,
        setHeaders(
          res: { setHeader(name: string, value: string): void },
          filePath: string,
        ) {
          if (filePath.endsWith('site.webmanifest')) {
            res.setHeader(
              'Content-Type',
              'application/manifest+json; charset=UTF-8',
            );
          }
        },
      },
    }),
  ],
  controllers: [
    PagesController,
    SystemController,
    FileSystemController,
    LogsController,
    InstancesController,
    ConfigController,
    ServerOpsController,
    SavesController,
    MapGenController,
    ModsController,
    PlayersController,
    MaintenanceController,
    AuthController,
    FallbackController,
    MetricsController,
    BackupController,
    ServerBackupController,
    CloudBackupController,
    GlobalChatController,
  ],
  providers: [
    PathsService,
    FccConfigService,
    SessionService,
    UsersService,
    TwoFactorService,
    AuthRateLimiterService,
    InstancesService,
    InstanceSummaryService,
    InstanceBootstrapService,
    InstanceAutostartService,
    LocaleService,
    RconService,
    RuntimeService,
    DispatchService,
    ApiBridgeService,
    MaintenanceService,
    AuditLogService,
    SaveInspectService,
    ModPortalService,
    FirewallService,
    UdpPortCheckService,
    PanelUpdateService,
    ServerOpsService,
    MapGenOpsService,
    SavesOpsService,
    FilesOpsService,
    ModSettingsSchemaService,
    PlayersOpsService,
    ModsOpsService,
    ModPlanService,
    ModsJobService,
    ModsRollbackService,
    ModpacksOpsService,
    MapPresetsOpsService,
    FactorioUpdateService,
    CommandsCatalogService,
    GlobalChatService,
    ProgramOpsService,
    InstancePropagateService,
    InstanceHistoryService,
    LogRotationService,
    WebPanelLogService,
    WebPanelEventLogService,
    PanelStartupLogService,
    WebPanelListenerService,
    AuthGuard,
    AdminGuard,
    EventsGateway,
    MetricsCollectorService,
    TelegramService,
    WebhookService,
    NotificationsService,
    ServerBackupService,
    ServerBackupSchedulerService,
    CloudBackupService,
    {
      provide: APP_INTERCEPTOR,
      useClass: InstanceContextInterceptor,
    },
  ],
})
export class AppModule {}
