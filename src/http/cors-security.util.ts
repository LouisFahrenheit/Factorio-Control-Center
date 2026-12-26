import type { IncomingHttpHeaders } from 'http';
import type {
  CorsOptions,
  CorsOptionsDelegate,
} from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Request, Response, NextFunction } from 'express';

function normalizeHostValue(raw: string | string[] | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') return '';
  return first.split(',')[0].trim().toLowerCase();
}

function normalizeConfiguredHost(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  const withoutProto = trimmed.replace(/^https?:\/\//, '');
  const slashIdx = withoutProto.indexOf('/');
  return (
    slashIdx >= 0 ? withoutProto.slice(0, slashIdx) : withoutProto
  ).trim();
}

function stripPort(hostWithPort: string): string {
  if (!hostWithPort) return '';
  if (hostWithPort.startsWith('[')) {
    const end = hostWithPort.indexOf(']');
    return end >= 0 ? hostWithPort.slice(0, end + 1) : hostWithPort;
  }
  const idx = hostWithPort.indexOf(':');
  return idx >= 0 ? hostWithPort.slice(0, idx) : hostWithPort;
}

function parseAllowedOriginsEnv(rawEnv?: string): Set<string> {
  const out = new Set<string>();
  const raw = (rawEnv ?? process.env.CORS_ORIGINS ?? '').trim();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const item = part.trim().toLowerCase().replace(/\/+$/, '');
    if (item) out.add(item);
  }
  return out;
}

/**
 * Verifies whether a browser `Origin` header belongs to the panel's own host,
 * configured public host (env or Web UI setting), local dev server, or explicit
 * `CORS_ORIGINS` allowlist. Non-browser requests without an `Origin` header are
 * always permitted.
 */
export function isAllowedRequestOrigin(
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
  opts?: {
    corsOriginsEnv?: string;
    publicUrlEnv?: string;
    publicHostEnv?: string;
    configuredPublicUrl?: string;
    configuredPublicHost?: string;
    nodeEnv?: string;
  },
): boolean {
  const rawOrigin = headers['origin'];
  const originHeader = (
    Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin
  )?.trim();
  if (!originHeader) return true;

  const allowlist = parseAllowedOriginsEnv(opts?.corsOriginsEnv);
  if (allowlist.has('*')) return true;

  const normalizedOrigin = originHeader.toLowerCase().replace(/\/+$/, '');
  if (allowlist.has(normalizedOrigin)) return true;

  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const originHost = parsed.host.toLowerCase();
  const originHostname = parsed.hostname.toLowerCase();

  const reqHost = normalizeHostValue(headers['host']);
  if (
    reqHost &&
    (originHost === reqHost ||
      (stripPort(reqHost) === reqHost && originHostname === reqHost))
  ) {
    return true;
  }

  const forwardedHost = normalizeHostValue(headers['x-forwarded-host']);
  if (
    forwardedHost &&
    (originHost === forwardedHost ||
      originHostname === stripPort(forwardedHost))
  ) {
    return true;
  }

  for (const candidateRaw of [
    opts?.publicUrlEnv ?? process.env.PUBLIC_URL,
    opts?.configuredPublicUrl,
    opts?.publicHostEnv ?? process.env.PUBLIC_HOST,
    opts?.configuredPublicHost,
  ]) {
    const publicHost = normalizeConfiguredHost(candidateRaw);
    if (
      publicHost &&
      (originHost === publicHost || originHostname === stripPort(publicHost))
    ) {
      return true;
    }
  }

  const nodeEnv = (opts?.nodeEnv ?? process.env.NODE_ENV ?? '')
    .trim()
    .toLowerCase();
  if (
    nodeEnv !== 'production' &&
    (originHostname === 'localhost' ||
      originHostname === '127.0.0.1' ||
      originHostname === '[::1]')
  ) {
    return true;
  }

  return false;
}

export function createPanelCorsDelegate(
  getConfiguredPublicHost?: () => string,
): CorsOptionsDelegate<Request> {
  return (
    req: Request,
    callback: (err: Error | null, options: CorsOptions) => void,
  ) => {
    const allowed = isAllowedRequestOrigin(req.headers, {
      configuredPublicHost: getConfiguredPublicHost?.(),
    });
    callback(null, {
      origin: allowed,
      credentials: true,
      exposedHeaders: ['Content-Disposition', 'Content-Length'],
    });
  };
}

/**
 * Baseline HTTP security headers compatible with Vite chunks, data: QR codes,
 * and canvas/blob map previews.
 */
export function applySecurityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  const isSecure =
    req.secure ||
    normalizeHostValue(req.headers['x-forwarded-proto']) === 'https';
  if (isSecure) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains',
    );
  }
  next();
}
