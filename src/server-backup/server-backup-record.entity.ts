import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';
import type {
  ServerBackupSection,
  ServerBackupTriggerType,
} from './server-backup.types';

@Entity('server_backup_records')
export class ServerBackupRecord {
  @PrimaryColumn('uuid')
  id: string;

  @Index()
  @Column()
  sourceInstanceId: string;

  @Column()
  sourceServerName: string;

  @Index()
  @Column({ type: 'text', nullable: true, default: null })
  policyId: string | null;

  @Column({ type: 'text', default: 'manual' })
  triggerType: ServerBackupTriggerType;

  @Column()
  displayName: string;

  @Column('simple-json')
  sections: ServerBackupSection[];

  @Column({ type: 'text', nullable: true, default: null })
  originalSaveName: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  saveFileName: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  configFileName: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  modsFileName: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  metaFileName: string | null;

  @Column({ type: 'integer', default: 0 })
  saveSizeBytes: number;

  @Column({ type: 'integer', default: 0 })
  configSizeBytes: number;

  @Column({ type: 'integer', default: 0 })
  modsSizeBytes: number;

  @Column({ type: 'integer', default: 0 })
  totalSizeBytes: number;

  @Index()
  @Column({ type: 'text', nullable: true, default: null })
  saveSha256: string | null;

  @Index()
  @Column({ type: 'text', nullable: true, default: null })
  configSha256: string | null;

  @Index()
  @Column({ type: 'text', nullable: true, default: null })
  modsSha256: string | null;

  @Column({ type: 'float', nullable: true, default: null })
  sourceSaveMtimeMs: number | null;

  @Index()
  @Column({ default: false })
  pinned: boolean;

  @Column({ default: '' })
  pinNote: string;

  @Column({ type: 'text', nullable: true, default: null })
  factorioVersion: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  baseMod: string | null;

  @Column({ type: 'integer', default: 0 })
  modsCount: number;

  @Column({ type: 'text', nullable: true, default: null })
  modsSummaryJson: string | null;

  @Column({ default: true })
  hasLocalFiles: boolean;

  @Index()
  @CreateDateColumn()
  createdAt: Date;
}
