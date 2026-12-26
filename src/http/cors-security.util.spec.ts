import type { NextFunction, Request, Response } from 'express';
import {
  applySecurityHeadersMiddleware,
  createPanelCorsDelegate,
  isAllowedRequestOrigin,
} from './cors-security.util';

describe('cors-security.util', () => {
  describe('isAllowedRequestOrigin', () => {
    it('allows requests without Origin header (CLI, server-to-server, same-origin GET)', () => {
      expect(
        isAllowedRequestOrigin(
          { host: '192.168.1.50:8080' },
          { nodeEnv: 'production' },
        ),
      ).toBe(true);
    });

    it('allows same-origin requests matching Host header on localhost, LAN IP, or domain', () => {
      expect(
        isAllowedRequestOrigin(
          { origin: 'http://192.168.1.50:8080', host: '192.168.1.50:8080' },
          { nodeEnv: 'production' },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          { origin: 'https://panel.example.com', host: 'panel.example.com' },
          { nodeEnv: 'production' },
        ),
      ).toBe(true);
    });

    it('allows reverse-proxy requests matching X-Forwarded-Host or PUBLIC_HOST', () => {
      expect(
        isAllowedRequestOrigin(
          {
            origin: 'https://factorio.domain.tld',
            host: '127.0.0.1:8080',
            'x-forwarded-host': 'factorio.domain.tld',
          },
          { nodeEnv: 'production' },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          { origin: 'https://public.domain.tld', host: '127.0.0.1:8080' },
          { nodeEnv: 'production', publicHostEnv: 'public.domain.tld' },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          {
            origin: 'https://ui-configured.domain.tld',
            host: '127.0.0.1:8080',
          },
          {
            nodeEnv: 'production',
            configuredPublicHost: 'https://ui-configured.domain.tld/',
          },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          {
            origin: 'https://panel-url.domain.tld',
            host: '127.0.0.1:8080',
          },
          {
            nodeEnv: 'production',
            publicUrlEnv: 'https://panel-url.domain.tld',
          },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          {
            origin: 'https://panel-url-ui.domain.tld:8443',
            host: '127.0.0.1:8080',
          },
          {
            nodeEnv: 'production',
            configuredPublicUrl: 'https://panel-url-ui.domain.tld:8443/',
          },
        ),
      ).toBe(true);
    });

    it('blocks untrusted external origins in production', () => {
      expect(
        isAllowedRequestOrigin(
          { origin: 'https://evil.attacker.com', host: 'localhost:8080' },
          { nodeEnv: 'production' },
        ),
      ).toBe(false);
      expect(
        isAllowedRequestOrigin(
          { origin: 'http://192.168.1.99:3000', host: '192.168.1.50:8080' },
          { nodeEnv: 'production' },
        ),
      ).toBe(false);
    });

    it('allows explicit CORS_ORIGINS allowlist and dev localhost', () => {
      expect(
        isAllowedRequestOrigin(
          { origin: 'https://dashboard.myorg.com', host: '127.0.0.1:8080' },
          {
            nodeEnv: 'production',
            corsOriginsEnv: 'https://dashboard.myorg.com, https://other.org',
          },
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          { origin: 'http://127.0.0.1:5173', host: '127.0.0.1:8080' },
          { nodeEnv: 'development' },
        ),
      ).toBe(true);
    });
  });

  describe('createPanelCorsDelegate & applySecurityHeadersMiddleware', () => {
    it('evaluates CORS per request and attaches baseline security headers', () => {
      const delegate = createPanelCorsDelegate();
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const fakeReq = {
          headers: { origin: 'https://evil.example', host: 'localhost:8080' },
        } as unknown as Request;
        delegate(fakeReq, (err, opts) => {
          expect(err).toBeNull();
          expect(opts.origin).toBe(false);
        });
      } finally {
        process.env.NODE_ENV = prevEnv;
      }

      const headers = new Map<string, string>();
      const req = {
        secure: true,
        headers: {},
      } as unknown as Request;
      const res = {
        setHeader: (k: string, v: string) => headers.set(k, v),
      } as unknown as Response;
      const next: NextFunction = jest.fn();

      applySecurityHeadersMiddleware(req, res, next);
      expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(headers.get('X-Frame-Options')).toBe('DENY');
      expect(headers.get('Strict-Transport-Security')).toContain('max-age=');
      expect(next).toHaveBeenCalled();
    });
  });
});
