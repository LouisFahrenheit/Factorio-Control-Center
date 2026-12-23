import { assertSafeOutboundUrl, isBlockedOutboundAddress } from './url-guard';

const resolveTo = (...addresses: string[]) =>
  jest.fn().mockResolvedValue(addresses.map((address) => ({ address })));

describe('isBlockedOutboundAddress', () => {
  it.each([
    '127.0.0.1',
    '127.8.8.8',
    '0.0.0.0',
    '169.254.169.254',
    '::1',
    '::',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::7f00:1',
    '64:ff9b::7f00:1',
    'fd00:ec2::254',
  ])('blocks %s', (ip) => {
    expect(isBlockedOutboundAddress(ip)).toBe(true);
  });

  it.each(['192.168.1.10', '10.0.0.5', '172.16.0.9', '8.8.8.8', 'fd00::1'])(
    'allows %s',
    (ip) => {
      expect(isBlockedOutboundAddress(ip)).toBe(false);
    },
  );
});

describe('assertSafeOutboundUrl', () => {
  it('rejects non-http schemes', async () => {
    await expect(assertSafeOutboundUrl('file:///etc/passwd')).rejects.toThrow(
      'url_scheme_not_allowed',
    );
    await expect(assertSafeOutboundUrl('gopher://x')).rejects.toThrow(
      'url_scheme_not_allowed',
    );
  });

  it('rejects malformed URLs', async () => {
    await expect(assertSafeOutboundUrl('not a url')).rejects.toThrow(
      'invalid_url',
    );
  });

  it('rejects IP literals in blocked ranges without a DNS lookup', async () => {
    const resolve = jest.fn();
    await expect(
      assertSafeOutboundUrl('http://169.254.169.254/latest', resolve),
    ).rejects.toThrow('url_target_not_allowed');
    await expect(
      assertSafeOutboundUrl('http://127.0.0.1:8080/', resolve),
    ).rejects.toThrow('url_target_not_allowed');
    await expect(
      assertSafeOutboundUrl('http://[::1]/', resolve),
    ).rejects.toThrow('url_target_not_allowed');
    await expect(
      assertSafeOutboundUrl('http://[::ffff:127.0.0.1]:8080/', resolve),
    ).rejects.toThrow('url_target_not_allowed');
    await expect(
      assertSafeOutboundUrl('http://[::ffff:169.254.169.254]/latest', resolve),
    ).rejects.toThrow('url_target_not_allowed');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects hostnames that resolve to loopback or metadata addresses', async () => {
    await expect(
      assertSafeOutboundUrl('https://evil.test/', resolveTo('127.0.0.1')),
    ).rejects.toThrow('url_target_not_allowed');
    await expect(
      assertSafeOutboundUrl(
        'https://evil.test/',
        resolveTo('8.8.8.8', '169.254.169.254'),
      ),
    ).rejects.toThrow('url_target_not_allowed');
  });

  it('allows public hosts and private LAN addresses', async () => {
    await expect(
      assertSafeOutboundUrl(
        'https://example.com/h',
        resolveTo('93.184.216.34'),
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertSafeOutboundUrl('http://192.168.1.50:5678/hook'),
    ).resolves.toBeUndefined();
  });

  it('fails when the host cannot be resolved', async () => {
    const resolve = jest.fn().mockRejectedValue(new Error('ENOTFOUND'));
    await expect(
      assertSafeOutboundUrl('https://nope.invalid/', resolve),
    ).rejects.toThrow('url_host_unresolvable');
  });
});
