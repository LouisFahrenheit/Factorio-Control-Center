import {
  cleanupSecurityE2eEnv,
  securityE2eDataDir,
  securityE2eTempDir,
} from './e2e-security-env';
import * as fs from 'fs';
import * as path from 'path';
import * as OTPAuth from 'otpauth';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { BackupSchedulerService } from '../src/backup/backup-scheduler.service';
import { BackupService } from '../src/backup/backup.service';
import { FccConfigService } from '../src/config/fcc-config.service';
import { InstancesService } from '../src/instances/instances.service';
import {
  applySecurityHeadersMiddleware,
  createPanelCorsDelegate,
} from '../src/http/cors-security.util';

function createFakeFactorioServerTree(
  baseDir: string,
  folderName: string,
): string {
  const srvDir = path.join(baseDir, folderName);
  const binDir = path.join(srvDir, 'bin', 'x64');
  const savesDir = path.join(srvDir, 'saves');
  const configDir = path.join(srvDir, 'config');
  const modsDir = path.join(srvDir, 'mods');

  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(savesDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(modsDir, { recursive: true });

  fs.writeFileSync(path.join(binDir, 'factorio'), '#!/bin/sh\nexit 0\n');
  fs.writeFileSync(path.join(binDir, 'factorio.exe'), 'MZ-mock');
  fs.writeFileSync(path.join(savesDir, 'world.zip'), 'PK-mock-save');
  fs.writeFileSync(
    path.join(srvDir, 'server-settings.json'),
    JSON.stringify({ name: folderName, visibility: { public: false } }),
  );
  fs.writeFileSync(path.join(srvDir, 'server-banlist.json'), '[]\n');
  fs.writeFileSync(path.join(srvDir, 'server-whitelist.json'), '[]\n');
  fs.writeFileSync(path.join(srvDir, 'server-adminlist.json'), '[]\n');
  fs.writeFileSync(
    path.join(modsDir, 'mod-list.json'),
    JSON.stringify({ mods: [{ name: 'base', enabled: true }] }),
  );

  return srvDir;
}

async function bootTestApp(): Promise<INestApplication<App>> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(BackupSchedulerService)
    .useValue({
      onModuleInit: () => Promise.resolve(),
      onModuleDestroy: () => {},
    })
    .compile();

  const nestApp = moduleFixture.createNestApplication<INestApplication<App>>();
  nestApp.enableCors(
    createPanelCorsDelegate(
      () => nestApp.get(FccConfigService).webPanel.public_host ?? '',
    ),
  );
  nestApp.use(applySecurityHeadersMiddleware);
  nestApp.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );
  await nestApp.init();
  return nestApp;
}

describe('Security, RBAC Isolation, Backups & SQLite Session Persistence (e2e)', () => {
  let app: INestApplication<App>;
  let adminToken = '';
  let engBetaToken = '';
  let orphanModToken = '';
  let restrictedTabModToken = '';
  let alphaId = '';
  let betaId = '';

  beforeAll(async () => {
    app = await bootTestApp();

    // 1. Complete initial administrator setup
    const setupRes = await request(app.getHttpServer())
      .post('/api/auth/setup-admin')
      .send({ username: 'secadmin', password: 'AdminStrongPassword1!' });
    expect([200, 201]).toContain(setupRes.status);
    adminToken = (setupRes.body as { token: string }).token;
    expect(adminToken).toBeTruthy();

    // 2. Register two distinct game instances (Alpha on 34197, Beta on 34198)
    const alphaPath = createFakeFactorioServerTree(
      securityE2eTempDir,
      'server-alpha',
    );
    const betaPath = createFakeFactorioServerTree(
      securityE2eTempDir,
      'server-beta',
    );

    const instancesSvc = app.get(InstancesService);
    const addAlpha = await instancesSvc.add({
      name: 'Alpha Server',
      serverPath: alphaPath,
      ip: '0.0.0.0',
      port: 34197,
      rconPort: 27101,
      launchSave: 'world.zip',
    });
    expect(addAlpha.ok).toBe(true);
    alphaId = addAlpha.item!.id;

    const addBeta = await instancesSvc.add({
      name: 'Beta Server',
      serverPath: betaPath,
      ip: '0.0.0.0',
      port: 34198,
      rconPort: 27102,
      launchSave: 'world.zip',
    });
    expect(addBeta.ok).toBe(true);
    betaId = addBeta.item!.id;

    // Select Alpha globally so global selectedId !== Beta
    await instancesSvc.select(alphaId);
    expect(instancesSvc.getSelectedId()).toBe(alphaId);

    // 3. Create scoped non-admin users
    await request(app.getHttpServer())
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'eng_beta',
        password: 'EngineerPassword123!',
        role: 'server_engineer',
        enabled: true,
        tabs: [
          'control',
          'mods',
          'modpacks',
          'commands',
          'players',
          'serverSettings',
        ],
        instance_ids: [betaId],
      })
      .expect((r) => expect([200, 201]).toContain(r.status));

    await request(app.getHttpServer())
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'orphan_mod',
        password: 'ModeratorPassword123!',
        role: 'moderator',
        enabled: true,
        tabs: ['control'],
        instance_ids: [],
      })
      .expect((r) => expect([200, 201]).toContain(r.status));

    await request(app.getHttpServer())
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'tab_limited_mod',
        password: 'ModeratorPassword123!',
        role: 'moderator',
        enabled: true,
        tabs: ['control'],
        instance_ids: [betaId],
      })
      .expect((r) => expect([200, 201]).toContain(r.status));

    const engLogin = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'eng_beta', password: 'EngineerPassword123!' });
    engBetaToken = (engLogin.body as { token: string }).token;

    const orphanLogin = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'orphan_mod', password: 'ModeratorPassword123!' });
    orphanModToken = (orphanLogin.body as { token: string }).token;

    const tabModLogin = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'tab_limited_mod', password: 'ModeratorPassword123!' });
    restrictedTabModToken = (tabModLogin.body as { token: string }).token;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    cleanupSecurityE2eEnv();
  });

  describe('HTTP Security Headers & Dynamic public_host CORS', () => {
    it('attaches security headers, blocks untrusted origins, and honors database public_host', async () => {
      const evilRes = await request(app.getHttpServer())
        .get('/api/health')
        .set('Host', '127.0.0.1:8080')
        .set('Origin', 'https://evil.attacker.example')
        .expect(200);

      expect(evilRes.headers['x-content-type-options']).toBe('nosniff');
      expect(evilRes.headers['x-frame-options']).toBe('DENY');
      expect(evilRes.headers['referrer-policy']).toBe(
        'strict-origin-when-cross-origin',
      );
      expect(evilRes.headers['content-security-policy']).toContain(
        "frame-ancestors 'none'",
      );
      expect(evilRes.headers['access-control-allow-origin']).toBeUndefined();

      // Configure public_host in FccConfigService (simulating Web UI domain behind bare Nginx)
      const fccConfig = app.get(FccConfigService);
      const prevPublicHost = fccConfig.webPanel.public_host;
      await fccConfig.updatePreferences({
        'web_panel.public_host': 'https://panel.myclan.example/',
      });
      try {
        const allowedRes = await request(app.getHttpServer())
          .get('/api/health')
          .set('Host', '127.0.0.1:8080')
          .set('Origin', 'https://panel.myclan.example')
          .expect(200);

        expect(allowedRes.headers['access-control-allow-origin']).toBe(
          'https://panel.myclan.example',
        );
      } finally {
        await fccConfig.updatePreferences({
          'web_panel.public_host': prevPublicHost,
        });
      }
    });
  });

  describe('Multi-Instance RBAC, Auto-Binding, & Path Traversal Protection', () => {
    it('auto-binds unscoped session to permitted server instead of leaking global selectedId', async () => {
      const cfgRes = await request(app.getHttpServer())
        .get('/api/config/server')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(200);

      const body = cfgRes.body as { port?: string; save?: string };
      // Alpha is 34197 (globally selected), Beta is 34198 (permitted for eng_beta)
      expect(String(body.port)).toBe('34198');
    });

    it('blocks cross-instance queries, forbidden tabs, and zero-instance accounts with 403', async () => {
      // Cross-instance access to Alpha by Beta engineer -> 403
      await request(app.getHttpServer())
        .get(`/api/config/server?instance_id=${encodeURIComponent(alphaId)}`)
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      const selectForbidden = await request(app.getHttpServer())
        .post('/api/instances/select')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ id: alphaId })
        .expect(400);
      expect(
        String((selectForbidden.body as { message?: string }).message),
      ).toContain('forbidden_instance');

      await request(app.getHttpServer())
        .get(`/api/logs?instance_id=${encodeURIComponent(alphaId)}&tail=20`)
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      // Zero-instance user cannot fall back to global selectedId
      await request(app.getHttpServer())
        .get('/api/status')
        .set('Authorization', `Bearer ${orphanModToken}`)
        .expect(403);

      // Moderator with only ['control'] tab cannot access /api/mods or /api/server-backups
      await request(app.getHttpServer())
        .get('/api/mods')
        .set('Authorization', `Bearer ${restrictedTabModToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .get('/api/server-backups')
        .set('Authorization', `Bearer ${restrictedTabModToken}`)
        .expect(403);
    });

    it('allows reading shared resources on permitted servers while blocking global mutations and mass clears', async () => {
      // Reading shared catalogs/lists is permitted
      await request(app.getHttpServer())
        .get('/api/commands/catalog')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .get('/api/modpacks')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .get('/api/map-presets')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(200);

      // Mutating global catalogs, modpacks, map presets, program settings, mass ban/whitelist clears, and panel backups -> 403
      await request(app.getHttpServer())
        .put('/api/commands/catalog')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ version: '2.0', categories: {} })
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/modpacks')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ name: 'UnauthorizedGlobalPack' })
        .expect(403);

      await request(app.getHttpServer())
        .delete('/api/modpacks/UnauthorizedGlobalPack')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/map-presets')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ name: 'Unauthorized Preset', state: {} })
        .expect(403);

      await request(app.getHttpServer())
        .put('/api/config/program')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ theme: 'cryogenics' })
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/bans/clear')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/whitelist/clear')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/bans/sync')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .get('/api/backup/list')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(403);
    });

    it('rejects path traversal in launchSave and locale language codes', async () => {
      const badSave = await request(app.getHttpServer())
        .put('/api/config/server')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .send({ save: '../../server-alpha/saves/world.zip' });
      expect([200, 400]).toContain(badSave.status);
      if (badSave.status === 200) {
        expect((badSave.body as { ok?: boolean }).ok).toBe(false);
      }

      const locRes = await request(app.getHttpServer())
        .get('/api/locale-bootstrap?lang=../../package')
        .expect(200);
      const locBody = locRes.body as { ok: boolean; lang: string };
      expect(locBody.ok).toBe(true);
      expect(locBody.lang).toMatch(/^[a-z]{2}$/);
    });
  });

  describe('2FA Encryption At Rest & One-Time Hashed Recovery Codes', () => {
    it('encrypts TOTP secret, hashes recovery codes in SQLite, and enforces single-use consumption', async () => {
      await request(app.getHttpServer())
        .post('/api/auth/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          username: 'twofa_user',
          password: 'TwoFaPassword123!',
          role: 'moderator',
          enabled: true,
          tabs: ['control'],
          instance_ids: [betaId],
        })
        .expect((r) => expect([200, 201]).toContain(r.status));

      const login1 = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ username: 'twofa_user', password: 'TwoFaPassword123!' });
      const userToken = (login1.body as { token: string }).token;

      const setup2fa = await request(app.getHttpServer())
        .post('/api/auth/2fa/setup')
        .set('Authorization', `Bearer ${userToken}`);
      expect([200, 201]).toContain(setup2fa.status);
      const secretBase32 = (setup2fa.body as { secret: string }).secret;
      expect(secretBase32).toBeTruthy();

      const totp = new OTPAuth.TOTP({
        issuer: 'Factorio Control Center',
        label: 'twofa_user',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secretBase32),
      });

      const enableRes = await request(app.getHttpServer())
        .post('/api/auth/2fa/enable')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ code: totp.generate() });
      expect([200, 201]).toContain(enableRes.status);
      const enableBody = enableRes.body as {
        ok: boolean;
        recoveryCodes: string[];
      };
      expect(enableBody.ok).toBe(true);
      expect(enableBody.recoveryCodes.length).toBeGreaterThanOrEqual(8);
      const firstRecovery = enableBody.recoveryCodes[0];

      // Inspect raw SQLite row directly to verify encryption & hashing at rest
      const ds = app.get(DataSource);
      const rawRows: Array<{
        twoFactorSecret: string;
        twoFactorRecoveryCodes: string;
      }> = await ds.query(
        'SELECT twoFactorSecret, twoFactorRecoveryCodes FROM users WHERE username = ?',
        ['twofa_user'],
      );
      expect(rawRows).toHaveLength(1);
      expect(rawRows[0].twoFactorSecret.startsWith('enc:')).toBe(true);
      expect(rawRows[0].twoFactorSecret).not.toContain(secretBase32);
      expect(rawRows[0].twoFactorRecoveryCodes).not.toContain(firstRecovery);

      // Step 1 login now issues a challenge instead of a session token
      const challengeLogin = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ username: 'twofa_user', password: 'TwoFaPassword123!' });
      const challengeBody = challengeLogin.body as {
        ok: boolean;
        requires2fa?: boolean;
        token?: string;
        challengeToken: string;
      };
      expect(challengeBody.requires2fa).toBe(true);
      expect(challengeBody.token).toBeUndefined();

      // Step 2 login using recovery code succeeds once
      const verifyOk = await request(app.getHttpServer())
        .post('/api/auth/2fa/verify')
        .send({
          challengeToken: challengeBody.challengeToken,
          code: firstRecovery,
        });
      expect((verifyOk.body as { ok: boolean }).ok).toBe(true);
      expect(
        (verifyOk.body as { isRecoveryCode?: boolean }).isRecoveryCode,
      ).toBe(true);

      // Replaying the consumed recovery code on a new challenge must fail
      const secondChallenge = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ username: 'twofa_user', password: 'TwoFaPassword123!' });
      const replayRes = await request(app.getHttpServer())
        .post('/api/auth/2fa/verify')
        .send({
          challengeToken: (secondChallenge.body as { challengeToken: string })
            .challengeToken,
          code: firstRecovery,
        });
      expect((replayRes.body as { ok: boolean }).ok).toBe(false);
    });
  });

  describe('Custom Commands Storage, Backup Restore, & SQLite Session Restart Survival', () => {
    it('stores custom commands in data/storage/commands, restores them from panel backup, and preserves hashed sessions across full app restart', async () => {
      const customCommandsDir = path.join(
        securityE2eDataDir,
        'storage',
        'commands',
      );
      const customBaseFile = path.join(
        customCommandsDir,
        'server_commands.json',
      );

      // 1. Admin saves customized RCON command catalog
      const writeCatalog = await request(app.getHttpServer())
        .put('/api/commands/catalog')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-FCC-UI-Lang', 'en')
        .send({
          version: '2.0',
          categories: {
            custom_ops: {
              name: 'Custom Ops',
              commands: [
                {
                  id: 'e2e_ping',
                  name: 'E2E Ping',
                  description: 'Verify custom storage',
                  command: '/c game.print("e2e-ok")',
                },
              ],
            },
          },
        });
      expect([200, 201]).toContain(writeCatalog.status);
      expect((writeCatalog.body as { ok: boolean }).ok).toBe(true);
      expect(fs.existsSync(customBaseFile)).toBe(true);

      // 2. Create panel backup and verify 'commands' and 'database' sections
      const createBackupRes = await request(app.getHttpServer())
        .post('/api/backup/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ includeMetrics: false, includeLogs: false });
      expect([200, 201]).toContain(createBackupRes.status);
      const backupEntry = (
        createBackupRes.body as {
          ok: boolean;
          entry: { id: string; sections: string[] };
        }
      ).entry;
      expect(backupEntry.sections).toEqual(
        expect.arrayContaining(['database', 'commands']),
      );

      // Delete custom commands from disk, restore files_only, and confirm restoration
      fs.rmSync(customCommandsDir, { recursive: true, force: true });
      expect(fs.existsSync(customBaseFile)).toBe(false);

      const backupSvc = app.get(BackupService);
      await backupSvc.restoreBackup(backupEntry.id, { mode: 'files_only' });
      expect(fs.existsSync(customBaseFile)).toBe(true);

      const readRestored = await request(app.getHttpServer())
        .get('/api/commands/catalog')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-FCC-UI-Lang', 'en')
        .expect(200);
      const restoredData = (
        readRestored.body as {
          data: {
            categories: Record<
              string,
              { commands: Array<{ id: string; command: string }> }
            >;
          };
        }
      ).data;
      expect(restoredData.categories.custom_ops?.commands[0]?.id).toBe(
        'e2e_ping',
      );

      // 3. Verify SQLite user_sessions stores only SHA-256 hashes (never raw tokens)
      const ds = app.get(DataSource);
      const sessionRows: Array<{
        tokenHash: string;
        username: string;
        selectedInstanceId: string | null;
      }> = await ds.query(
        'SELECT tokenHash, username, selectedInstanceId FROM user_sessions',
      );
      expect(sessionRows.length).toBeGreaterThanOrEqual(2);
      for (const row of sessionRows) {
        expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
        expect(row.tokenHash).not.toBe(adminToken);
        expect(row.tokenHash).not.toBe(engBetaToken);
      }
      const engRow = sessionRows.find((r) => r.username === 'eng_beta');
      expect(engRow?.selectedInstanceId).toBe(betaId);

      // 4. Tear down entire NestJS app and boot a fresh instance on the same SQLite DB
      await app.close();
      app = await bootTestApp();

      const meAdminAfterRestart = await request(app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(
        (meAdminAfterRestart.body as { user: { username: string } }).user
          .username,
      ).toBe('secadmin');

      const engCfgAfterRestart = await request(app.getHttpServer())
        .get('/api/config/server')
        .set('Authorization', `Bearer ${engBetaToken}`)
        .expect(200);
      expect(String((engCfgAfterRestart.body as { port?: string }).port)).toBe(
        '34198',
      );
    });
  });
});
