import { describe, it, expect } from 'vitest';
import { isPrivateAddress, NetGuard } from '../src/capture/netguard';

describe('isPrivateAddress', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::5', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '2002:7f00:1::', 'not-an-ip'])('blocks %s', ip => {
    expect(isPrivateAddress(ip)).toBe(true);
  });
  it.each(['8.8.8.8', '93.184.216.34', '172.32.0.1', '1.1.1.1', '2606:4700::1111', '2a00:1450:4001::200e'])('allows %s', ip => {
    expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe('NetGuard', () => {
  const dns: Record<string, string[]> = { 'getcultiva.com': ['76.76.21.21'], 'evil.example': ['76.76.21.21', '10.0.0.5'], 'rebind.example': ['127.0.0.1'] };
  const guard = new NetGuard({ resolver: async h => { if (!dns[h]) throw new Error('ENOTFOUND'); return dns[h]; } });

  it('allows public hosts and data/blob URLs', async () => {
    expect(await guard.check('https://getcultiva.com/pricing')).toBeNull();
    expect(await guard.check('data:image/png;base64,AAA')).toBeNull();
  });
  it('blocks hosts that resolve to any private address', async () => {
    expect(await guard.check('https://evil.example')).toMatch(/private/);
    expect(await guard.check('http://rebind.example')).toMatch(/private/);
  });
  it('blocks literal private IPs, local names, odd ports, credentials and other schemes', async () => {
    expect(await guard.check('http://169.254.169.254/latest/meta-data')).toMatch(/private/);
    expect(await guard.check('http://[::1]/')).toMatch(/private/);
    expect(await guard.check('http://localhost:3000')).toMatch(/local address/);
    expect(await guard.check('http://db.internal')).toMatch(/local/);
    expect(await guard.check('https://getcultiva.com:8443')).toMatch(/port/);
    expect(await guard.check('https://u:p@getcultiva.com')).toMatch(/credentials/);
    expect(await guard.check('file:///etc/passwd')).toMatch(/not allowed/);
    expect(await guard.check('https://nope.example')).toMatch(/could not be found/);
  });
  it('allows everything http(s) in local mode', async () => {
    const local = new NetGuard({ allowPrivate: true });
    expect(await local.check('http://localhost:5173')).toBeNull();
    expect(await local.check('file:///etc/passwd')).toMatch(/not allowed/);
  });
});
