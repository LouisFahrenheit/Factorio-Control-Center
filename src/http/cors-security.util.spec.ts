import type { NextFunction, Request, Response } from 'express';
import {
  applySecurityHeadersMiddleware,
  buildHstsHeaderValue,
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
      expect(headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
      expect(next).toHaveBeenCalled();
    });

    it('supports HSTS_INCLUDE_SUBDOMAINS and HSTS_MAX_AGE overrides', () => {
      expect(
        buildHstsHeaderValue({ maxAgeEnv: '', includeSubDomainsEnv: '' }),
      ).toBe('max-age=31536000');
      expect(
        buildHstsHeaderValue({
          maxAgeEnv: '86400',
          includeSubDomainsEnv: 'true',
        }),
      ).toBe('max-age=86400; includeSubDomains');
      expect(buildHstsHeaderValue({ maxAgeEnv: '0' })).toBeNull();

      const prevMaxAge = process.env.HSTS_MAX_AGE;
      const prevSub = process.env.HSTS_INCLUDE_SUBDOMAINS;
      try {
        process.env.HSTS_INCLUDE_SUBDOMAINS = 'true';
        process.env.HSTS_MAX_AGE = '3600';
        const headersOn = new Map<string, string>();
        applySecurityHeadersMiddleware(
          {
            secure: false,
            headers: { 'x-forwarded-proto': 'https' },
          } as unknown as Request,
          {
            setHeader: (k: string, v: string) => headersOn.set(k, v),
          } as unknown as Response,
          jest.fn(),
        );
        expect(headersOn.get('Strict-Transport-Security')).toBe(
          'max-age=3600; includeSubDomains',
        );

        process.env.HSTS_MAX_AGE = '0';
        const headersOff = new Map<string, string>();
        applySecurityHeadersMiddleware(
          { secure: true, headers: {} } as unknown as Request,
          {
            setHeader: (k: string, v: string) => headersOff.set(k, v),
          } as unknown as Response,
          jest.fn(),
        );
        expect(headersOff.has('Strict-Transport-Security')).toBe(false);
      } finally {
        if (prevMaxAge === undefined) delete process.env.HSTS_MAX_AGE;
        else process.env.HSTS_MAX_AGE = prevMaxAge;
        if (prevSub === undefined) delete process.env.HSTS_INCLUDE_SUBDOMAINS;
        else process.env.HSTS_INCLUDE_SUBDOMAINS = prevSub;
      }
    });
  });
});
