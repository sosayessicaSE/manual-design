/**
 * Network guard for the cloud capture (Node only). A capture server fetches arbitrary URLs for
 * strangers, so it must not be usable to reach the server's own network: localhost, the cloud
 * metadata endpoint (169.254.169.254), private ranges, or internal DNS names.
 *
 * Every request the capture browser makes (the page, and each script, image, font, frame) and
 * every image fetched for inlining goes through `NetGuard.allows()`. Hosts are resolved and
 * every resolved address must be public. Deployments should ALSO block private egress at the
 * network level (see docs/capture-api.md): a check in the app can't fully stop DNS rebinding.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function v4ToInt(ip: string) { return ip.split('.').reduce((a, p) => (a << 8) + Number(p), 0) >>> 0; }
const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** True for loopback, private, link-local, CGNAT, multicast, reserved and documentation addresses. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = v4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)));
  }
  if (kind === 6) {
    const a = ip.toLowerCase().replace(/^\[|\]$/g, '');
    // IPv4-mapped / compatible (::ffff:10.0.0.1, ::ffff:a00:1)
    const mapped = a.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    const hexMapped = a.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) { const h = parseInt(hexMapped[1], 16), l = parseInt(hexMapped[2], 16); return isPrivateAddress(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`); }
    if (a === '::' || a === '::1') return true;
    const first = parseInt(a.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (a.startsWith('64:ff9b:') || a.startsWith('2001:db8:') || a.startsWith('100::')) return true; // NAT64, docs, discard
    if (a.startsWith('2002:')) { // 6to4 embeds an IPv4 address
      const p = a.split(':'); const h = parseInt(p[1] || '0', 16), l = parseInt(p[2] || '0', 16);
      return isPrivateAddress(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`);
    }
    return false;
  }
  return true; // not an IP at all: refuse
}

export type Resolver = (host: string) => Promise<string[]>;
const systemResolver: Resolver = async host => (await lookup(host, { all: true, verbatim: true })).map(r => r.address);

export class BlockedUrlError extends Error {}

export interface NetGuardOptions {
  /** Allow private and loopback addresses (local mode: capture your own dev server). */
  allowPrivate?: boolean;
  resolver?: Resolver;
  /** Only these ports (default 80, 443, and anything when allowPrivate). */
  ports?: number[];
  /** Override the private-address test (tests only). */
  isPrivate?: (ip: string) => boolean;
}

export class NetGuard {
  private cache = new Map<string, { ok: boolean; reason?: string; at: number }>();
  private resolver: Resolver;
  constructor(private o: NetGuardOptions = {}) { this.resolver = o.resolver ?? systemResolver; }
  get allowPrivate() { return !!this.o.allowPrivate; }

  private priv(ip: string) { return (this.o.isPrivate ?? isPrivateAddress)(ip); }

  /**
   * Resolve a host for an outgoing connection and return one vetted address to connect to.
   * Connecting to the returned IP (not the name) closes the DNS-rebinding gap. Throws when blocked.
   */
  async resolveForConnect(hostname: string, port: number): Promise<string> {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!this.o.allowPrivate && !(this.o.ports ?? [80, 443]).includes(port)) throw new BlockedUrlError(`port ${port} is not allowed`);
    if (!this.o.allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))) throw new BlockedUrlError(`${host} is a local address`);
    let addrs: string[];
    try { addrs = isIP(host) ? [host] : await this.resolver(host); } catch { throw new BlockedUrlError(`${host} could not be found`); }
    if (!addrs.length) throw new BlockedUrlError(`${host} did not resolve`);
    if (!this.o.allowPrivate && addrs.some(a => this.priv(a))) throw new BlockedUrlError(`${host} points to a private or local address`);
    return addrs.find(a => isIP(a) === 4) ?? addrs[0];
  }

  /** Resolve the URL's host and check it. Returns a reason string when blocked, or null. */
  async check(raw: string): Promise<string | null> {
    let u: URL;
    try { u = new URL(raw); } catch { return 'not a valid URL'; }
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return null;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return `${u.protocol} URLs are not allowed`;
    if (u.username || u.password) return 'URLs with credentials are not allowed';
    if (this.o.allowPrivate) return null;
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return `${host} is a local address`;
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!(this.o.ports ?? [80, 443]).includes(port)) return `port ${port} is not allowed`;
    const hit = this.cache.get(host);
    if (hit && Date.now() - hit.at < 60_000) return hit.ok ? null : hit.reason!;
    let reason: string | null = null;
    try {
      const addrs = isIP(host) ? [host] : await this.resolver(host);
      if (!addrs.length) reason = `${host} did not resolve`;
      else if (addrs.some(a => this.priv(a))) reason = `${host} points to a private or local address`;
    } catch { reason = `${host} could not be found`; }
    this.cache.set(host, { ok: !reason, reason: reason ?? undefined, at: Date.now() });
    if (this.cache.size > 5000) this.cache.clear();
    return reason;
  }

  async assert(raw: string) { const r = await this.check(raw); if (r) throw new BlockedUrlError(`Can't capture this address: ${r}`); }
}
