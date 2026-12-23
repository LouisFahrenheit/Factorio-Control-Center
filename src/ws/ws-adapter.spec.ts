import type { INestApplication } from '@nestjs/common';
import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { FccWsAdapter } from './ws-adapter';

jest.mock('socket.io', () => {
  return {
    Server: jest.fn().mockImplementation((options: unknown) => ({
      options,
      attach: jest.fn(),
    })),
  };
});

describe('FccWsAdapter', () => {
  let adapter: FccWsAdapter;
  let mockApp: INestApplication;

  beforeEach(() => {
    mockApp = {} as unknown as INestApplication;
    adapter = new FccWsAdapter(mockApp);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(adapter).toBeDefined();
  });

  it('should create Socket.IO server with origin validation and passed options', () => {
    const server = adapter.createIOServer(3000, {
      path: '/custom-socket',
    });

    const serverMock = Server as unknown as jest.Mock;
    expect(serverMock).toHaveBeenCalledTimes(1);
    const passedOpts = (
      serverMock.mock.calls as Array<
        [
          {
            path?: string;
            allowRequest?: (
              req: { headers: Record<string, string> },
              fn: (err: string | null, ok: boolean) => void,
            ) => void;
          },
        ]
      >
    )[0][0];
    expect(passedOpts.path).toBe('/custom-socket');
    expect(typeof passedOpts.allowRequest).toBe('function');

    const cbAllowed = jest.fn();
    passedOpts.allowRequest?.(
      { headers: { origin: 'http://localhost:8080', host: 'localhost:8080' } },
      cbAllowed,
    );
    expect(cbAllowed).toHaveBeenCalledWith(null, true);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const cbBlocked = jest.fn();
      passedOpts.allowRequest?.(
        {
          headers: {
            origin: 'https://evil.example.com',
            host: 'localhost:8080',
          },
        },
        cbBlocked,
      );
      expect(cbBlocked).toHaveBeenCalledWith('Origin not allowed', false);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
    expect(server).toBeDefined();
  });

  it('should attach ioServer to http server when setHttpServer is called', () => {
    const ioServer = adapter.createIOServer(3000);
    const mockHttpServer = {} as HttpServer;

    adapter.setHttpServer(mockHttpServer);

    const attachMock = (ioServer as unknown as Record<string, jest.Mock>)[
      'attach'
    ];
    expect(attachMock).toHaveBeenCalledWith(mockHttpServer);
  });

  it('should do nothing when setHttpServer is called before createIOServer', () => {
    const mockHttpServer = {} as HttpServer;
    expect(() => adapter.setHttpServer(mockHttpServer)).not.toThrow();
  });
});
