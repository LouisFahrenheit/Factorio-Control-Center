import { MapGenController } from './map-gen.controller';
import { MapGenOpsService } from '../../ops/map-gen/map-gen-ops.service';
import type { Response } from 'express';

describe('MapGenController', () => {
  let controller: MapGenController;
  let mockMapGen: {
    getSchema: jest.Mock;
    getIcon: jest.Mock;
    parseExchangeString: jest.Mock;
    exportExchangeString: jest.Mock;
    generatePreview: jest.Mock;
    generatePreviewProgressive: jest.Mock;
  };

  const mockResponse = () => {
    const written: string[] = [];
    const res: Record<string, unknown> = {};
    const setHeader = jest.fn();
    const write = jest.fn().mockImplementation((chunk: string) => {
      written.push(chunk);
      return true;
    });
    const status = jest.fn().mockReturnValue(res);
    const end = jest.fn().mockReturnValue(res);

    res.setHeader = setHeader;
    res.write = write;
    res.status = status;
    res.end = end;

    return {
      res: res as unknown as Response,
      written,
      setHeader,
      write,
      status,
      end,
    };
  };

  beforeEach(() => {
    mockMapGen = {
      getSchema: jest.fn().mockReturnValue({ type: 'object', properties: {} }),
      getIcon: jest.fn().mockResolvedValue(null),
      parseExchangeString: jest
        .fn()
        .mockReturnValue({ map_gen_settings: { seed: 123 } }),
      exportExchangeString: jest
        .fn()
        .mockReturnValue('>>>MAP_EXCHANGE_TEST<<<'),
      generatePreview: jest.fn().mockResolvedValue(Buffer.from('fake-png')),
      generatePreviewProgressive: jest
        .fn()
        .mockResolvedValue({ ok: true, seed: 12345 }),
    };

    controller = new MapGenController(
      mockMapGen as unknown as MapGenOpsService,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('mapGenSchema', () => {
    it('returns schema from MapGenOpsService', () => {
      const res = controller.mapGenSchema('ru');
      expect(mockMapGen.getSchema).toHaveBeenCalledWith('ru');
      expect(res).toEqual({ type: 'object', properties: {} });
    });
  });

  describe('mapGenIcon', () => {
    it('streams PNG when icon exists and returns 404 when missing or invalid', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      mockMapGen.getIcon.mockResolvedValueOnce(png);
      const ok = mockResponse();
      await controller.mapGenIcon('planet', 'maraxsis', ok.res, 'inst-1');
      expect(mockMapGen.getIcon).toHaveBeenCalledWith(
        'planet',
        'maraxsis',
        'inst-1',
      );
      expect(ok.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
      expect(ok.end).toHaveBeenCalledWith(png);

      const bad = mockResponse();
      await controller.mapGenIcon('planet', '../bad', bad.res);
      expect(bad.status).toHaveBeenCalledWith(404);

      mockMapGen.getIcon.mockResolvedValueOnce(png);
      const richOk = mockResponse();
      await controller.mapGenIcon('rich', 'utility/warning_icon', richOk.res);
      expect(mockMapGen.getIcon).toHaveBeenCalledWith(
        'rich',
        'utility/warning_icon',
        undefined,
      );
      expect(richOk.end).toHaveBeenCalledWith(png);

      const richBad = mockResponse();
      await controller.mapGenIcon('rich', '../secret', richBad.res);
      expect(richBad.status).toHaveBeenCalledWith(404);
    });
  });

  describe('mapGenParseExchange', () => {
    it('calls parseExchangeString with provided string', () => {
      const res = controller.mapGenParseExchange({
        map_exchange_string: '>>>EXCHANGE<<<',
      });
      expect(mockMapGen.parseExchangeString).toHaveBeenCalledWith(
        '>>>EXCHANGE<<<',
      );
      expect(res).toEqual({ map_gen_settings: { seed: 123 } });
    });
  });

  describe('mapGenExportExchange', () => {
    it('calls exportExchangeString with settings', () => {
      const res = controller.mapGenExportExchange({
        map_gen_settings: { seed: 42 },
        map_settings: null,
        space_age: true,
      });
      expect(mockMapGen.exportExchangeString).toHaveBeenCalledWith(
        { seed: 42 },
        null,
        true,
      );
      expect(res).toBe('>>>MAP_EXCHANGE_TEST<<<');
    });
  });

  describe('mapGenPreview', () => {
    it('returns generated static preview data', async () => {
      const res = await controller.mapGenPreview({ seed: 555 });
      expect(mockMapGen.generatePreview).toHaveBeenCalledWith(
        {},
        555,
        undefined,
        undefined,
        { skipMapSettings: undefined, previewSize: undefined },
      );
      expect(res).toEqual(Buffer.from('fake-png'));
    });
  });

  describe('mapGenPreviewStream', () => {
    it('streams NDJSON frames and terminates with done', async () => {
      mockMapGen.generatePreviewProgressive.mockImplementation(
        (
          _settings: Record<string, unknown>,
          _seed: number | undefined,
          _planet: string | undefined,
          onFrame: (frame: Record<string, unknown>) => void,
        ) => {
          onFrame({ progress: 50 });
          return Promise.resolve({ ok: true, seed: 999 });
        },
      );

      const { res, setHeader, end, written } = mockResponse();
      await controller.mapGenPreviewStream({ seed: 999 }, res);

      expect(setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/x-ndjson; charset=utf-8',
      );
      expect(end).toHaveBeenCalled();
      expect(written.length).toBe(2);
      expect(JSON.parse(written[0] || '')).toEqual({
        ok: true,
        type: 'frame',
        progress: 50,
      });
      expect(JSON.parse(written[1] || '')).toEqual({
        ok: true,
        type: 'done',
        seed: 999,
      });
    });

    it('handles failure from generatePreviewProgressive', async () => {
      mockMapGen.generatePreviewProgressive.mockResolvedValue({
        ok: false,
        error: 'bad_seed',
      });

      const { res, status, written } = mockResponse();
      await controller.mapGenPreviewStream({ seed: 0 }, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(JSON.parse(written[0] || '')).toEqual({
        ok: false,
        type: 'error',
        error: 'bad_seed',
      });
    });

    it('handles thrown exceptions during preview streaming', async () => {
      mockMapGen.generatePreviewProgressive.mockRejectedValue(
        new Error('generator_crashed'),
      );

      const { res, status, written } = mockResponse();
      await controller.mapGenPreviewStream({ seed: 0 }, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(JSON.parse(written[0] || '')).toEqual({
        ok: false,
        type: 'error',
        error: 'generator_crashed',
      });
    });

    it('aborts preview generation signal when client disconnects mid-stream', async () => {
      let capturedSignal: AbortSignal | undefined;
      let closeHandler: (() => void) | undefined;

      mockMapGen.generatePreviewProgressive.mockImplementation(
        (
          _settings: Record<string, unknown>,
          _seed: number | undefined,
          _planet: string | undefined,
          _onFrame: (frame: Record<string, unknown>) => void,
          opts?: { signal?: AbortSignal },
        ) => {
          capturedSignal = opts?.signal;
          closeHandler?.();
          return Promise.resolve({ ok: false, error: 'preview_aborted' });
        },
      );

      const offMock = jest.fn();
      const fakeReq = {
        on: jest.fn((ev: string, fn: () => void) => {
          if (ev === 'close') closeHandler = fn;
        }),
        off: offMock,
      } as unknown as Parameters<typeof controller.mapGenPreviewStream>[2];

      const { res, written } = mockResponse();
      await controller.mapGenPreviewStream({ seed: 123 }, res, fakeReq);

      expect(capturedSignal?.aborted).toBe(true);
      expect(written).toEqual([]);
      expect(offMock).toHaveBeenCalled();
    });
  });
});
