import { applyDemoOverlay } from '../lib/demoMode';

const TOKEN_KEY = 'fcc_token';
const tokenClearedListeners = new Set<() => void>();

export class ApiHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

export function onTokenCleared(listener: () => void): () => void {
  tokenClearedListeners.add(listener);
  return () => tokenClearedListeners.delete(listener);
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
    for (const listener of tokenClearedListeners) {
      try {
        listener();
      } catch {
        /* ignore listener errors */
      }
    }
  }
}

export type ApiOptions = RequestInit & { omitBearer?: boolean };

export async function api<T = Record<string, unknown>>(
  path: string,
  init: ApiOptions = {},
): Promise<T> {
  const { omitBearer, ...fetchInit } = init;
  const headers: Record<string, string> = {
    ...(fetchInit.headers as Record<string, string>),
  };
  const token = getToken();
  if (token && !omitBearer) headers.Authorization = `Bearer ${token}`;
  const lang = localStorage.getItem('fcc_lang') || '';
  if (lang) headers['X-FCC-UI-Lang'] = lang;
  const translateMods = localStorage.getItem('fcc_user_translate_mod_names');
  if (translateMods === '0' || translateMods === '1') {
    headers['X-FCC-Translate-Mod-Names'] = translateMods;
  }
  if (fetchInit.body && !(fetchInit.body instanceof FormData)) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(path, { ...fetchInit, headers });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/failed to fetch/i.test(msg)) throw new Error('web_error_failed_fetch');
    throw e;
  }

  const text = await res.text();
  let data: T & { error?: string; message?: string | string[] } = {} as T & {
    error?: string;
    message?: string | string[];
  };
  try {
    data = JSON.parse(text) as T & {
      error?: string;
      message?: string | string[];
    };
  } catch {
    /* non-json */
  }
  if (!res.ok) {
    const nestMessage = Array.isArray(data?.message)
      ? data.message[0]
      : typeof data?.message === 'string'
        ? data.message
        : undefined;
    const httpError = typeof data?.error === 'string' ? data.error.trim() : '';

    // 401 always means the session is gone. A 403 only ends the session when the
    // server says the token itself is bad; role/permission denials
    // (admin_required, forbidden_tab, forbidden_instance, ...) keep the user logged in.
    const SESSION_MESSAGES =
      /^(invalid token|user disabled|missing bearer token)$/i;
    const shouldClearToken =
      token &&
      !omitBearer &&
      (res.status === 401 ||
        (res.status === 403 && SESSION_MESSAGES.test(nestMessage ?? '')));
    if (shouldClearToken) {
      setToken(null);
    }
    const specificError =
      httpError && !/^(Forbidden|Unauthorized)$/i.test(httpError)
        ? httpError
        : undefined;
    const isSessionExpired =
      res.status === 401 ||
      (typeof nestMessage === 'string' &&
        /missing.*token|invalid.*token/i.test(nestMessage));
    const err =
      specificError ||
      (isSessionExpired ? 'session_expired' : undefined) ||
      nestMessage ||
      (res.status === 403 ? 'invalid_credentials' : undefined) ||
      httpError ||
      text ||
      res.statusText;
    throw new ApiHttpError(
      typeof err === 'string' ? err : JSON.stringify(err),
      res.status,
    );
  }
  const method = String(fetchInit.method || 'GET').toUpperCase();
  if (method === 'GET') {
    return applyDemoOverlay(path, data);
  }
  return data;
}

const LOGIN_DENIED_KEYS: Record<string, string> = {
  Forbidden: 'web_login_access_denied',
  forbidden: 'web_login_access_denied',
  invalid_credentials: 'web_login_access_denied',
  auth_failed: 'web_login_access_denied',
};

const AUTH_ERROR_MAP: Record<string, string> = {
  ...LOGIN_DENIED_KEYS,
  session_expired: 'api_error_session_expired',
  'Missing bearer token': 'api_error_session_expired',
  'Invalid token': 'api_error_session_expired',
  burst_limit_exceeded: 'auth_rate_limit_locked',
  too_many_attempts: 'auth_rate_limit_locked',
};

export function isLoginDeniedError(err: string): boolean {
  return String(err || '').trim() in LOGIN_DENIED_KEYS;
}

export function localizeAuthError(
  err: string,
  t: (key: string) => string,
): string {
  const k = String(err || '').trim();
  const localeKey = AUTH_ERROR_MAP[k] || k;
  const mapped = t(localeKey);
  return mapped !== localeKey ? mapped : k;
}
