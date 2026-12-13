import { deflateSync } from 'zlib';
import { decodeMapExchangeString } from './map-exchange-decode';

describe('decodeMapExchangeString', () => {
  it('rejects strings that inflate past the output cap', () => {
    const bomb = deflateSync(Buffer.alloc(8 * 1024 * 1024)).toString('base64');
    expect(() => decodeMapExchangeString('>>>' + bomb + '<<<')).toThrow(
      'map_exchange_decode_failed',
    );
  });

  it('rejects malformed strings', () => {
    expect(() => decodeMapExchangeString('not a map string')).toThrow(
      'invalid_map_exchange_string',
    );
  });
});
