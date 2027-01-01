import * as http from 'http';
import * as https from 'https';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'fs';
import { dirname } from 'path';
import { pipeline } from 'stream/promises';
import { assertSafeOutboundUrl } from '../../common/url-guard';
import type { WebDavStorageConfig } from '../cloud-backup.types';

export type UrlSafetyChecker = (rawUrl: string) => Promise<void>;

const REQUEST_TIMEOUT_MS = 120_000;

function normalizeSlashes(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .join('/');
}

function encodePathSegments(relPath: string): string {
  const clean = normalizeSlashes(relPath);
  if (!clean) return '';
  return clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

interface HttpBufferResponse {
  statusCode: number;
  body: Buffer;
}

export class WebDavStorageProvider {
  private readonly baseUrl: URL;
  private readonly basePathPrefix: string;
  private readonly authHeader: string;
  private readonly checkUrl: UrlSafetyChecker;

  constructor(
    private readonly cfg: WebDavStorageConfig,
    checkUrl: UrlSafetyChecker = (u) => assertSafeOutboundUrl(u),
  ) {
    const rawUrl = (cfg.url || '').trim().replace(/\/+$/, '');
    this.baseUrl = new URL(rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`);
    const baseUrlPath = normalizeSlashes(this.baseUrl.pathname);
    const extraBase = normalizeSlashes(cfg.basePath || '');
    this.basePathPrefix = [baseUrlPath, extraBase].filter(Boolean).join('/');
    const token = Buffer.from(
      `${cfg.username || ''}:${cfg.password || ''}`,
      'utf-8',
    ).toString('base64');
    this.authHeader = `Basic ${token}`;
    this.checkUrl = checkUrl;
  }

  private buildUrl(relPath = '', trailingSlash = false): URL {
    const encodedBase = encodePathSegments(this.basePathPrefix);
    const encodedRel = encodePathSegments(relPath);
    const joined = [encodedBase, encodedRel].filter(Boolean).join('/');
    const pathname = joined ? `/${joined}${trailingSlash ? '/' : ''}` : '/';
    const target = new URL(this.baseUrl.toString());
    target.pathname = pathname;
    target.search = '';
    return target;
  }

  private async requestBuffer(
    method: string,
    url: URL,
    headers: Record<string, string> = {},
    body?: Buffer,
  ): Promise<HttpBufferResponse> {
    await this.checkUrl(url.toString());
    const lib = url.protocol === 'https:' ? https : http;

    return new Promise<HttpBufferResponse>((resolve, reject) => {
      const req = lib.request(
        url,
        {
          method,
          headers: {
            Authorization: this.authHeader,
            ...headers,
            ...(body ? { 'Content-Length': String(body.length) } : {}),
          },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
            });
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('webdav_timeout'));
      });
      req.on('error', reject);
      if (body) req.end(body);
      else req.end();
    });
  }

  async testConnection(): Promise<void> {
    const rootUrl = this.buildUrl('', true);
    const res = await this.requestBuffer('PROPFIND', rootUrl, {
      Depth: '0',
    });
    if (res.statusCode === 200 || res.statusCode === 207) return;
    if (res.statusCode === 404) {
      await this.ensureDir('');
      const retry = await this.requestBuffer('PROPFIND', rootUrl, {
        Depth: '0',
      });
      if (retry.statusCode === 200 || retry.statusCode === 207) return;
      throw new Error(`webdav_http_${retry.statusCode}`);
    }
    if (res.statusCode === 401 || res.statusCode === 403) {
      throw new Error('cloud_storage_auth_failed');
    }
    throw new Error(`webdav_http_${res.statusCode}`);
  }

  async ensureDir(relDir: string): Promise<void> {
    const baseParts = normalizeSlashes(this.baseUrl.pathname)
      .split('/')
      .filter(Boolean);
    const extraParts = [
      ...normalizeSlashes(this.cfg.basePath || '').split('/'),
      ...normalizeSlashes(relDir).split('/'),
    ].filter(Boolean);

    let accum = baseParts.map((s) => encodeURIComponent(s)).join('/');
    for (const seg of extraParts) {
      accum = [accum, encodeURIComponent(seg)].filter(Boolean).join('/');
      const colUrl = new URL(this.baseUrl.toString());
      colUrl.pathname = `/${accum}/`;
      colUrl.search = '';
      const res = await this.requestBuffer('MKCOL', colUrl);
      if (
        res.statusCode === 201 ||
        res.statusCode === 200 ||
        res.statusCode === 204 ||
        res.statusCode === 405
      ) {
        continue;
      }
      if (res.statusCode === 401 || res.statusCode === 403) {
        throw new Error('cloud_storage_auth_failed');
      }
      const probe = await this.requestBuffer('PROPFIND', colUrl, {
        Depth: '0',
      });
      if (probe.statusCode !== 200 && probe.statusCode !== 207) {
        throw new Error(`webdav_mkcol_${res.statusCode}`);
      }
    }
  }

  async uploadFile(localPath: string, remoteRelPath: string): Promise<void> {
    const cleanRel = normalizeSlashes(remoteRelPath);
    const slashIdx = cleanRel.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? cleanRel.slice(0, slashIdx) : '';
    await this.ensureDir(parentDir);

    const targetUrl = this.buildUrl(cleanRel, false);
    await this.checkUrl(targetUrl.toString());
    const size = statSync(localPath).size;
    const lib = targetUrl.protocol === 'https:' ? https : http;

    await new Promise<void>((resolve, reject) => {
      const req = lib.request(
        targetUrl,
        {
          method: 'PUT',
          headers: {
            Authorization: this.authHeader,
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(size),
          },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => {
          const code = res.statusCode ?? 0;
          res.resume();
          res.on('end', () => {
            if (code >= 200 && code < 300) {
              resolve();
            } else if (code === 401 || code === 403) {
              reject(new Error('cloud_storage_auth_failed'));
            } else {
              reject(new Error(`webdav_put_${code}`));
            }
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('webdav_timeout'));
      });
      req.on('error', reject);
      const rs = createReadStream(localPath);
      rs.on('error', (err) => req.destroy(err));
      rs.pipe(req);
    });
  }

  async uploadText(content: string, remoteRelPath: string): Promise<void> {
    const cleanRel = normalizeSlashes(remoteRelPath);
    const slashIdx = cleanRel.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? cleanRel.slice(0, slashIdx) : '';
    await this.ensureDir(parentDir);

    const targetUrl = this.buildUrl(cleanRel, false);
    const res = await this.requestBuffer(
      'PUT',
      targetUrl,
      { 'Content-Type': 'application/json; charset=utf-8' },
      Buffer.from(content, 'utf-8'),
    );
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    if (res.statusCode === 401 || res.statusCode === 403) {
      throw new Error('cloud_storage_auth_failed');
    }
    throw new Error(`webdav_put_${res.statusCode}`);
  }

  async downloadFile(
    remoteRelPath: string,
    localDestPath: string,
  ): Promise<void> {
    const targetUrl = this.buildUrl(remoteRelPath, false);
    await this.checkUrl(targetUrl.toString());
    mkdirSync(dirname(localDestPath), { recursive: true });
    const tmpPath = `${localDestPath}.dl.tmp`;
    const lib = targetUrl.protocol === 'https:' ? https : http;

    try {
      await new Promise<void>((resolve, reject) => {
        const req = lib.request(
          targetUrl,
          {
            method: 'GET',
            headers: { Authorization: this.authHeader },
            timeout: REQUEST_TIMEOUT_MS,
          },
          (res) => {
            const code = res.statusCode ?? 0;
            if (code === 404) {
              res.resume();
              reject(new Error('cloud_backup_remote_missing'));
              return;
            }
            if (code < 200 || code >= 300) {
              res.resume();
              reject(new Error(`webdav_get_${code}`));
              return;
            }
            const ws = createWriteStream(tmpPath);
            pipeline(res, ws).then(resolve).catch(reject);
          },
        );
        req.on('timeout', () => {
          req.destroy(new Error('webdav_timeout'));
        });
        req.on('error', reject);
        req.end();
      });
      renameSync(tmpPath, localDestPath);
    } catch (err: unknown) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  async downloadText(remoteRelPath: string): Promise<string> {
    const targetUrl = this.buildUrl(remoteRelPath, false);
    const res = await this.requestBuffer('GET', targetUrl);
    if (res.statusCode === 404) {
      throw new Error('cloud_backup_remote_missing');
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`webdav_get_${res.statusCode}`);
    }
    return res.body.toString('utf-8');
  }

  async deletePath(remoteRelPath: string, isDir = false): Promise<void> {
    const targetUrl = this.buildUrl(remoteRelPath, isDir);
    const res = await this.requestBuffer('DELETE', targetUrl);
    if (
      res.statusCode === 200 ||
      res.statusCode === 204 ||
      res.statusCode === 404
    ) {
      return;
    }
    throw new Error(`webdav_delete_${res.statusCode}`);
  }

  async listCloudMetaPaths(relDir = ''): Promise<string[]> {
    const found: string[] = [];
    const visited = new Set<string>();
    const rootDecodedPrefix = this.basePathPrefix
      ? `/${this.basePathPrefix}`
      : '';

    const walk = async (curRel: string, depth: number): Promise<void> => {
      if (depth > 5) return;
      const normCur = normalizeSlashes(curRel);
      if (visited.has(normCur)) return;
      visited.add(normCur);

      const dirUrl = this.buildUrl(normCur, true);
      const res = await this.requestBuffer('PROPFIND', dirUrl, {
        Depth: '1',
      });
      if (res.statusCode === 404) return;
      if (res.statusCode !== 200 && res.statusCode !== 207) {
        throw new Error(`webdav_propfind_${res.statusCode}`);
      }

      const xml = res.body.toString('utf-8');
      const responseBlocks =
        xml.match(/<(?:\w+:)?response\b[\s\S]*?<\/(?:\w+:)?response>/gi) ?? [];
      const selfPathDecoded = decodeURIComponent(dirUrl.pathname).replace(
        /\/+$/,
        '',
      );

      for (const block of responseBlocks) {
        const hrefMatch =
          /<(?:\w+:)?href\b[^>]*>([\s\S]*?)<\/(?:\w+:)?href>/i.exec(block);
        if (!hrefMatch) continue;
        const rawHref = decodeXmlEntities(hrefMatch[1].trim());
        let hrefPathname = rawHref;
        if (/^https?:\/\//i.test(rawHref)) {
          try {
            hrefPathname = new URL(rawHref).pathname;
          } catch {
            continue;
          }
        }
        const decodedPath = decodeURIComponent(hrefPathname);
        const trimmedNoSlash = decodedPath.replace(/\/+$/, '');
        if (trimmedNoSlash === selfPathDecoded) continue;

        let relFromBase = trimmedNoSlash;
        if (
          rootDecodedPrefix &&
          relFromBase.toLowerCase().startsWith(rootDecodedPrefix.toLowerCase())
        ) {
          relFromBase = relFromBase.slice(rootDecodedPrefix.length);
        }
        relFromBase = normalizeSlashes(relFromBase);
        if (!relFromBase) continue;

        const isCollection =
          /<(?:\w+:)?collection\b/i.test(block) || decodedPath.endsWith('/');
        if (isCollection) {
          await walk(relFromBase, depth + 1);
        } else if (relFromBase.endsWith('.cloud-meta.json')) {
          found.push(relFromBase);
        }
      }
    };

    await walk(relDir, 0);
    return found;
  }
}
