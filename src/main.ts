import { config as dotenvConfig } from 'dotenv';
import { join, resolve, dirname } from 'path';
import {
  existsSync,
  copyFileSync,
  unlinkSync,
  renameSync,
  mkdirSync,
} from 'fs';
import { ensureBootstrapEnv } from './config/env-bootstrap.util';

const fccRootForEnv = resolve(
  (process.env.FCC_ROOT_DIR || '').replace(/^["']+|["']+$/g, '').trim() ||
    process.cwd(),
);
const envPath = join(fccRootForEnv, '.env');
const envExamplePath = join(fccRootForEnv, '.env.example');

// Apply pending backup restoration before SQLite database files are locked by TypeORM
const dataDir = resolve(
  (process.env.FCC_DATA_DIR || '').replace(/^["']+|["']+$/g, '').trim() ||
    join(fccRootForEnv, 'data'),
);
const dbDir = join(dataDir, 'db');

const applyPendingDb = (
  pendingPath: string,
  targetPath: string,
  label: string,
) => {
  if (existsSync(pendingPath)) {
    try {
      const parent = dirname(targetPath);
      if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
      if (existsSync(targetPath)) {
        try {
          unlinkSync(targetPath);
        } catch {
          /* */
        }
      }
      for (const ext of ['-wal', '-shm']) {
        const auxPath = `${targetPath}${ext}`;
        if (existsSync(auxPath)) {
          try {
            unlinkSync(auxPath);
          } catch {
            /* */
          }
        }
      }
      renameSync(pendingPath, targetPath);
      console.log(`[Bootstrap] Applied restored ${label} from backup.`);
    } catch {
      try {
        copyFileSync(pendingPath, targetPath);
        unlinkSync(pendingPath);
        console.log(`[Bootstrap] Copied restored ${label} from backup.`);
      } catch (e) {
        console.error(`[Bootstrap] Failed to apply restored ${label}:`, e);
      }
    }
  }
};

// Check data/db/ pending restore
applyPendingDb(
  join(dbDir, 'fcc_database.sqlite.restore'),
  join(dbDir, 'fcc_database.sqlite'),
  'database',
);
applyPendingDb(
  join(dbDir, 'fcc_metrics.sqlite.restore'),
  join(dbDir, 'fcc_metrics.sqlite'),
  'metrics database',
);

ensureBootstrapEnv({
  envPath,
  envExamplePath,
  dataDir,
});

dotenvConfig({ path: envPath });

import { NestFactory } from '@nestjs/core';
import { Logger, LogLevel, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { FccConfigService } from './config/fcc-config.service';
import { WebPanelListenerService } from './http/web-panel-listener.service';
import { InstanceAutostartService } from './instances/instance-autostart.service';
import { PanelStartupLogService } from './logging/panel-startup-log.service';
import { FccWsAdapter } from './ws/ws-adapter';
import {
  applySecurityHeadersMiddleware,
  createPanelCorsDelegate,
} from './http/cors-security.util';
import { APP_NAME, APP_VERSION } from './constants/fcc.constants';
import { backupDbBeforeStartup } from './config/db-bootstrap-backup';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';

process.title = `${APP_NAME} v${APP_VERSION}`;

// Pre-boot database safety backup and version-upgrade snapshot
backupDbBeforeStartup(join(dbDir, 'fcc_database.sqlite'), APP_VERSION);

async function bootstrap() {
  const isDebug = String(process.env.DEBUG_LOGS).toLowerCase() === 'true';
  const loggerLevels: LogLevel[] = isDebug
    ? ['log', 'error', 'warn', 'debug', 'verbose']
    : ['log', 'error', 'warn'];

  let resolveConfiguredPublicHost: (() => string) | undefined;
  const getConfiguredPublicHost = () => resolveConfiguredPublicHost?.() ?? '';

  const app = await NestFactory.create(AppModule, {
    cors: createPanelCorsDelegate(getConfiguredPublicHost),
    logger: loggerLevels,
  });
  app.use(applySecurityHeadersMiddleware);
  const rootLogger = new Logger('Bootstrap');

  if (isDebug) {
    rootLogger.debug(
      `DEBUG_LOGS is enabled! NestJS Logger initialized with debug levels.`,
    );
  }

  app.setGlobalPrefix('');
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // Swagger/OpenAPI documentation (enabled via SWAGGER_ENABLED=true in .env)
  const swaggerEnabled =
    String(process.env.SWAGGER_ENABLED).toLowerCase() === 'true';
  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Factorio Control Center API')
      .setDescription(
        'REST API for managing dedicated Factorio game servers.\n\n' +
          '## Authentication\n' +
          'Most endpoints require a Bearer token. You can authenticate with:\n' +
          '- **Session token** — obtained via `POST /api/auth/login`\n' +
          '- **API token** — the `API_TOKEN` value from your `.env` file\n\n' +
          'Click the **Authorize** button and enter: `<your_token>`',
      )
      .setVersion(APP_VERSION)
      .setContact(
        'Louis Fahrenheit',
        'https://github.com/LouisFahrenheit/Factorio-Control-Center',
        '',
      )
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Token',
          description: 'Session token or API_TOKEN from .env',
        },
        'bearer',
      )
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
        tagsSorter: 'alpha',
        operationsSorter: 'alpha',
      },
      customSiteTitle: 'FCC API Docs',
    });
    rootLogger.log('Swagger UI is enabled at /api/docs');
  }

  // Create the WS adapter and register it before app.init()
  const wsAdapter = new FccWsAdapter(app, getConfiguredPublicHost);
  app.useWebSocketAdapter(wsAdapter);

  // Required when using a custom http/https server instead of app.listen().
  await app.init();

  try {
    const fccConfig = app.get(FccConfigService);
    resolveConfiguredPublicHost = () =>
      fccConfig?.webPanel?.public_url || fccConfig?.webPanel?.public_host || '';
  } catch {
    /* fallback to env-only host checks in minimal test harnesses */
  }

  const listener = app.get(WebPanelListenerService);
  listener.setApp(app);

  try {
    await listener.start();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`Failed to start web listener: ${msg}`);
    process.exit(1);
  }

  // Attach Socket.IO WebSocket adapter to the same HTTP server
  const httpServer = listener.getServer();
  if (httpServer) {
    wsAdapter.setHttpServer(httpServer);
  }

  await app.get(PanelStartupLogService).logReady();
  app.get(InstanceAutostartService).scheduleAfterPanelStart();
}

void bootstrap();
