import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { BackupStorageProviderType } from './cloud-backup.types';

@Entity('backup_storage_targets')
export class BackupStorageTarget {
  @PrimaryColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ type: 'text' })
  provider: BackupStorageProviderType;

  @Column({ default: true })
  enabled: boolean;

  @Column({ type: 'integer', nullable: true, default: 20 })
  maxCount: number | null;

  @Column({ type: 'text', default: '' })
  configEncrypted: string;

  @Column({ type: 'text', default: '' })
  encryptionPasswordEncrypted: string;

  @Column({ type: 'text', nullable: true, default: null })
  lastTestAt: string | null;

  @Column({ type: 'boolean', nullable: true, default: null })
  lastTestOk: boolean | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastTestError: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
