import type { Repository } from 'typeorm';
import { SessionService } from './session.service';
import { UsersService } from './users.service';
import { SessionUser } from '../common/types';
import type { User, UserRole } from './user.entity';
import type { UserSession } from './user-session.entity';

describe('SessionService', () => {
  let sessionService: SessionService;
  let mockUsersService: Partial<UsersService>;
  let mockUserRecord: User;

  beforeEach(() => {
    mockUserRecord = {
      id: 'uuid-1',
      username: 'testadmin',
      role: 'administrator',
      tabs: ['control', 'servers'],
      instanceIds: ['*'],
      enabled: true,
      twoFactorEnabled: false,
      passwordHash: 'pbkdf2_sha256$oldSalt$oldHash',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as User;

    mockUsersService = {
      findUser: jest.fn().mockImplementation((uname: string) => {
        if (uname.toLowerCase() === mockUserRecord.username.toLowerCase()) {
          return Promise.resolve(mockUserRecord);
        }
        return Promise.resolve(undefined);
      }),
      normalizeRole: jest.fn().mockImplementation((r: UserRole) => r),
      cleanTabs: jest.fn().mockImplementation((t: string[]) => t || []),
    };

    sessionService = new SessionService(mockUsersService as UsersService);
  });

  afterEach(() => {
    sessionService.onModuleDestroy();
  });

  describe('createSession & resolve', () => {
    it('creates and resolves an active session', async () => {
      const token = await sessionService.createSession('testadmin');
      expect(token).toBeDefined();
      expect(typeof token).toBe('string');

      const user = await sessionService.resolve(token);
      expect(user).toBeDefined();
      expect(user?.username).toBe('testadmin');
      expect(user?.role).toBe('administrator');
    });

    it('returns null for unknown token', async () => {
      const user = await sessionService.resolve('non_existent_token');
      expect(user).toBeNull();
    });

    it('returns null and removes token if user is disabled in database', async () => {
      const token = await sessionService.createSession('testadmin');

      // Disable user in database
      mockUserRecord.enabled = false;

      const user = await sessionService.resolve(token);
      expect(user).toBeNull();

      // Session should now be removed from memory
      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(0);
    });

    it('invalidates session if passwordHash in database changed', async () => {
      const token = await sessionService.createSession('testadmin');

      // Password changed in database
      mockUserRecord.passwordHash = 'pbkdf2_sha256$newSalt$newHash';

      const user = await sessionService.resolve(token);
      expect(user).toBeNull();
      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(0);
    });

    it('synchronizes updated roles and tabs dynamically upon resolve', async () => {
      const token = await sessionService.createSession('testadmin');
      const initialUser = await sessionService.resolve(token);
      expect(initialUser?.role).toBe('administrator');
      expect(initialUser?.tabs).toEqual(['control', 'servers']);

      // Update role and tabs in mock database
      mockUserRecord.role = 'server_engineer';
      mockUserRecord.tabs = ['control', 'servers', 'saves'];
      mockUsersService.cleanTabs = jest
        .fn()
        .mockReturnValue(['control', 'servers', 'saves']);

      const updatedUser = await sessionService.resolve(token);
      expect(updatedUser?.role).toBe('server_engineer');
      expect(updatedUser?.tabs).toEqual(['control', 'servers', 'saves']);
    });
  });

  describe('revokeAllForUser', () => {
    it('revokes all sessions for a specific user', async () => {
      const token1 = await sessionService.createSession('testadmin');
      const token2 = await sessionService.createSession('testadmin');

      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(2);

      const revokedCount = sessionService.revokeAllForUser('testadmin');
      expect(revokedCount).toBe(2);
      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(0);

      expect(await sessionService.resolve(token1)).toBeNull();
      expect(await sessionService.resolve(token2)).toBeNull();
    });

    it('preserves other users sessions when revoking', async () => {
      await sessionService.createSession('testadmin');

      // Create another session directly with createToken
      const otherUser: SessionUser = {
        username: 'otheruser',
        role: 'moderator',
        tabs: ['players'],
        instance_ids: [],
        enabled: true,
      };
      sessionService.createToken(otherUser);

      sessionService.revokeAllForUser('testadmin');

      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(0);
      expect(sessionService.getActiveSessionsCount('otheruser')).toBe(1);
    });

    it('allows keeping a specific session token active via exceptToken', async () => {
      const token1 = await sessionService.createSession('testadmin');
      const token2 = await sessionService.createSession('testadmin');
      const token3 = await sessionService.createSession('testadmin');

      // Keep token2 active, revoke 1 and 3
      const revoked = sessionService.revokeAllForUser('testadmin', token2);
      expect(revoked).toBe(2);
      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(1);

      expect(await sessionService.resolve(token1)).toBeNull();
      expect(await sessionService.resolve(token2)).not.toBeNull();
      expect(await sessionService.resolve(token3)).toBeNull();
    });
  });

  describe('updateSessionPasswordHash', () => {
    it('updates stored hash for active token when user changes own password', async () => {
      const token = await sessionService.createSession('testadmin');

      const newHash = 'pbkdf2_sha256$newSalt$newHash';
      mockUserRecord.passwordHash = newHash;

      // Update session record so it matches new database hash
      sessionService.updateSessionPasswordHash(token, newHash);

      const user = await sessionService.resolve(token);
      expect(user).not.toBeNull();
      expect(user?.username).toBe('testadmin');
    });
  });

  describe('purgeExpired & logout', () => {
    it('removes session on explicit logout', async () => {
      const token = await sessionService.createSession('testadmin');
      sessionService.logout(token);
      expect(await sessionService.resolve(token)).toBeNull();
    });

    it('purges expired sessions', () => {
      const expiredUser: SessionUser = {
        username: 'testadmin',
        role: 'administrator',
        tabs: [],
        instance_ids: [],
        enabled: true,
      };
      const token = sessionService.createToken(expiredUser);

      // Mutate exp to past
      const internalService = sessionService as unknown as {
        sessions: Map<string, { exp: number }>;
      };
      const record = internalService.sessions.get(token);
      if (record) record.exp = Date.now() / 1000 - 100;

      sessionService.purgeExpired();
      expect(sessionService.getActiveSessionsCount()).toBe(0);
    });
  });

  describe('revocation listeners', () => {
    it('notifies on logout, revokeAllForUser and purge, and can unsubscribe', async () => {
      const seen: string[] = [];
      const unsubscribe = sessionService.onTokenRevoked((t) => seen.push(t));

      const t1 = await sessionService.createSession('testadmin');
      sessionService.logout(t1);
      const t2 = await sessionService.createSession('testadmin');
      sessionService.revokeAllForUser('testadmin');
      expect(seen).toEqual([t1, t2]);

      unsubscribe();
      const t3 = await sessionService.createSession('testadmin');
      sessionService.logout(t3);
      expect(seen).toEqual([t1, t2]);
    });
  });

  describe('instance selection', () => {
    it('gets and sets selected instance ID', async () => {
      const token = await sessionService.createSession('testadmin');
      expect(sessionService.getSelectedInstanceId(token)).toBe('');

      sessionService.setSelectedInstanceId(token, 'instance-42');
      expect(sessionService.getSelectedInstanceId(token)).toBe('instance-42');
    });
  });

  describe('SQLite persistence and session cap', () => {
    it('persists hashed tokens, hydrates sessions across restarts, and restores selectedInstanceId', async () => {
      const store = new Map<string, UserSession>();
      const mockRepo = {
        save: jest.fn((row: Partial<UserSession>) => {
          const entry: UserSession = {
            tokenHash: String(row.tokenHash),
            username: String(row.username),
            exp: Number(row.exp),
            selectedInstanceId: row.selectedInstanceId ?? null,
            passwordHash: row.passwordHash ?? null,
            createdAt: new Date(),
          };
          store.set(entry.tokenHash, entry);
          return Promise.resolve(entry);
        }),
        findOne: jest.fn(({ where }: { where: { tokenHash: string } }) =>
          Promise.resolve(store.get(where.tokenHash) ?? null),
        ),
        update: jest.fn(
          (
            where: { tokenHash: string },
            patch: Partial<UserSession>,
          ): Promise<unknown> => {
            const cur = store.get(where.tokenHash);
            if (cur) {
              Object.assign(cur, patch);
            }
            return Promise.resolve({});
          },
        ),
        delete: jest.fn((where: { tokenHash?: string }) => {
          if (where.tokenHash) store.delete(where.tokenHash);
          return Promise.resolve({});
        }),
        createQueryBuilder: jest.fn(() => {
          const state = { needle: '', exceptHash: '' };
          const qb = {
            where: (_sql: string, params?: { needle?: string }) => {
              if (params?.needle) state.needle = params.needle;
              return qb;
            },
            andWhere: (_sql: string, params?: { exceptHash?: string }) => {
              if (params?.exceptHash) state.exceptHash = params.exceptHash;
              return qb;
            },
            orderBy: () => qb,
            getMany: () =>
              Promise.resolve(
                [...store.values()]
                  .filter((r) => r.username.toLowerCase() === state.needle)
                  .sort((a, b) => b.exp - a.exp),
              ),
            delete: () => qb,
            from: () => qb,
            execute: () => {
              for (const [k, r] of store.entries()) {
                if (
                  state.needle &&
                  r.username.toLowerCase() === state.needle &&
                  k !== state.exceptHash
                ) {
                  store.delete(k);
                }
              }
              return Promise.resolve({});
            },
          };
          return qb;
        }),
      } as unknown as Repository<UserSession>;

      const svc1 = new SessionService(
        mockUsersService as UsersService,
        mockRepo,
      );
      const rawToken = await svc1.createSession('testadmin');
      svc1.setSelectedInstanceId(rawToken, 'srv-main');

      // Raw token must never appear as a key in persistent storage
      expect(store.has(rawToken)).toBe(false);
      expect(store.size).toBe(1);

      // Simulate panel restart with a fresh SessionService sharing the same repository
      const svc2 = new SessionService(
        mockUsersService as UsersService,
        mockRepo,
      );
      const hydrated = await svc2.resolve(rawToken);
      expect(hydrated?.username).toBe('testadmin');
      expect(svc2.getSelectedInstanceId(rawToken)).toBe('srv-main');

      svc2.logout(rawToken);
      expect(store.size).toBe(0);
    });

    it('enforces MAX_SESSIONS_PER_USER cap by evicting oldest sessions', async () => {
      const tokens: string[] = [];
      for (let i = 0; i < SessionService.MAX_SESSIONS_PER_USER + 3; i++) {
        tokens.push(await sessionService.createSession('testadmin'));
      }
      expect(sessionService.getActiveSessionsCount('testadmin')).toBe(
        SessionService.MAX_SESSIONS_PER_USER,
      );
      expect(await sessionService.resolve(tokens[0])).toBeNull();
      expect(
        await sessionService.resolve(tokens[tokens.length - 1]),
      ).not.toBeNull();
    });
  });
});
