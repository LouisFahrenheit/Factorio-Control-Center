import type { InstanceItem } from '../types/instance';

export type InstanceSortColumn =
  | 'name'
  | 'type'
  | 'port'
  | 'rconPort'
  | 'version'
  | 'save'
  | 'mods'
  | 'online'
  | 'uptime'
  | 'status';

const STATUS_SORT_ORDER: Record<string, number> = {
  running: 0,
  starting: 1,
  auto_restarting: 2,
  stopping: 3,
  restoring: 4,
  maintenance: 5,
  maintenance_manual: 6,
  ready: 7,
  missing: 8,
  error: 9,
};

export function formatInstanceRowStatusLabel(
  item: InstanceItem,
  statusRaw: string,
  nowMs: number,
  t: (key: string, ...args: (string | number)[]) => string,
): string {
  if (statusRaw === 'auto_restarting') {
    const att = Number(item.watchdogAttempt || 0);
    const maxAtt = Number(item.watchdogMaxAttempts || 3);
    const nextAt = Number(item.watchdogNextAt || 0);
    if (att > 0 && nextAt > 0) {
      const remSec = Math.max(0, Math.ceil((nextAt - nowMs) / 1000));
      return t('status_auto_restarting_timer', att, maxAtt, remSec);
    }
    if (att > 0) {
      return t('status_auto_restarting_attempt', att, maxAtt);
    }
    return t('instances_status_auto_restarting');
  }
  return t('instances_status_' + String(statusRaw || 'ready'));
}

export function instanceSortDefaultAsc(col: InstanceSortColumn): boolean {
  if (col === 'online' || col === 'uptime' || col === 'mods') return false;
  return true;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

function compareNumber(a: number, b: number): number {
  return a - b;
}

function statusSortKey(status: string): number {
  return STATUS_SORT_ORDER[status] ?? 99;
}

export function resolveInstanceDisplaySave(it: InstanceItem): string {
  const active = String(it.activeSave ?? '').trim();
  if (it.activeSave !== undefined) {
    return active && active !== 'latest' ? active : '';
  }
  const launch = String(it.launchSave ?? '').trim();
  return launch && launch !== 'latest' ? launch : '';
}

export function filterInstanceRows(
  rows: InstanceItem[],
  query: string,
  getEffectiveStatus: (item: InstanceItem) => string,
  t: (key: string) => string,
  statusFilter = 'all',
): InstanceItem[] {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const filter = String(statusFilter || 'all')
    .trim()
    .toLowerCase();

  return rows.filter((it) => {
    const rawStatus = String(getEffectiveStatus(it) || 'ready').toLowerCase();

    if (filter !== 'all') {
      if (filter === 'ready') {
        if (rawStatus !== 'ready' && rawStatus !== 'stopped') return false;
      } else if (filter === 'maintenance') {
        if (rawStatus !== 'maintenance' && rawStatus !== 'maintenance_manual') {
          return false;
        }
      } else if (rawStatus !== filter) {
        return false;
      }
    }

    if (!q) return true;

    const statusText = t('instances_status_' + rawStatus).toLowerCase();
    const typeText = t(
      it.isHybridHeadless
        ? 'instances_type_hybrid'
        : 'instances_type_standalone',
    ).toLowerCase();
    const resolvedSave = resolveInstanceDisplaySave(it);
    const haystack = [
      it.name,
      it.port,
      it.rconPort,
      it.gameVersion,
      resolvedSave,
      it.serverPath,
      it.ip,
      rawStatus,
      statusText,
      typeText,
    ]
      .map((x) => String(x || '').toLowerCase())
      .join('\0');
    return haystack.includes(q);
  });
}

export function sortInstanceRows(
  rows: InstanceItem[],
  col: InstanceSortColumn,
  asc: boolean,
  getEffectiveStatus: (item: InstanceItem) => string,
): InstanceItem[] {
  const dir = asc ? 1 : -1;
  const sorted = [...rows];
  sorted.sort((a, b) => {
    let cmp = 0;
    switch (col) {
      case 'name':
        cmp = compareText(String(a.name || ''), String(b.name || ''));
        break;
      case 'type':
        cmp = compareNumber(
          a.isHybridHeadless ? 1 : 0,
          b.isHybridHeadless ? 1 : 0,
        );
        break;
      case 'port':
        cmp = compareNumber(Number(a.port) || 0, Number(b.port) || 0);
        break;
      case 'rconPort':
        cmp = compareNumber(Number(a.rconPort) || 0, Number(b.rconPort) || 0);
        break;
      case 'version':
        cmp = compareText(
          String(a.gameVersion || ''),
          String(b.gameVersion || ''),
        );
        break;
      case 'save': {
        const as = resolveInstanceDisplaySave(a);
        const bs = resolveInstanceDisplaySave(b);
        cmp = compareText(as, bs);
        break;
      }
      case 'mods':
        cmp = compareNumber(Number(a.modsCount) || 0, Number(b.modsCount) || 0);
        break;
      case 'online':
        cmp = compareNumber(
          Number(a.onlineCount) || 0,
          Number(b.onlineCount) || 0,
        );
        break;
      case 'uptime': {
        const au = typeof a.uptimeSeconds === 'number' ? a.uptimeSeconds : -1;
        const bu = typeof b.uptimeSeconds === 'number' ? b.uptimeSeconds : -1;
        cmp = compareNumber(au, bu);
        break;
      }
      case 'status':
        cmp = compareNumber(
          statusSortKey(String(getEffectiveStatus(a) || 'ready')),
          statusSortKey(String(getEffectiveStatus(b) || 'ready')),
        );
        break;
      default:
        cmp = 0;
    }
    if (cmp === 0)
      cmp = compareText(String(a.name || ''), String(b.name || ''));
    return cmp * dir;
  });
  return sorted;
}
