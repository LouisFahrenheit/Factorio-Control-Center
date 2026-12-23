import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { from, lastValueFrom } from 'rxjs';
import { AUTH_INSTANCE_KEY } from '../auth/auth.guard';
import { requestBearerToken } from '../auth/auth.util';
import { SessionService } from '../auth/session.service';
import { FccConfigService } from '../config/fcc-config.service';
import { InstancesService } from '../instances/instances.service';

const SKIP_PREFIXES = [
  '/api/health',
  '/api/host-ips',
  '/api/locale-bootstrap',
  '/api/auth/',
  '/api/instances',
  '/api/config/program',
  '/api/config/notifications',
  '/api/config/web-tls/',
];

function parseTranslateModNamesHeader(req: Request): boolean | undefined {
  const raw = req.headers?.['x-fcc-translate-mod-names'];
  const val = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  if (val === '0' || val === 'false') return false;
  if (val === '1' || val === 'true') return true;
  return undefined;
}

@Injectable()
export class InstanceContextInterceptor implements NestInterceptor {
  constructor(
    private readonly sessions: SessionService,
    private readonly instances: InstancesService,
    private readonly config?: FccConfigService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<Request>();
    const translateOverride = parseTranslateModNamesHeader(req);
    const path = req.path || '';

    let instanceId: string | null = null;
    if (!SKIP_PREFIXES.some((p) => path === p || path.startsWith(p))) {
      const preResolved = (req as Request & { [AUTH_INSTANCE_KEY]?: string })[
        AUTH_INSTANCE_KEY
      ];
      if (preResolved && this.instances.getById(preResolved)) {
        instanceId = preResolved;
      } else {
        const token = requestBearerToken(req);
        if (token) {
          const candidate = this.sessions.getSelectedInstanceId(token);
          if (candidate && this.instances.getById(candidate)) {
            instanceId = candidate;
          }
        }
      }
    }

    const runHandler = (): Promise<unknown> => lastValueFrom(next.handle());

    const runWithInstance = (): Promise<unknown> =>
      instanceId
        ? this.instances.withInstance(instanceId, runHandler)
        : runHandler();

    if (typeof translateOverride === 'boolean' && this.config) {
      return from(
        this.config.withTranslateModNames(translateOverride, runWithInstance),
      );
    }

    if (instanceId) {
      return from(runWithInstance());
    }

    return next.handle();
  }
}
