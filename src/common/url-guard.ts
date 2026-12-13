import { lookup } from 'dns/promises';
import { isIP } from 'net';

type LookupFn = (host: string) => Promise<{ address: string }[]>;

const defaultLookup: LookupFn = (host) => lookup(host, { all: true });

/** Loopback, link-local (incl. cloud metadata 169.254.169.254) and unspecified addresses. */
export function isBlockedOutboundAddress(rawAddress: string): boolean {
  let ip = rawAddress.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1];

  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 127 || a === 0 || (a === 169 && b === 254);
  }
  if (isIP(ip) === 6) {
    return (
      ip === '::1' || ip === '::' || /^fe[89ab][0-9a-f]:/.test(ip) // fe80::/10
    );
  }
  return false;
}

/**
 * Validates a user-supplied outbound URL (webhooks). Only http(s) is allowed and the
 * host must not resolve to loopback or link-local addresses. Private LAN ranges stay
 * allowed so self-hosted receivers on the local network keep working.
 * Callers must also disable redirects when fetching.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  resolve: LookupFn = defaultLookup,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('invalid_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('url_scheme_not_allowed');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [{ address: host }]
    : await resolve(host).catch(() => {
        throw new Error('url_host_unresolvable');
      });
  if (addresses.some((a) => isBlockedOutboundAddress(a.address))) {
    throw new Error('url_target_not_allowed');
  }
}

const CONTACT_LINK_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

/**
 * Validates a public contact link URL. Returns `''` when blank, the trimmed URL
 * when its scheme is `https:`, `http:`, or `mailto:`, and `null` otherwise.
 */
export function sanitizeContactLinkUrl(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (!CONTACT_LINK_PROTOCOLS.has(parsed.protocol)) return null;
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.hostname
    ) {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}
