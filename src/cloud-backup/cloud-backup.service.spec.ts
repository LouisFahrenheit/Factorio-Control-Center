import { createHash } from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import type { FccConfigService } from '../config/fcc-config.service';
import type { PathsService } from '../config/paths.service';
import type { AuditLogService } from '../maintenance/audit-log.service';
import type { ServerBackupRecord } from '../server-backup/server-backup-record.entity';
import type { BackupCloudReplica } from './backup-cloud-replica.entity';
import type { BackupStorageTarget } from './backup-storage-target.entity';
import { CloudBackupService } from './cloud-backup.service';

function makeInMemoryRepo<T extends { id: string }>(rows: T[]): Repository<T> {
  const matchesWhere = (row: T, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      const actual = (row as unknown as Record<string, unknown>)[k];
      if (
        v &&
        typeof v === 'object' &&
        '_type' in (v as Record<string, unknown>)
      ) {
        const vals = (v as { _value?: unknown[] })._value ?? [];
        return vals.includes(actual);
      }
      return actual === v;
    });

  return {
    create: jest.fn((data: Partial<T>) => ({
      ...(data as T),
      createdAt: (data as { createdAt?: Date }).createdAt ?? new Date(),
      updatedAt: new Date(),
    })),
    save: jest.fn((entity: T) => {
      const idx = rows.findIndex((x) => x.id === entity.id);
      const saved = { ...entity, updatedAt: new Date() };
      if (idx >= 0) rows[idx] = saved;
      else rows.push(saved);
      return Promise.resolve(saved);
    }),
    find: jest.fn((opts?: { where?: Record<string, unknown> }) => {
      const list = opts?.where
        ? rows.filter((r) => matchesWhere(r, opts.where!))
        : [...rows];
      return Promise.resolve(list);
    }),
    findOne: jest.fn((opts?: { where?: Record<string, unknown> }) => {
      const found = opts?.where
        ? rows.find((r) => matchesWhere(r, opts.where!))
        : rows[0];
      return Promise.resolve(found ?? null);
    }),
    findOneBy: jest.fn((where: Record<string, unknown>) => {
      const found = rows.find((r) => matchesWhere(r, where));
      return Promise.resolve(found ?? null);
    }),
    update: jest.fn(
      (where: Record<string, unknown>, patch: Record<string, unknown>) => {
        for (const r of rows) {
          if (matchesWhere(r, where)) {
            Object.assign(r, patch);
          }
        }
        return Promise.resolve({ affected: 1 });
      },
    ),
    delete: jest.fn((criteria: string | string[] | Record<string, unknown>) => {
      const keep = rows.filter((r) => {
        if (typeof criteria === 'string') return r.id !== criteria;
        if (Array.isArray(criteria)) return !criteria.includes(r.id);
        return !matchesWhere(r, criteria);
      });
      rows.length = 0;
      rows.push(...keep);
      return Promise.resolve({ affected: 1 });
    }),
  } as unknown as Repository<T>;
}

describe('CloudBackupService (encrypted S3 sync, retention, local_only delete & Cloud Discovery)', () => {
  let tempDir: string;
  let saveBackupsDir: string;
  let panelBackupsDir: string;
  let s3Objects: Map<string, Buffer>;
  let s3Server: http.Server;
  let s3Endpoint: string;

  let targets: BackupStorageTarget[];
  let replicas: BackupCloudReplica[];
  let serverRecords: ServerBackupRecord[];
  let service: CloudBackupService;

  const mockConfig = {
    appSecret: 'unit-test-app-secret-key-2026',
    notifications: {
      telegram_bot_token: '999:GLOBAL_TG_BOT',
    },
  } as unknown as FccConfigService;

  const mockAudit = {
    record: jest.fn(),
  } as unknown as AuditLogService;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'fcc-cloud-svc-'));
    saveBackupsDir = join(tempDir, 'save_backups');
    panelBackupsDir = join(tempDir, 'panel_backups');
    mkdirSync(saveBackupsDir, { recursive: true });
    mkdirSync(panelBackupsDir, { recursive: true });

    s3Objects = new Map<string, Buffer>();
    await new Promise<void>((resolve) => {
      s3Server = http.createServer((req, res) => {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        const pathNoSlash = decodeURIComponent(urlObj.pathname).replace(
          /^\/+/,
          '',
        );
        const slash = pathNoSlash.indexOf('/');
        const key = slash >= 0 ? pathNoSlash.slice(slash + 1) : '';

        if (
          req.method === 'GET' &&
          urlObj.searchParams.get('list-type') === '2'
        ) {
          const pref = urlObj.searchParams.get('prefix') || '';
          const xmlItems = [...s3Objects.keys()]
            .filter((k) => k.startsWith(pref))
            .map((k) => `<Contents><Key>${k}</Key></Contents>`)
            .join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(
            `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${xmlItems}</ListBucketResult>`,
          );
          return;
        }
        if (req.method === 'PUT') {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => {
            s3Objects.set(key, Buffer.concat(chunks));
            res.writeHead(200);
            res.end();
          });
          return;
        }
        if (req.method === 'GET') {
          const buf = s3Objects.get(key);
          if (!buf) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200);
          res.end(buf);
          return;
        }
        if (req.method === 'DELETE') {
          s3Objects.delete(key);
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(405);
        res.end();
      });
      s3Server.listen(0, '127.0.0.1', () => {
        const addr = s3Server.address() as AddressInfo;
        s3Endpoint = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    targets = [];
    replicas = [];
    serverRecords = [];

    const mockPaths: Partial<PathsService> = {
      saveBackupsDir,
      backupsDir: panelBackupsDir,
    };

    service = new CloudBackupService(
      makeInMemoryRepo(targets),
      makeInMemoryRepo(replicas),
      makeInMemoryRepo(serverRecords),
      mockPaths as PathsService,
      mockConfig,
      mockAudit,
    );
    service.configureTransportForTesting({
      urlChecker: () => Promise.resolve(),
    });
  });

  afterEach(async () => {
    service.onModuleDestroy();
    await new Promise<void>((resolve) => s3Server.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('encrypts & syncs server and panel backups, restores missing local copies, and imports them via Cloud Discovery on a fresh install', async () => {
    const createdTarget = await service.createTarget({
      name: 'R2 Vault',
      provider: 's3',
      enabled: true,
      maxCount: 2,
      encryptionPassword: 'VaultAES256Password!',
      s3: {
        endpoint: s3Endpoint,
        region: 'auto',
        bucket: 'fcc-vault',
        accessKeyId: 'AKIA123',
        secretAccessKey: 'SECRET456',
        prefix: 'prod',
        forcePathStyle: true,
      },
    });
    expect(createdTarget.encryptionEnabled).toBe(true);
    expect(createdTarget.s3?.hasSecretAccessKey).toBe(true);
    expect(targets[0].configEncrypted.startsWith('enc:')).toBe(true);
    expect(targets[0].encryptionPasswordEncrypted.startsWith('enc:')).toBe(
      true,
    );

    const testConn = await service.testSavedTargetConnection(createdTarget.id);
    expect(testConn.ok).toBe(true);

    // 1. Create a local server backup & enqueue to encrypted S3
    const instDir = join(saveBackupsDir, 'srv1');
    mkdirSync(instDir, { recursive: true });
    const saveBytes = Buffer.from('factorio-save-zip-payload-v1');
    const saveSha = createHash('sha256').update(saveBytes).digest('hex');
    writeFileSync(join(instDir, 'world_1.zip'), saveBytes);

    const srvRec: ServerBackupRecord = {
      id: 'bkp-srv-1',
      sourceInstanceId: 'srv1',
      sourceServerName: 'Nauvis Prime',
      policyId: null,
      triggerType: 'manual',
      displayName: 'World #1',
      sections: ['save'],
      originalSaveName: 'world.zip',
      saveFileName: 'world_1.zip',
      configFileName: null,
      modsFileName: null,
      metaFileName: null,
      saveSizeBytes: saveBytes.length,
      configSizeBytes: 0,
      modsSizeBytes: 0,
      totalSizeBytes: saveBytes.length,
      saveSha256: saveSha,
      configSha256: null,
      modsSha256: null,
      sourceSaveMtimeMs: Date.now(),
      pinned: false,
      pinNote: '',
      factorioVersion: '2.0.28',
      baseMod: 'base 2.0.28',
      modsCount: 0,
      modsSummaryJson: '[]',
      hasLocalFiles: true,
      createdAt: new Date('2026-12-28T10:00:00.000Z'),
    };
    serverRecords.push(srvRec);

    await service.enqueueServerBackup(srvRec, [createdTarget.id]);

    // 2. Create a local panel backup & enqueue to encrypted S3
    const panelFileName = 'fcc-backup-manual-2026-12-28T10-00-00Z.zip';
    const panelBytes = Buffer.from('panel-sqlite-and-configs-zip');
    writeFileSync(join(panelBackupsDir, panelFileName), panelBytes);
    await service.enqueuePanelBackup(
      {
        id: panelFileName,
        filename: panelFileName,
        createdAt: '2026-12-28T10:00:00.000Z',
        sizeBytes: panelBytes.length,
        sections: ['database', 'env'],
        fccVersion: '1.4.0',
        type: 'manual',
      },
      [createdTarget.id],
    );

    await service.waitForIdle();

    expect(replicas.every((r) => r.status === 'synced' && r.encrypted)).toBe(
      true,
    );

    // Verify stored object in S3 is actually encrypted with FCCENC01 magic, not plaintext!
    const storedEncKeys = [...s3Objects.keys()].filter((k) =>
      k.endsWith('.fccenc'),
    );
    expect(storedEncKeys).toHaveLength(2);
    for (const k of storedEncKeys) {
      expect(s3Objects.get(k)!.subarray(0, 8).toString('ascii')).toBe(
        'FCCENC01',
      );
    }

    // 3. Simulate local_only deletion and transparent cloud download + decryption + SHA-256 verification
    unlinkSync(join(instDir, 'world_1.zip'));
    srvRec.hasLocalFiles = false;
    const localDel = await service.handleBackupDeletion(
      'server',
      srvRec.id,
      'local_only',
    );
    expect(localDel.keptBidirectionalReplicas).toBe(1);

    await service.ensureServerBackupLocalFiles(srvRec);
    expect(srvRec.hasLocalFiles).toBe(true);
    expect(readFileSync(join(instDir, 'world_1.zip')).equals(saveBytes)).toBe(
      true,
    );

    // 4. Simulate fresh panel install (wipe local DB records & local files) -> Cloud Discovery!
    rmSync(instDir, { recursive: true, force: true });
    unlinkSync(join(panelBackupsDir, panelFileName));
    serverRecords.length = 0;
    replicas.length = 0;

    const discovered = await service.discoverFromTarget(
      createdTarget.id,
      'User: admin',
    );
    expect(discovered).toEqual({
      ok: true,
      targetId: createdTarget.id,
      importedServerBackups: 1,
      importedPanelBackups: 1,
      linkedExistingBackups: 0,
    });
    expect(serverRecords).toHaveLength(1);
    expect(serverRecords[0].hasLocalFiles).toBe(false);

    const cloudPanelEntries = await service.listCloudOnlyPanelBackups(
      new Set(),
    );
    expect(cloudPanelEntries).toHaveLength(1);
    expect(cloudPanelEntries[0].filename).toBe(panelFileName);

    // Materialize discovered panel backup from S3
    const restoredPanelPath =
      await service.ensurePanelBackupLocalFile(panelFileName);
    expect(existsSync(restoredPanelPath)).toBe(true);
    expect(readFileSync(restoredPanelPath).equals(panelBytes)).toBe(true);

    // 5. Delete everywhere removes remote objects from S3
    await service.handleBackupDeletion('panel', panelFileName, 'everywhere');
    expect([...s3Objects.keys()].some((k) => k.includes(panelFileName))).toBe(
      false,
    );
  });
});
