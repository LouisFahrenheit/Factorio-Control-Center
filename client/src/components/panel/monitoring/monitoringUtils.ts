export function formatElapsedGameTime(
  totalSeconds: number | null | undefined,
  showDays: boolean,
): string {
  if (totalSeconds === null || totalSeconds === undefined || totalSeconds < 0) {
    return '00:00:00';
  }
  const sec = Math.floor(totalSeconds % 60);
  const min = Math.floor((totalSeconds / 60) % 60);
  const totalHours = Math.floor(totalSeconds / 3600);

  const pad = (n: number) => String(n).padStart(2, '0');

  if (showDays && totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return `${days}д ${pad(remHours)}:${pad(min)}:${pad(sec)}`;
  }

  return `${pad(totalHours)}:${pad(min)}:${pad(sec)}`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds < 0) return '';
  if (seconds < 60) return `${Math.round(seconds)}с`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return s > 0 ? `${m}м ${s}с` : `${m}м`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}ч ${remM}м` : `${h}ч`;
}

export function formatTechName(
  name: string | undefined,
  level?: number,
  localisedName?: string,
): string {
  if (localisedName && localisedName.trim()) {
    const trimmed = localisedName.trim();
    if (typeof level === 'number' && level > 1) {
      return `${trimmed} ${level}`;
    }
    return trimmed;
  }
  if (!name) return '';
  let clean = name;
  if (typeof level === 'number') {
    if (/-\d+$/.test(clean)) {
      clean = clean.replace(/-\d+$/, `-${level}`);
    } else {
      clean = `${clean}-${level}`;
    }
  }
  return clean
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function isMetricsModName(name?: string): boolean {
  if (!name) return false;
  const n = name.trim().toLowerCase();
  return (
    n === 'fcc-metrics' ||
    n === 'factorio-control-center-metrics' ||
    n === 'fcc_metrics' ||
    n.startsWith('fcc-metrics') ||
    n.startsWith('factorio-control-center-metrics') ||
    n.startsWith('fcc_metrics')
  );
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}
