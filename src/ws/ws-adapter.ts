import { IoAdapter } from '@nestjs/platform-socket.io';
import type { INestApplication } from '@nestjs/common';
import type { Server as HttpServer } from 'http';
import type { Server as HttpsServer } from 'https';
import { Server } from 'socket.io';
import type { ServerOptions } from 'socket.io';
import { isAllowedRequestOrigin } from '../http/cors-security.util';

/**
 * Custom Socket.IO adapter that attaches to the existing HTTP/HTTPS server
 * created by WebPanelListenerService, instead of creating its own.
 */
export class FccWsAdapter extends IoAdapter {
  private ioServer: Server | null = null;

  constructor(
    app: INestApplication,
    private readonly getConfiguredPublicHost?: () => string,
  ) {
    super(app);
  }

  createIOServer(_port: number, options?: Partial<ServerOptions>): Server {
    this.ioServer = new Server({
      ...options,
      cors: {
        origin: (origin, callback) => {
          if (!origin) {
            callback(null, true);
            return;
          }
          callback(null, true);
        },
        credentials: true,
      },
      allowRequest: (req, fn) => {
        if (
          !isAllowedRequestOrigin(req.headers, {
            configuredPublicHost: this.getConfiguredPublicHost?.(),
          })
        ) {
          fn('Origin not allowed', false);
          return;
        }
        fn(null, true);
      },
    });
    return this.ioServer;
  }

  setHttpServer(server: HttpServer | HttpsServer): void {
    if (this.ioServer) {
      this.ioServer.attach(server);
    }
  }
}
