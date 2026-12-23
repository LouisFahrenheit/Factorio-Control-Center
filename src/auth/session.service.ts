import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import { SessionUser } from '../common/types';
import { UsersService } from './users.service';
import { UserSession } from './user-session.entity';

interface SessionRecord extends SessionUser {
  exp: number;
  selectedInstanceId?: string;
  passwordHash?: string;
  createdAtMs: number;
}

@Injectable()
export class SessionService implements OnModuleInit, OnModuleDestroy {
  static readonly MAX_SESSIONS_PER_USER = 20;
  static readonly SESSION_TTL_SEC = 7 * 24 * 3600;

  private sessionsMap?: Map<string, SessionRecord>;
  private pendingDeletedSet?: Set<string>;
  private revokedCutoffsMap?: Map<
    string,
    { cutoffMs: number; exceptHash: string | null }
  >;
  private cleanupTimer?: NodeJS.Timeout;
  private revokeListenersSet?: Set<(token: string) => void>;

  constructor(
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
    @Optional()
    @InjectRepository(UserSession)
    private readonly sessionRepo?: Repository<UserSession>,
  ) {}

  private get sessions(): Map<string, SessionRecord> {
    if (!this.sessionsMap) {
      this.sessionsMap = new Map<string, SessionRecord>();
    }
    return this.sessionsMap;
  }

  private get pendingDeletedHashes(): Set<string> {
    if (!this.pendingDeletedSet) {
      this.pendingDeletedSet = new Set<string>();
    }
    return this.pendingDeletedSet;
  }

  private get revokedUserCutoffs(): Map<
    string,
    { cutoffMs: number; exceptHash: string | null }
  > {
    if (!this.revokedCutoffsMap) {
      this.revokedCutoffsMap = new Map();
    }
    return this.revokedCutoffsMap;
  }

  private get revokeListeners(): Set<(token: string) => void> {
    if (!this.revokeListenersSet) {
      this.revokeListenersSet = new Set<(token: string) => void>();
    }
    return this.revokeListenersSet;
  }

  async onModuleInit(): Promise<void> {
    const HOUR_MS = 60 * 60 * 1000;
    this.cleanupTimer = setInterval(() => this.purgeExpired(), HOUR_MS);
    this.cleanupTimer.unref();
    await this.purgeExpiredInRepo();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  /** Subscribe to session removals (logout, revoke, expiry). Returns an unsubscribe fn. */
  onTokenRevoked(listener: (token: string) => void): () => void {
    this.revokeListeners.add(listener);
    return () => this.revokeListeners.delete(listener);
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  private async persistToRepo(
    tokenHash: string,
    record: SessionRecord,
  ): Promise<void> {
    if (!this.sessionRepo) return;
    try {
      await this.sessionRepo.save({
        tokenHash,
        username: record.username,
        exp: record.exp,
        selectedInstanceId: record.selectedInstanceId ?? null,
        passwordHash: record.passwordHash ?? null,
      });
    } catch {
      /* in-memory session remains operational if SQLite is temporarily busy */
    }
  }

  private deleteFromRepo(tokenHash: string): void {
    if (!this.sessionRepo) return;
    this.pendingDeletedHashes.add(tokenHash);
    void this.sessionRepo
      .delete({ tokenHash })
      .catch(() => undefined)
      .finally(() => {
        this.pendingDeletedHashes.delete(tokenHash);
      });
  }

  private async purgeExpiredInRepo(): Promise<void> {
    if (!this.sessionRepo) return;
    try {
      await this.sessionRepo.delete({ exp: LessThan(Date.now() / 1000) });
    } catch {
      /* ignore */
    }
  }

  private enforceInMemoryUserCap(username: string): void {
    const needle = username.trim().toLowerCase();
    if (!needle) return;
    const entries: Array<[string, SessionRecord]> = [];
    for (const [tok, rec] of this.sessions) {
      if (rec.username.trim().toLowerCase() === needle) {
        entries.push([tok, rec]);
      }
    }
    if (entries.length <= SessionService.MAX_SESSIONS_PER_USER) return;
    entries.sort((a, b) => a[1].exp - b[1].exp);
    const excess = entries.length - SessionService.MAX_SESSIONS_PER_USER;
    for (let i = 0; i < excess; i++) {
      this.dropSession(entries[i][0]);
    }
  }

  private async enforceRepoUserCap(username: string): Promise<void> {
    if (!this.sessionRepo) return;
    const needle = username.trim().toLowerCase();
    if (!needle) return;
    try {
      const rows = await this.sessionRepo
        .createQueryBuilder('s')
        .where('LOWER(s.username) = :needle', { needle })
        .orderBy('s.exp', 'DESC')
        .getMany();
      if (rows.length <= SessionService.MAX_SESSIONS_PER_USER) return;
      const staleHashes = rows
        .slice(SessionService.MAX_SESSIONS_PER_USER)
        .map((r) => r.tokenHash);
      if (staleHashes.length > 0) {
        await this.sessionRepo
          .createQueryBuilder()
          .delete()
          .from(UserSession)
          .where('tokenHash IN (:...hashes)', { hashes: staleHashes })
          .execute();
      }
    } catch {
      /* ignore */
    }
  }

  private dropSession(token: string): void {
    const tokenHash = this.hashToken(token);
    const existed = this.sessions.delete(token);
    this.deleteFromRepo(tokenHash);
    if (!existed) return;
    for (const listener of this.revokeListeners) {
      try {
        listener(token);
      } catch {
        /* listeners must not break session handling */
      }
    }
  }

  purgeExpired(): void {
    const now = Date.now() / 1000;
    for (const [token, s] of this.sessions) {
      if (s.exp < now) this.dropSession(token);
    }
    void this.purgeExpiredInRepo();
  }

  createToken(user: SessionUser, passwordHash?: string): string {
    const token = randomBytes(36).toString('base64url');
    const record: SessionRecord = {
      ...user,
      exp: Date.now() / 1000 + SessionService.SESSION_TTL_SEC,
      passwordHash,
      createdAtMs: Date.now(),
    };
    this.sessions.set(token, record);
    this.enforceInMemoryUserCap(user.username);
    const tokenHash = this.hashToken(token);
    void this.persistToRepo(tokenHash, record).then(() =>
      this.enforceRepoUserCap(user.username),
    );
    return token;
  }

  async createSession(username: string, _ip?: string): Promise<string> {
    const record = await this.users.findUser(username);
    if (!record || !record.enabled) throw new Error('invalid_credentials');
    const role = this.users.normalizeRole(record.role);
    const tabs = this.users.cleanTabs(record.tabs, role);
    let instance_ids = Array.isArray(record.instanceIds)
      ? [...record.instanceIds]
      : [];
    if (role === 'administrator') instance_ids = ['*'];

    const user: SessionUser = {
      username: record.username,
      role,
      tabs,
      instance_ids,
      enabled: true,
      twoFactorEnabled: !!record.twoFactorEnabled,
    };
    const token = randomBytes(36).toString('base64url');
    const sessionRecord: SessionRecord = {
      ...user,
      exp: Date.now() / 1000 + SessionService.SESSION_TTL_SEC,
      passwordHash: record.passwordHash,
      createdAtMs: Date.now(),
    };
    this.sessions.set(token, sessionRecord);
    this.enforceInMemoryUserCap(user.username);
    const tokenHash = this.hashToken(token);
    await this.persistToRepo(tokenHash, sessionRecord);
    await this.enforceRepoUserCap(user.username);
    return token;
  }

  private async hydrateFromRepo(token: string): Promise<SessionRecord | null> {
    if (!this.sessionRepo) return null;
    const tokenHash = this.hashToken(token);
    if (this.pendingDeletedHashes.has(tokenHash)) return null;
    try {
      const row = await this.sessionRepo.findOne({ where: { tokenHash } });
      if (!row) return null;
      const nowSec = Date.now() / 1000;
      if (row.exp < nowSec) {
        this.deleteFromRepo(tokenHash);
        return null;
      }
      const needle = row.username.trim().toLowerCase();
      const cutoff = this.revokedUserCutoffs.get(needle);
      const rowCreatedMs =
        row.createdAt instanceof Date ? row.createdAt.getTime() : 0;
      if (
        cutoff &&
        cutoff.exceptHash !== tokenHash &&
        rowCreatedMs <= cutoff.cutoffMs
      ) {
        this.deleteFromRepo(tokenHash);
        return null;
      }
      const hydrated: SessionRecord = {
        username: row.username,
        role: 'moderator',
        tabs: [],
        instance_ids: [],
        enabled: true,
        exp: row.exp,
        selectedInstanceId: row.selectedInstanceId ?? undefined,
        passwordHash: row.passwordHash ?? undefined,
        createdAtMs: rowCreatedMs || Date.now(),
      };
      this.sessions.set(token, hydrated);
      return hydrated;
    } catch {
      return null;
    }
  }

  async resolve(token: string): Promise<SessionUser | null> {
    if (!token) return null;
    let s = this.sessions.get(token);
    if (!s) {
      s = (await this.hydrateFromRepo(token)) ?? undefined;
    }
    if (!s) return null;
    if (s.exp < Date.now() / 1000) {
      this.dropSession(token);
      return null;
    }

    const record = await this.users.findUser(s.username);
    if (!record || record.enabled === false) {
      this.dropSession(token);
      return null;
    }

    // Invalidate session if user's password was changed
    if (
      s.passwordHash &&
      record.passwordHash &&
      s.passwordHash !== record.passwordHash
    ) {
      this.dropSession(token);
      return null;
    }

    const role = this.users.normalizeRole(record.role);
    const tabs = this.users.cleanTabs(record.tabs, role);
    let instance_ids = Array.isArray(record.instanceIds)
      ? [...record.instanceIds]
      : [];
    if (role === 'administrator') instance_ids = ['*'];

    s.role = role;
    s.tabs = tabs;
    s.instance_ids = instance_ids;
    s.enabled = true;
    s.twoFactorEnabled = !!record.twoFactorEnabled;

    return {
      username: record.username,
      role,
      tabs,
      instance_ids,
      enabled: true,
      twoFactorEnabled: !!record.twoFactorEnabled,
    };
  }

  logout(token: string): void {
    this.dropSession(token);
  }

  /**
   * Revoke all active sessions for a user (e.g. on password change, deletion, disable).
   * Optionally keeps a specific session active (e.g. current actor changing their own password).
   */
  revokeAllForUser(username: string, exceptToken?: string): number {
    const needle = (username || '').trim().toLowerCase();
    if (!needle) return 0;
    const exceptHash = exceptToken ? this.hashToken(exceptToken) : null;
    this.revokedUserCutoffs.set(needle, {
      cutoffMs: Date.now(),
      exceptHash,
    });

    let count = 0;
    for (const [token, s] of this.sessions) {
      if (s.username.trim().toLowerCase() === needle) {
        if (exceptToken && token === exceptToken) continue;
        this.dropSession(token);
        count++;
      }
    }

    if (this.sessionRepo) {
      const qb = this.sessionRepo
        .createQueryBuilder()
        .delete()
        .from(UserSession)
        .where('LOWER(username) = :needle', { needle });
      if (exceptHash) {
        qb.andWhere('tokenHash != :exceptHash', { exceptHash });
      }
      void qb.execute().catch(() => undefined);
    }

    return count;
  }

  /**
   * Update the stored passwordHash for a specific session token
   * so it doesn't get invalidated when the user changes their own password.
   */
  updateSessionPasswordHash(token: string, newPasswordHash: string): boolean {
    const s = this.sessions.get(token);
    if (!s) return false;
    s.passwordHash = newPasswordHash;
    if (this.sessionRepo) {
      const tokenHash = this.hashToken(token);
      void this.sessionRepo
        .update({ tokenHash }, { passwordHash: newPasswordHash })
        .catch(() => undefined);
    }
    return true;
  }

  getActiveSessionsCount(username?: string): number {
    if (!username) return this.sessions.size;
    const needle = username.trim().toLowerCase();
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.username.trim().toLowerCase() === needle) count++;
    }
    return count;
  }

  getSelectedInstanceId(token: string): string {
    const s = this.sessions.get(token);
    if (!s || s.exp < Date.now() / 1000) return '';
    return String(s.selectedInstanceId || '').trim();
  }

  setSelectedInstanceId(token: string, instanceId: string): boolean {
    const s = this.sessions.get(token);
    if (!s || s.exp < Date.now() / 1000) return false;
    const trimmed = String(instanceId || '').trim();
    s.selectedInstanceId = trimmed;
    if (this.sessionRepo) {
      const tokenHash = this.hashToken(token);
      void this.sessionRepo
        .update({ tokenHash }, { selectedInstanceId: trimmed || null })
        .catch(() => undefined);
    }
    return true;
  }
}
