import * as http from 'http';
import type { AddressInfo } from 'net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { S3StorageProvider } from './s3.provider';
import { TelegramStorageProvider } from './telegram.provider';
import { WebDavStorageProvider } from './webdav.provider';

function listenEphemeral(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

describe('Cloud storage providers (WebDAV, S3 SigV4, Telegram volumes)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fcc-cloud-prov-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('WebDavStorageProvider performs MKCOL, PUT, GET, recursive PROPFIND discovery, and DELETE', async () => {
    const dirs = new Set<string>(['/dav']);
    const files = new Map<string, Buffer>();

    const { server, baseUrl } = await listenEphemeral((req, res) => {
      const auth = req.headers.authorization || '';
      if (
        auth !== `Basic ${Buffer.from('alice:app-secret').toString('base64')}`
      ) {
        res.writeHead(401);
        res.end();
        return;
      }

      const urlObj = new URL(req.url || '/', baseUrl);
      const p = decodeURIComponent(urlObj.pathname).replace(/\/+$/, '') || '/';

      if (req.method === 'MKCOL') {
        dirs.add(p);
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          files.set(p, Buffer.concat(chunks));
          res.writeHead(201);
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const buf = files.get(p);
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
        files.delete(p);
        dirs.delete(p);
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'PROPFIND') {
        if (!dirs.has(p) && !files.has(p)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const depth = req.headers.depth || '0';
        const responses: string[] = [];
        if (dirs.has(p)) {
          responses.push(
            `<d:response><d:href>${p}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
          );
          if (depth === '1') {
            const prefix = `${p}/`;
            for (const d of dirs) {
              if (
                d.startsWith(prefix) &&
                !d.slice(prefix.length).includes('/')
              ) {
                responses.push(
                  `<d:response><d:href>${d}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
                );
              }
            }
            for (const f of files.keys()) {
              if (
                f.startsWith(prefix) &&
                !f.slice(prefix.length).includes('/')
              ) {
                responses.push(
                  `<d:response><d:href>${f}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>`,
                );
              }
            }
          }
        }
        res.writeHead(207, { 'Content-Type': 'application/xml' });
        res.end(
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`,
        );
        return;
      }

      res.writeHead(405);
      res.end();
    });

    try {
      const client = new WebDavStorageProvider(
        {
          url: `${baseUrl}/dav`,
          username: 'alice',
          password: 'app-secret',
          basePath: 'fcc-vault',
        },
        () => Promise.resolve(),
      );

      await client.testConnection();

      const localSrc = join(tempDir, 'save.zip');
      writeFileSync(localSrc, 'factorio-save-bytes');
      await client.uploadFile(localSrc, 'server_backups/srv1/b1/save.zip');
      await client.uploadText(
        '{"schema":"fcc_cloud_server_backup_v1"}',
        'server_backups/srv1/b1/backup.cloud-meta.json',
      );

      const metaPaths = await client.listCloudMetaPaths();
      expect(metaPaths).toEqual([
        'server_backups/srv1/b1/backup.cloud-meta.json',
      ]);

      const dlPath = join(tempDir, 'downloaded.zip');
      await client.downloadFile('server_backups/srv1/b1/save.zip', dlPath);
      expect(readFileSync(dlPath, 'utf-8')).toBe('factorio-save-bytes');

      await client.deletePath('server_backups/srv1/b1/save.zip');
      await expect(
        client.downloadText('server_backups/srv1/b1/save.zip'),
      ).rejects.toThrow('cloud_backup_remote_missing');
    } finally {
      await closeServer(server);
    }
  });

  it('S3StorageProvider signs SigV4 requests, streams uploads/downloads, lists meta keys, and deletes prefixes', async () => {
    const objects = new Map<string, Buffer>();
    const authHeaders: string[] = [];

    const { server, baseUrl } = await listenEphemeral((req, res) => {
      authHeaders.push(String(req.headers.authorization || ''));
      const urlObj = new URL(req.url || '/', baseUrl);
      const pathNoSlash = decodeURIComponent(urlObj.pathname).replace(
        /^\/+/,
        '',
      );
      const slashIdx = pathNoSlash.indexOf('/');
      const bucket =
        slashIdx >= 0 ? pathNoSlash.slice(0, slashIdx) : pathNoSlash;
      const key = slashIdx >= 0 ? pathNoSlash.slice(slashIdx + 1) : '';

      if (bucket !== 'my-bucket') {
        res.writeHead(404);
        res.end();
        return;
      }

      if (
        req.method === 'GET' &&
        urlObj.searchParams.get('list-type') === '2'
      ) {
        const pref = urlObj.searchParams.get('prefix') || '';
        const matching = [...objects.keys()].filter((k) => k.startsWith(pref));
        const contentsXml = matching
          .map((k) => `<Contents><Key>${k}</Key></Contents>`)
          .join('');
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(
          `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${contentsXml}</ListBucketResult>`,
        );
        return;
      }

      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          objects.set(key, Buffer.concat(chunks));
          res.writeHead(200);
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const buf = objects.get(key);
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
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });

    try {
      const s3 = new S3StorageProvider(
        {
          endpoint: baseUrl,
          region: 'us-east-1',
          bucket: 'my-bucket',
          accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
          secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
          prefix: 'fcc-cloud',
          forcePathStyle: true,
        },
        () => Promise.resolve(),
      );

      await s3.testConnection();
      expect(authHeaders[0]).toContain(
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/',
      );

      const srcFile = join(tempDir, 'panel.zip');
      writeFileSync(srcFile, 'panel-backup-archive-data');
      await s3.uploadFile(srcFile, 'panel_backups/p1.zip');
      await s3.uploadText(
        '{"schema":"fcc_cloud_panel_backup_v1"}',
        'panel_backups/p1.zip.cloud-meta.json',
      );

      const metaKeys = await s3.listCloudMetaKeys();
      expect(metaKeys).toEqual(['panel_backups/p1.zip.cloud-meta.json']);

      const outPath = join(tempDir, 'panel-dl.zip');
      await s3.downloadFile('panel_backups/p1.zip', outPath);
      expect(readFileSync(outPath, 'utf-8')).toBe('panel-backup-archive-data');

      await s3.deletePrefix('panel_backups');
      expect(await s3.listCloudMetaKeys()).toEqual([]);
    } finally {
      await closeServer(server);
    }
  });

  it('TelegramStorageProvider splits large archives into .001/.002 volumes that concatenate identically', async () => {
    const uploadedParts: {
      fileName: string;
      caption: string;
      threadId: string | null;
      bytes: Buffer;
    }[] = [];

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url.endsWith('/getMe') || url.endsWith('/getChat')) {
            return new Response(
              JSON.stringify({ ok: true, result: { id: 1 } }),
              {
                status: 200,
              },
            );
          }
          if (url.endsWith('/sendDocument')) {
            const form = init?.body as FormData;
            const doc = form.get('document') as File;
            const arrBuf = await doc.arrayBuffer();
            const rawCap = form.get('caption');
            const rawThread = form.get('message_thread_id');
            uploadedParts.push({
              fileName: doc.name,
              caption: typeof rawCap === 'string' ? rawCap : '',
              threadId: typeof rawThread === 'string' ? rawThread : null,
              bytes: Buffer.from(arrBuf),
            });
            return new Response(
              JSON.stringify({
                ok: true,
                result: { message_id: 100 + uploadedParts.length },
              }),
              { status: 200 },
            );
          }
          return new Response('not found', { status: 404 });
        },
      );

    const tg = new TelegramStorageProvider('https://api.telegram.org', 2048);
    await tg.testConnection('123:TOKEN', '-100555', 42);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const bigPayload = Buffer.alloc(5000);
    for (let i = 0; i < bigPayload.length; i += 1) {
      bigPayload[i] = i % 251;
    }
    const bigFile = join(tempDir, 'big-save.zip');
    writeFileSync(bigFile, bigPayload);

    const res = await tg.uploadFile({
      botToken: '123:TOKEN',
      chatId: '-100555',
      topicId: 42,
      localPath: bigFile,
      fileName: 'big-save.zip',
      caption: 'Server backup',
    });

    expect(res.volumes).toBe(3);
    expect(res.messageIds).toEqual([101, 102, 103]);
    expect(uploadedParts.map((p) => p.fileName)).toEqual([
      'big-save.zip.001',
      'big-save.zip.002',
      'big-save.zip.003',
    ]);
    expect(uploadedParts.every((p) => p.threadId === '42')).toBe(true);
    expect(uploadedParts[0].caption).toContain('[1/3]');
    expect(uploadedParts[2].caption).toContain('[3/3]');

    const reassembled = Buffer.concat(uploadedParts.map((p) => p.bytes));
    expect(reassembled.equals(bigPayload)).toBe(true);
  });
});
