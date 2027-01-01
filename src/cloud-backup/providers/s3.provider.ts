import { createHash, createHmac } from 'crypto';
import * as http from 'http';
import * as https from 'https';
import { isIP } from 'net';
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
import { hashFileSha256Stream } from '../cloud-backup-crypto.util';
import type { S3StorageConfig } from '../cloud-backup.types';
import type { UrlSafetyChecker } from './webdav.provider';

const REQUEST_TIMEOUT_MS = 120_000;
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

function normalizeKey(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .join('/');
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => rfc3986Encode(seg))
    .join('/');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf-8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

interface S3BufferResponse {
  statusCode: number;
  body: Buffer;
}

export class S3StorageProvider {
  private readonly endpointUrl: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly keyPrefix: string;
  private readonly usePathStyle: boolean;
  private readonly checkUrl: UrlSafetyChecker;

  constructor(
    cfg: S3StorageConfig,
    checkUrl: UrlSafetyChecker = (u) => assertSafeOutboundUrl(u),
  ) {
    const rawEndpoint = (cfg.endpoint || '').trim();
    const withProto = /^https?:\/\//i.test(rawEndpoint)
      ? rawEndpoint
      : `https://${rawEndpoint}`;
    this.endpointUrl = new URL(withProto);
    this.region = (cfg.region || 'auto').trim() || 'auto';
    this.bucket = (cfg.bucket || '').trim();
    this.accessKeyId = (cfg.accessKeyId || '').trim();
    this.secretAccessKey = (cfg.secretAccessKey || '').trim();
    this.keyPrefix = normalizeKey(cfg.prefix || '');
    const hostClean = this.endpointUrl.hostname.replace(/^\[|\]$/g, '');
    this.usePathStyle = Boolean(cfg.forcePathStyle) || isIP(hostClean) !== 0;
    this.checkUrl = checkUrl;
  }

  private fullKey(relKey: string): string {
    return [this.keyPrefix, normalizeKey(relKey)].filter(Boolean).join('/');
  }

  private stripPrefix(fullObjKey: string): string {
    const norm = normalizeKey(fullObjKey);
    if (!this.keyPrefix) return norm;
    if (norm === this.keyPrefix) return '';
    if (norm.startsWith(`${this.keyPrefix}/`)) {
      return norm.slice(this.keyPrefix.length + 1);
    }
    return norm;
  }

  private buildSignedRequest(
    method: string,
    objectKey: string,
    query: Record<string, string>,
    payloadSha256: string,
    extraHeaders: Record<string, string> = {},
    now = new Date(),
  ): { url: URL; headers: Record<string, string> } {
    const baseEndpointPath = normalizeKey(this.endpointUrl.pathname);
    const target = new URL(this.endpointUrl.toString());

    let rawPathParts: string[];
    if (this.usePathStyle) {
      rawPathParts = [baseEndpointPath, this.bucket, objectKey].filter(
        (p) => p.length > 0,
      );
    } else {
      target.hostname = `${this.bucket}.${this.endpointUrl.hostname}`;
      rawPathParts = [baseEndpointPath, objectKey].filter((p) => p.length > 0);
    }

    const canonicalUri = rawPathParts.length
      ? `/${encodeS3Path(rawPathParts.join('/'))}`
      : '/';
    target.pathname = canonicalUri;

    const sortedQueryKeys = Object.keys(query).sort();
    const canonicalQuery = sortedQueryKeys
      .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(query[k] ?? '')}`)
      .join('&');
    target.search = canonicalQuery ? `?${canonicalQuery}` : '';

    const { amzDate, dateStamp } = formatAmzDate(now);
    const hostHeader = target.port
      ? `${target.hostname}:${target.port}`
      : target.hostname;

    const headersToSign: Record<string, string> = {
      host: hostHeader,
      'x-amz-content-sha256': payloadSha256,
      'x-amz-date': amzDate,
    };
    for (const [hk, hv] of Object.entries(extraHeaders)) {
      headersToSign[hk.toLowerCase()] = hv.trim();
    }

    const signedHeaderNames = Object.keys(headersToSign).sort();
    const canonicalHeaders = signedHeaderNames
      .map((k) => `${k}:${headersToSign[k]}\n`)
      .join('');
    const signedHeadersStr = signedHeaderNames.join(';');

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeadersStr,
      payloadSha256,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning)
      .update(stringToSign, 'utf-8')
      .digest('hex');

    const authorization =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeadersStr}, Signature=${signature}`;

    const outHeaders: Record<string, string> = {
      ...extraHeaders,
      'x-amz-content-sha256': payloadSha256,
      'x-amz-date': amzDate,
      Authorization: authorization,
    };

    return { url: target, headers: outHeaders };
  }

  private async requestBuffer(
    method: string,
    objectKey: string,
    query: Record<string, string> = {},
    body?: Buffer,
    contentType?: string,
  ): Promise<S3BufferResponse> {
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const extra: Record<string, string> = {};
    if (contentType) extra['content-type'] = contentType;
    if (body) extra['content-length'] = String(body.length);

    const { url, headers } = this.buildSignedRequest(
      method,
      objectKey,
      query,
      payloadHash,
      extra,
    );
    await this.checkUrl(url.toString());
    const lib = url.protocol === 'https:' ? https : http;

    return new Promise<S3BufferResponse>((resolve, reject) => {
      const req = lib.request(
        url,
        {
          method,
          headers,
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
        req.destroy(new Error('s3_timeout'));
      });
      req.on('error', reject);
      if (body) req.end(body);
      else req.end();
    });
  }

  async testConnection(): Promise<void> {
    if (!this.bucket || !this.accessKeyId || !this.secretAccessKey) {
      throw new Error('cloud_storage_invalid_config');
    }
    const query: Record<string, string> = {
      'list-type': '2',
      'max-keys': '1',
    };
    if (this.keyPrefix) {
      query.prefix = `${this.keyPrefix}/`;
    }
    const res = await this.requestBuffer('GET', '', query);
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    if (res.statusCode === 401 || res.statusCode === 403) {
      throw new Error('cloud_storage_auth_failed');
    }
    if (res.statusCode === 404) {
      throw new Error('s3_bucket_not_found');
    }
    throw new Error(`s3_http_${res.statusCode}`);
  }

  async uploadFile(localPath: string, remoteRelKey: string): Promise<void> {
    const key = this.fullKey(remoteRelKey);
    const size = statSync(localPath).size;
    const fileSha256 = await hashFileSha256Stream(localPath);
    const { url, headers } = this.buildSignedRequest(
      'PUT',
      key,
      {},
      fileSha256,
      {
        'content-type': 'application/octet-stream',
        'content-length': String(size),
      },
    );
    await this.checkUrl(url.toString());
    const lib = url.protocol === 'https:' ? https : http;

    await new Promise<void>((resolve, reject) => {
      const req = lib.request(
        url,
        {
          method: 'PUT',
          headers,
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
              reject(new Error(`s3_put_${code}`));
            }
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('s3_timeout'));
      });
      req.on('error', reject);
      const rs = createReadStream(localPath);
      rs.on('error', (err) => req.destroy(err));
      rs.pipe(req);
    });
  }

  async uploadText(content: string, remoteRelKey: string): Promise<void> {
    const key = this.fullKey(remoteRelKey);
    const res = await this.requestBuffer(
      'PUT',
      key,
      {},
      Buffer.from(content, 'utf-8'),
      'application/json; charset=utf-8',
    );
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    if (res.statusCode === 401 || res.statusCode === 403) {
      throw new Error('cloud_storage_auth_failed');
    }
    throw new Error(`s3_put_${res.statusCode}`);
  }

  async downloadFile(
    remoteRelKey: string,
    localDestPath: string,
  ): Promise<void> {
    const key = this.fullKey(remoteRelKey);
    const { url, headers } = this.buildSignedRequest(
      'GET',
      key,
      {},
      EMPTY_SHA256,
    );
    await this.checkUrl(url.toString());
    mkdirSync(dirname(localDestPath), { recursive: true });
    const tmpPath = `${localDestPath}.dl.tmp`;
    const lib = url.protocol === 'https:' ? https : http;

    try {
      await new Promise<void>((resolve, reject) => {
        const req = lib.request(
          url,
          {
            method: 'GET',
            headers,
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
              reject(new Error(`s3_get_${code}`));
              return;
            }
            const ws = createWriteStream(tmpPath);
            pipeline(res, ws).then(resolve).catch(reject);
          },
        );
        req.on('timeout', () => {
          req.destroy(new Error('s3_timeout'));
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

  async downloadText(remoteRelKey: string): Promise<string> {
    const key = this.fullKey(remoteRelKey);
    const res = await this.requestBuffer('GET', key);
    if (res.statusCode === 404) {
      throw new Error('cloud_backup_remote_missing');
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`s3_get_${res.statusCode}`);
    }
    return res.body.toString('utf-8');
  }

  async deleteKey(remoteRelKey: string): Promise<void> {
    const key = this.fullKey(remoteRelKey);
    const res = await this.requestBuffer('DELETE', key);
    if (
      res.statusCode === 200 ||
      res.statusCode === 204 ||
      res.statusCode === 404
    ) {
      return;
    }
    throw new Error(`s3_delete_${res.statusCode}`);
  }

  async listKeysUnderPrefix(relPrefix = ''): Promise<string[]> {
    const fullPrefix = this.fullKey(relPrefix);
    const prefixParam = fullPrefix ? `${fullPrefix}/` : '';
    const keys: string[] = [];
    let continuationToken = '';

    for (let page = 0; page < 50; page += 1) {
      const query: Record<string, string> = {
        'list-type': '2',
        'max-keys': '1000',
      };
      if (prefixParam) query.prefix = prefixParam;
      if (continuationToken) query['continuation-token'] = continuationToken;

      const res = await this.requestBuffer('GET', '', query);
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw new Error(`s3_list_${res.statusCode}`);
      }

      const xml = res.body.toString('utf-8');
      const contentBlocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
      for (const block of contentBlocks) {
        const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
        if (!keyMatch) continue;
        const decodedKey = decodeXmlEntities(keyMatch[1].trim());
        const rel = this.stripPrefix(decodedKey);
        if (rel) keys.push(rel);
      }

      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      if (!truncated) break;
      const nextMatch =
        /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
      if (!nextMatch) break;
      continuationToken = decodeXmlEntities(nextMatch[1].trim());
      if (!continuationToken) break;
    }

    return keys;
  }

  async deletePrefix(relPrefix: string): Promise<void> {
    const keys = await this.listKeysUnderPrefix(relPrefix);
    for (const relKey of keys) {
      await this.deleteKey(relKey);
    }
  }

  async listCloudMetaKeys(relPrefix = ''): Promise<string[]> {
    const allKeys = await this.listKeysUnderPrefix(relPrefix);
    return allKeys.filter((k) => k.endsWith('.cloud-meta.json'));
  }
}
