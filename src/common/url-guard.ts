import { lookup } from 'dns/promises';
import { isIP } from 'net';

type LookupFn = (host: string) => Promise<{ address: string }[]>;

const defaultLookup: LookupFn = (host) => lookup(host, { all: true });

function isBlockedIpv4Octets(a: number, b: number): boolean {
  return a === 127 || a === 0 || (a === 169 && b === 254);
}

function extractEmbeddedIpv4FromIpv6(
  ip: string,
): [number, number, number, number] | null {
  const dotted =
    /^(?:::ffff:|::)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (dotted) {
    return [
      Number(dotted[1]),
      Number(dotted[2]),
      Number(dotted[3]),
      Number(dotted[4]),
    ];
  }

  // RFC 5952 canonical hex form produced by WHATWG URL (e.g. ::ffff:7f00:1, ::7f00:1, 64:ff9b::7f00:1)
  const hexMapped =
    /^(?:::ffff:|::|0:0:0:0:0:ffff:|0:0:0:0:0:0:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(
      ip,
    );
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }

  const nat64Dotted =
    /^64:ff9b::(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (nat64Dotted) {
    return [
      Number(nat64Dotted[1]),
      Number(nat64Dotted[2]),
      Number(nat64Dotted[3]),
      Number(nat64Dotted[4]),
    ];
  }

  return null;
}

/** Loopback, link-local (incl. cloud metadata 169.254.169.254 / fd00:ec2::254) and unspecified addresses. */
export function isBlockedOutboundAddress(rawAddress: string): boolean {
  let ip = rawAddress.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);

  const embeddedV4 = extractEmbeddedIpv4FromIpv6(ip);
  if (embeddedV4) {
    return isBlockedIpv4Octets(embeddedV4[0], embeddedV4[1]);
  }

  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return isBlockedIpv4Octets(a, b);
  }
  if (isIP(ip) === 6) {
    if (ip === '::1' || ip === '::' || /^fe[89ab][0-9a-f]:/.test(ip)) {
      return true;
    }
    // AWS EC2 IPv6 Instance Metadata Service (fd00:ec2::254)
    if (ip === 'fd00:ec2::254' || ip.startsWith('fd00:ec2:')) {
      return true;
    }
    return false;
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
