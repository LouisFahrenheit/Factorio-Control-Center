import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import type { CloudBackupKind, CloudReplicaStatus } from './cloud-backup.types';

@Entity('backup_cloud_replicas')
@Index(['backupKind', 'backupId', 'targetId'], { unique: true })
export class BackupCloudReplica {
  @PrimaryColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'text' })
  backupKind: CloudBackupKind;

  @Index()
  @Column()
  backupId: string;

  @Index()
  @Column()
  sourceInstanceId: string;

  @Index()
  @Column()
  targetId: string;

  @Index()
  @Column({ type: 'text', default: 'pending' })
  status: CloudReplicaStatus;

  @Column({ default: false })
  encrypted: boolean;

  @Column({ type: 'text', default: '' })
  remotePrefix: string;

  @Column({ type: 'text', default: '[]' })
  remoteFilesJson: string;

  @Column({ type: 'text', nullable: true, default: null })
  backupMetaJson: string | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastError: string | null;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ type: 'text', nullable: true, default: null })
  syncedAt: string | null;

  @Index()
  @Column({ type: 'text', default: '' })
  backupCreatedAt: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
