import { useEffect, useRef } from 'react';
import { getToken } from '../api/client';
import { getLocalLanguageOverride } from '../i18n/locale';
import type { AppHealthDiagnostics } from '../lib/systemReport';
import { playAccessGrantedAnimation } from '../theme/loginGranted';

export { playAccessGrantedAnimation };

function preferredUiLanguage(): string {
  const localOverride = getLocalLanguageOverride();
  if (localOverride) return localOverride;
  return (
    String(document.documentElement.getAttribute('lang') || 'en').trim() || 'en'
  );
}

export function useLoginClock(active: boolean) {
  const clockRef = useRef<HTMLSpanElement>(null);
  const formatRef = useRef<Intl.DateTimeFormat | null>(null);

  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (!clockRef.current) return;
      if (!formatRef.current) {
        formatRef.current = new Intl.DateTimeFormat(preferredUiLanguage(), {
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
        });
      }
      clockRef.current.textContent = formatRef.current.format(new Date());
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [active]);

  return clockRef;
}

export interface AppHealthPayload {
  ok?: boolean;
  version?: string;
  build?: string;
  host_os?: 'windows' | 'linux' | 'unix' | string;
  is_docker?: boolean;
  docker_volumes?: unknown[];
  host_ips?: string[];
  uptime?: number;
  node_version?: string;
  diagnostics?: AppHealthDiagnostics;
}

export async function fetchAppHealth(): Promise<AppHealthPayload | null> {
  try {
    const token = getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch('/api/health', { headers });
    if (!r.ok) return null;
    const j = (await r.json()) as AppHealthPayload;
    return j && j.ok ? j : null;
  } catch {
    return null;
  }
}

export function formatLoginHudVersion(h: { version?: string } | null): string {
  if (!h?.version) return '—';
  const v = String(h.version).trim();
  return v || '—';
}
