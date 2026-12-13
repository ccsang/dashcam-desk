import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { HostTransport, SecretBinding } from './contracts.ts';
import { publicHttpsOrigin } from './manifest.ts';
import { isDesktopTest } from '../runtime/desktop-test.ts';

const MAX_RESPONSE_BYTES = 48 * 1024;
const deniedV4 = new BlockList();
// Desktop TUN/Fake-IP proxies (e.g. Clash/Mihomo/Surge/Sing-Box) use RFC 2544 198.18.0.0/15;
// IP literals are still rejected by publicHttpsOrigin and loopback/private/link-local/CGNAT/multicast + TLS stay strict.
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) deniedV4.addSubnet(ip, prefix, 'ipv4');
// Keep IPv6 rules in a separate BlockList so ::ffff:0:0/96 does not match regular IPv4 lookups.
const deniedV6 = new BlockList();
for (const [ip, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['::ffff:0:0', 96],
] as const) deniedV6.addSubnet(ip, prefix, 'ipv6');

export interface HostTransportOptions {
  secretBindings?: readonly SecretBinding[];
  secret?: (key: string) => string | undefined;
  allowLoopbackForTest?: boolean;
  ca?: string | Buffer;
}

export function isDeniedAddress(address: string): boolean {
  const clean = address.replace(/^\[|\]$/gu, '').split('%')[0];
  const family = isIP(clean);
  if (family === 4) return deniedV4.check(clean, 'ipv4');
  if (family === 6) return deniedV6.check(clean, 'ipv6');
  return true;
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const value of secrets) {
    if (value) output = output.replaceAll(value, '[REDACTED]');
  }
  return output;
}

export function hostTransport(allowedOrigins: readonly string[], options: HostTransportOptions = {}): HostTransport {
  const origins = new Set(allowedOrigins.map(origin => {
    if (options.allowLoopbackForTest) {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname)) return parsed.origin;
    }
    return publicHttpsOrigin(origin).origin;
  }));
  return {async request({url, method = 'GET', body, includesCrop}, signal) {
    const target = new URL(url);
    if (!origins.has(target.origin) || target.username || target.password || target.hash || target.href.length > 4096 ||
      (method !== 'GET' && method !== 'POST') || (body !== undefined && (method !== 'POST' || Buffer.byteLength(body) > (includesCrop ? 3 * 1024 * 1024 : 48 * 1024))))
      throw new Error('网络请求超出插件授权范围。');
    if (isDesktopTest() && !options.allowLoopbackForTest) throw new Error('测试版已阻断外部插件请求。');
    const injectedHeaders: Record<string, string> = {};
    const usedSecrets: string[] = [];
    for (const binding of options.secretBindings ?? []) {
      if (binding.origin !== target.origin) continue;
      const value = options.secret?.(binding.slot);
      if (!value) throw new Error(`插件缺少已配置的密钥：${binding.slot}`);
      usedSecrets.push(value);
      const formatted = binding.prefix ? `${binding.prefix}${value}` : value;
      if (binding.in === 'query') target.searchParams.set(binding.name, formatted);
      else injectedHeaders[binding.name.toLowerCase()] = formatted;
    }
    if (target.href.length > 4096) throw new Error('网络请求超出插件授权范围。');
    // Resolve once and pin the checked address to the TLS connection.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
    const isTestLoopback = Boolean(options.allowLoopbackForTest && ['127.0.0.1', 'localhost'].includes(target.hostname));
    const {address, family} = isTestLoopback
      ? {address: '127.0.0.1', family: 4 as const}
      : await lookup(target.hostname, {family: 4});
    deadline.throwIfAborted();
    if (!isTestLoopback && isDeniedAddress(address)) throw new Error('插件请求域名解析到受限地址。');
    return new Promise((resolve, reject) => {
      const req = request(target, {method, signal: deadline, family,
        ...(options.ca ? {ca: options.ca} : {}),
        lookup: (_host, _options, callback) => callback(null, address, family), agent: false,
        headers: {accept: 'application/json', ...injectedHeaders,
          ...(body === undefined ? {} : {'content-type': 'application/json', 'content-length': Buffer.byteLength(body)})},
      }, response => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.destroy(); reject(new Error(`插件服务 HTTP ${status}。`)); return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) response.destroy(new Error('插件网络响应过大。'));
          else chunks.push(chunk);
        });
        response.on('error', error => reject(new Error(redactSecrets(error.message, usedSecrets))));
        response.on('end', () => resolve({status, body: redactSecrets(Buffer.concat(chunks).toString('utf8'), usedSecrets)}));
      });
      req.on('error', error => reject(new Error(redactSecrets(error.message, usedSecrets))));
      req.end(body);
    });
  }};
}
