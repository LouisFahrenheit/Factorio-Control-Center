import type { InstanceItem } from '../../types/instance';

export type PublicTranslateFn = (
  key: string,
  ...args: (string | number)[]
) => string;

export interface PublicServerModItem {
  name: string;
  title: string;
  version?: string;
}

export interface PublicModsModalState {
  id: string;
  name: string;
  mods: PublicServerModItem[];
}

export interface PublicPlayersModalState {
  id: string;
  name: string;
  players: string[];
}

export type ContactLinkKind = 'discord' | 'telegram' | 'github' | 'web';

export function detectContactLinkKind(url: string): ContactLinkKind {
  const norm = url.toLowerCase();
  if (norm.includes('discord')) return 'discord';
  if (norm.includes('t.me') || norm.includes('telegram')) return 'telegram';
  if (norm.includes('github')) return 'github';
  return 'web';
}

export function isSafeContactLink(url: string | null | undefined): boolean {
  return Boolean(url && /^(https?:\/\/|mailto:)/i.test(url));
}

export function buildPublicConnectAddress(
  server: Pick<InstanceItem, 'publicConnectionAddress' | 'ip' | 'port'>,
  currentHostname: string,
): { connectStr: string; steamUrl: string } {
  const host =
    server.publicConnectionAddress ||
    (server.ip === '0.0.0.0' ||
    server.ip === '127.0.0.1' ||
    server.ip === 'localhost'
      ? currentHostname
      : server.ip);
  const connectStr = `${host}:${server.port}`;
  const steamUrl = `steam://run/427520//--mp-connect%20${encodeURIComponent(connectStr)}/`;
  return { connectStr, steamUrl };
}

export function filterPublicServerMods(
  mods: PublicServerModItem[],
  query: string,
): PublicServerModItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return mods;
  return mods.filter(
    (m) =>
      m.name.toLowerCase().includes(q) ||
      Boolean(m.title && m.title.toLowerCase().includes(q)),
  );
}

export function combinePublicServerDescriptions(
  publicDescription?: string | null,
  serverSettingsDesc?: string | null,
): string {
  const pubDesc = String(publicDescription || '').trim();
  const srvDesc = String(serverSettingsDesc || '').trim();
  if (pubDesc && srvDesc && pubDesc !== srvDesc) {
    return `${pubDesc}\n\n${srvDesc}`;
  }
  return pubDesc || srvDesc;
}
