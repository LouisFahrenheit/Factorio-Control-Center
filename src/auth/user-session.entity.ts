import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('user_sessions')
export class UserSession {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  tokenHash: string;

  @Index()
  @Column({ type: 'varchar', length: 120 })
  username: string;

  @Column({ type: 'float' })
  exp: number;

  @Column({ type: 'varchar', nullable: true })
  selectedInstanceId: string | null;

  @Column({ type: 'varchar', nullable: true })
  passwordHash: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
