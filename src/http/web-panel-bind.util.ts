import { trimHost, trimPort } from '../common/trim.util';
import type { WebPanelIni } from '../config/fcc-config.service';

export interface WebPanelRuntimeSnapshot {
  listenHost: string;
  bindPort: number;
  tlsEnabled: boolean;
  tlsCertfile: string;
  tlsKeyfile: string;
  tlsKeyPassword: string;
}

/** Unix non-root cannot bind ports below 1024 without capabilities. */
export function unixNonRootNoPrivilegedBind(): boolean {
  if (process.platform === 'win32') return false;
  const uid = process.getuid?.();
  return uid !== undefined && uid !== 0;
}

export function webPanelTlsEffective(wp: WebPanelIni): boolean {
  return !!wp.tls_enabled;
}

export interface ParsedPublicUrl {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  origin: string;
  url: string;
}

/**
 * Parses an HTTP(S) PUBLIC_URL value into normalized scheme, host, port, and origin.
 * Returns null when empty or invalid.
 */
export function parsePublicUrl(
  raw: string | undefined,
): ParsedPublicUrl | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) return null;

  const scheme: 'http' | 'https' =
    parsed.protocol === 'https:' ? 'https' : 'http';
  let port = scheme === 'https' ? 443 : 80;
  if (parsed.port) {
    const p = parseInt(parsed.port, 10);
    if (!Number.isFinite(p) || p < 1 || p > 65535) return null;
    port = p;
  }

  const isDefaultPort =
    (scheme === 'http' && port === 80) || (scheme === 'https' && port === 443);
  const origin = `${scheme}://${host}${isDefaultPort ? '' : `:${port}`}`;
  return {
    scheme,
    host,
    port,
    origin,
    url: `${origin}/`,
  };
}

/** Effective TCP bind port from [web_panel]. */
export function resolveBindPort(wp: WebPanelIni): number {
  return trimPort(wp.listen_port, 8080);
}

export function resolveDisplayScheme(wp: WebPanelIni): 'http' | 'https' {
  const parsed = parsePublicUrl(wp.public_url);
  if (parsed) return parsed.scheme;
  if (wp.tls_enabled) return 'https';
  const pubHost = String(wp.public_host || '').trim();
  const pubPort = String(wp.public_port ?? '').trim();
  if (pubHost && pubPort === '443') return 'https';
  return 'http';
}

export function resolveDisplayPort(wp: WebPanelIni, bindPort: number): number {
  const parsed = parsePublicUrl(wp.public_url);
  if (parsed) return parsed.port;
  const pub = String(wp.public_port ?? '').trim();
  if (pub) {
    const p = parseInt(pub, 10);
    if (Number.isFinite(p) && p >= 1 && p <= 65535) return p;
  }
  return bindPort;
}

export function resolveDisplayHost(wp: WebPanelIni): string {
  const parsed = parsePublicUrl(wp.public_url);
  if (parsed) return parsed.host;
  const pub = String(wp.public_host || '').trim();
  if (pub) return pub;
  const host = trimHost(wp.listen_host);
  return host === '0.0.0.0' ? '127.0.0.1' : host;
}

export function resolveDisplayUrl(wp: WebPanelIni, bindPort: number): string {
  const parsed = parsePublicUrl(wp.public_url);
  if (parsed) return parsed.url;
  const scheme = resolveDisplayScheme(wp);
  const urlHost = resolveDisplayHost(wp);
  const urlPort = resolveDisplayPort(wp, bindPort);
  const portSuffix =
    (urlPort === 80 && scheme === 'http') ||
    (urlPort === 443 && scheme === 'https')
      ? ''
      : `:${urlPort}`;
  return `${scheme}://${urlHost}${portSuffix}/`;
}

export function captureRuntimeSnapshot(
  wp: WebPanelIni,
): WebPanelRuntimeSnapshot {
  return {
    listenHost: trimHost(wp.listen_host),
    bindPort: resolveBindPort(wp),
    tlsEnabled: webPanelTlsEffective(wp),
    tlsCertfile: String(wp.tls_certfile || '').trim(),
    tlsKeyfile: String(wp.tls_keyfile || '').trim(),
    tlsKeyPassword: String(wp.tls_key_password || ''),
  };
}

export function runtimeNeedsRestart(
  prev: WebPanelRuntimeSnapshot,
  wp: WebPanelIni,
): boolean {
  const next = captureRuntimeSnapshot(wp);
  return (
    prev.listenHost !== next.listenHost ||
    prev.bindPort !== next.bindPort ||
    prev.tlsEnabled !== next.tlsEnabled ||
    prev.tlsCertfile !== next.tlsCertfile ||
    prev.tlsKeyfile !== next.tlsKeyfile ||
    prev.tlsKeyPassword !== next.tlsKeyPassword
  );
}

export function customBindPortRequiresElevation(
  wp: WebPanelIni,
  bindPort: number,
): boolean {
  return unixNonRootNoPrivilegedBind() && bindPort < 1024;
}
