import { UsersService } from './users.service';
import { verifyPassword } from './password.util';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { User } from './user.entity';
import type { Repository } from 'typeorm';

describe('UsersService - Initial Admin Setup', () => {
  let service: UsersService;
  let mockUserRepo: unknown;
  let savedUsers: User[];

  beforeEach(() => {
    savedUsers = [];
    mockUserRepo = {
      find: jest
        .fn()
        .mockImplementation(() => Promise.resolve([...savedUsers])),
      count: jest
        .fn()
        .mockImplementation(() => Promise.resolve(savedUsers.length)),
      create: jest
        .fn()
        .mockImplementation(
          (dto: Partial<User>) =>
            ({ ...dto, id: String(savedUsers.length + 1) }) as User,
        ),
      save: jest.fn().mockImplementation((entity: User) => {
        const idx = savedUsers.findIndex((u) => u.id === entity.id);
        if (idx >= 0) {
          savedUsers[idx] = entity;
        } else {
          savedUsers.push(entity);
        }
        return Promise.resolve(entity);
      }),
    };
    service = new UsersService(mockUserRepo as Repository<User>);
  });

  it('reports hasAnyUser as false when database is empty and no env var provided', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    delete process.env.FCC_ADMIN_PASS;
    await service.load();
    expect(await service.hasAnyUser()).toBe(false);
  });

  it('creates initial administrator from env vars if FCC_ADMIN_PASSWORD is set', async () => {
    process.env.FCC_ADMIN_PASSWORD = 'superSecretPassword1';
    process.env.FCC_ADMIN_USER = 'rootadmin';
    await service.load();
    expect(await service.hasAnyUser()).toBe(true);
    const u = await service.findUser('rootadmin');
    expect(u).toBeDefined();
    expect(u?.role).toBe('administrator');

    delete process.env.FCC_ADMIN_PASSWORD;
    delete process.env.FCC_ADMIN_USER;
  });

  it('successfully creates initial admin via createInitialAdmin', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    delete process.env.FCC_ADMIN_PASS;
    await service.load();

    const created = await service.createInitialAdmin(
      'masteradmin',
      'securePass123',
    );
    expect(created.username).toBe('masteradmin');
    expect(created.role).toBe('administrator');
    expect(created.enabled).toBe(true);
    expect(await service.hasAnyUser()).toBe(true);

    const found = await service.findUser('masteradmin');
    expect(found).toBeDefined();
  });

  it('rejects createInitialAdmin if users already exist', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    await service.load();
    await service.createInitialAdmin('firstadmin', 'securePass123');

    await expect(
      service.createInitialAdmin('secondadmin', 'anotherPass123'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('validates username and password length (minimum 8 chars)', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    await service.load();

    await expect(
      service.createInitialAdmin('a', 'validPassword123'),
    ).rejects.toThrow(BadRequestException);

    // Password shorter than 8 characters must throw BadRequestException
    await expect(
      service.createInitialAdmin('validAdmin', 'short12'),
    ).rejects.toThrow(BadRequestException);

    // Create valid admin
    await service.createInitialAdmin('masteradmin', 'longSecretPassword123');

    // createUser rejects passwords shorter than 8 chars
    const createRes = await service.createUser(
      { username: 'moderator1', password: '123' },
      'masteradmin',
    );
    expect(createRes).toEqual({ ok: false, error: 'invalid_password' });

    // updateUser rejects passwords shorter than 8 chars
    const updateRes = await service.updateUser(
      'masteradmin',
      { password: '123' },
      'masteradmin',
    );
    expect(updateRes).toEqual({ ok: false, error: 'invalid_password' });
  });

  it('resets password and 2FA for existing user when FCC_ADMIN_PASSWORD is set on startup', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    delete process.env.FCC_ADMIN_USER;
    await service.createInitialAdmin('admin', 'oldSecretPass123');
    savedUsers[0].twoFactorEnabled = true;
    savedUsers[0].twoFactorSecret = 'JBSWY3DPEHPK3PXP';
    savedUsers[0].twoFactorRecoveryCodes = ['hash1'];
    savedUsers[0].enabled = false;
    savedUsers[0].role = 'moderator';

    const restartService = new UsersService(mockUserRepo as Repository<User>);
    process.env.FCC_ADMIN_USER = 'admin';
    process.env.FCC_ADMIN_PASSWORD = 'recoveredAdminPassword99';
    try {
      await restartService.load();
      const recovered = await restartService.findUser('admin');
      expect(recovered).toBeDefined();
      expect(recovered?.role).toBe('administrator');
      expect(recovered?.enabled).toBe(true);
      expect(recovered?.twoFactorEnabled).toBe(false);
      expect(recovered?.twoFactorSecret).toBeNull();
      expect(recovered?.twoFactorRecoveryCodes).toBeNull();
      expect(
        await verifyPassword(
          'recoveredAdminPassword99',
          recovered?.passwordHash || '',
        ),
      ).toBe(true);
    } finally {
      delete process.env.FCC_ADMIN_PASSWORD;
      delete process.env.FCC_ADMIN_USER;
    }
  });

  it('creates recovery administrator on non-empty DB when FCC_ADMIN_USER does not exist yet', async () => {
    delete process.env.FCC_ADMIN_PASSWORD;
    delete process.env.FCC_ADMIN_USER;
    await service.createInitialAdmin('custom_owner', 'oldSecretPass123');

    const restartService = new UsersService(mockUserRepo as Repository<User>);
    process.env.FCC_ADMIN_USER = 'rescue_admin';
    process.env.FCC_ADMIN_PASSWORD = 'rescuePassword123!';
    try {
      await restartService.load();
      const rescue = await restartService.findUser('rescue_admin');
      expect(rescue).toBeDefined();
      expect(rescue?.role).toBe('administrator');
      expect(rescue?.enabled).toBe(true);
      expect(savedUsers).toHaveLength(2);
    } finally {
      delete process.env.FCC_ADMIN_PASSWORD;
      delete process.env.FCC_ADMIN_USER;
    }
  });
});
