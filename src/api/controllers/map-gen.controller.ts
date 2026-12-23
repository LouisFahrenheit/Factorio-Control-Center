import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthGuard } from '../../auth/auth.guard';
import { Public } from '../../auth/public.decorator';
import { MapGenOpsService } from '../../ops/map-gen/map-gen-ops.service';

@ApiTags('Map')
@ApiBearerAuth('bearer')
@Controller('api/server/map-gen')
@UseGuards(AuthGuard)
export class MapGenController {
  constructor(private readonly mapGen: MapGenOpsService) {}

  @Get('schema')
  @ApiOperation({ summary: 'Get map generation JSON schema' })
  @ApiResponse({ status: 200, description: 'Map gen schema' })
  mapGenSchema(@Headers('x-fcc-ui-lang') uiLang?: string) {
    return this.mapGen.getSchema(uiLang);
  }

  @Public()
  @Get('icon')
  @ApiOperation({ summary: 'Get modded planet or autoplace control icon PNG' })
  @ApiQuery({ name: 'kind', enum: ['planet', 'control'] })
  @ApiQuery({ name: 'id', description: 'Planet or control prototype ID' })
  @ApiQuery({ name: 'instance_id', required: false })
  @ApiResponse({ status: 200, description: 'PNG icon stream' })
  @ApiResponse({ status: 404, description: 'Icon not found' })
  async mapGenIcon(
    @Query('kind') kind: string,
    @Query('id') id: string,
    @Res() res: Response,
    @Query('instance_id') instanceId?: string,
  ) {
    const cleanId = String(id || '').trim();
    const validId =
      kind === 'rich'
        ? cleanId && !cleanId.includes('..') && !/[^a-z0-9_./-]/i.test(cleanId)
        : cleanId && !/[^a-z0-9_.-]/i.test(cleanId);
    if (!validId) {
      return res.status(404).end();
    }
    const buf = await this.mapGen.getIcon(kind, cleanId, instanceId);
    if (!buf || !Buffer.isBuffer(buf)) {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.end(buf);
  }

  @Post('parse-exchange')
  @ApiOperation({ summary: 'Parse a Factorio map exchange string' })
  @ApiResponse({ status: 200, description: 'Parsed map gen and map settings' })
  mapGenParseExchange(@Body() body: { map_exchange_string?: string }) {
    return this.mapGen.parseExchangeString(
      String(body?.map_exchange_string || ''),
    );
  }

  @Post('export-exchange')
  @ApiOperation({
    summary: 'Export map settings as a Factorio map exchange string',
  })
  @ApiResponse({ status: 200, description: 'Map exchange string' })
  mapGenExportExchange(
    @Body()
    body: {
      map_gen_settings?: Record<string, unknown>;
      map_settings?: Record<string, unknown> | null;
      space_age?: boolean;
    },
  ) {
    return this.mapGen.exportExchangeString(
      body?.map_gen_settings || {},
      body?.map_settings ?? null,
      body?.space_age !== false,
    );
  }

  @Post('preview-stream')
  @ApiOperation({
    summary: 'Stream map preview frames as NDJSON',
    description:
      'Returns a streaming NDJSON response with progressive map preview frames.',
  })
  @ApiResponse({ status: 200, description: 'NDJSON stream of preview frames' })
  async mapGenPreviewStream(
    @Body()
    body: {
      map_gen_settings?: Record<string, unknown>;
      seed?: number;
      preview_planet?: string;
      skip_map_settings?: boolean;
    },
    @Res() res: Response,
    @Req() req?: Request,
  ) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');

    const abortController = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    req?.on('close', onClientClose);

    const write = (payload: Record<string, unknown>) => {
      if (abortController.signal.aborted || res.writableEnded) return;
      res.write(`${JSON.stringify(payload)}\n`);
      const flush = (res as Response & { flush?: () => void }).flush;
      if (typeof flush === 'function') flush.call(res);
    };

    try {
      const result = await this.mapGen.generatePreviewProgressive(
        body?.map_gen_settings || {},
        body?.seed,
        body?.preview_planet,
        (frame) => write({ ok: true, type: 'frame', ...frame }),
        {
          skipMapSettings: body?.skip_map_settings,
          ...(req ? { signal: abortController.signal } : {}),
        },
      );
      if (abortController.signal.aborted) {
        return;
      }
      if (!result.ok) {
        if (!res.headersSent) res.status(400);
        write({
          ok: false,
          type: 'error',
          error: result.error || 'preview_failed',
        });
      } else {
        write({ ok: true, type: 'done', seed: result.seed ?? null });
      }
    } catch (e: unknown) {
      if (!abortController.signal.aborted) {
        if (!res.headersSent) res.status(500);
        write({
          ok: false,
          type: 'error',
          error: e instanceof Error ? e.message : String(e),
        });
      }
    } finally {
      req?.off?.('close', onClientClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  @Post('preview')
  @ApiOperation({ summary: 'Generate a static map preview image' })
  @ApiResponse({ status: 200, description: 'Preview image data' })
  mapGenPreview(
    @Body()
    body: {
      map_gen_settings?: Record<string, unknown>;
      map_settings?: Record<string, unknown>;
      seed?: number;
      preview_planet?: string;
      skip_map_settings?: boolean;
      preview_size?: number;
    },
  ) {
    return this.mapGen.generatePreview(
      body?.map_gen_settings || {},
      body?.seed,
      body?.map_settings,
      body?.preview_planet,
      {
        skipMapSettings: body?.skip_map_settings,
        previewSize: body?.preview_size,
      },
    );
  }
}
