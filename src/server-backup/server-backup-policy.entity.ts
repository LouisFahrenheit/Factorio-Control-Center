import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ModBackupMode,
  ServerBackupOwnerScope,
  ServerBackupScheduleType,
  ServerBackupTargetMode,
  SourceSaveMode,
} from './server-backup.types';

@Entity('server_backup_policies')
export class ServerBackupPolicy {
  @PrimaryColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ default: true })
  enabled: boolean;

  @Column({ type: 'text', default: 'global_admin' })
  ownerScope: ServerBackupOwnerScope;

  @Column({ default: '' })
  createdByUsername: string;

  @Column({ type: 'text', default: 'all' })
  targetMode: ServerBackupTargetMode;

  @Column('simple-json')
  instanceIds: string[];

  @Column('simple-json')
  excludeInstanceIds: string[];

  @Column({ default: true })
  includeSave: boolean;

  @Column({ default: true })
  includeModConfig: boolean;

  @Column({ type: 'text', default: 'config_only' })
  modBackupMode: ModBackupMode;

  @Column({ default: true })
  includeServerConfig: boolean;

  @Column({ default: false })
  panelIncludeMetrics: boolean;

  @Column({ default: false })
  panelIncludeLogs: boolean;

  @Column({ type: 'text', default: 'interval' })
  scheduleType: ServerBackupScheduleType;

  @Column({ type: 'integer', default: 60 })
  intervalMinutes: number;

  @Column({ default: '04:00' })
  timeHhmm: string;

  @Column('simple-json')
  weekdays: number[];

  @Column({ type: 'text', nullable: true, default: null })
  timezone: string | null;

  @Column({ default: true })
  triggerOnServerStop: boolean;

  @Column({ default: true })
  triggerBeforeMaintenance: boolean;

  @Column({ default: false })
  onlyWhenRunning: boolean;

  @Column({ type: 'text', default: 'active_or_latest' })
  sourceSaveMode: SourceSaveMode;

  @Column({ default: true })
  skipIfUnchanged: boolean;

  @Column({ default: true })
  snapshotConfigsWhenSaveUnchanged: boolean;

  @Column({ type: 'integer', default: 15 })
  maxCountPerServer: number;

  @Column({ type: 'integer', nullable: true, default: null })
  maxAgeDays: number | null;

  @Column({ type: 'integer', nullable: true, default: null })
  maxTotalSizeMbPerServer: number | null;

  @Column({ type: 'simple-json', nullable: true, default: null })
  storageTargetIds: string[] | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastRunAt: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  nextRunAt: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastSummaryJson: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastFireKey: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
