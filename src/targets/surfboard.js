/** Surfboard（Android）托管配置：能力表与 [General] 写法，生成过程见 surge-dialect.js。 */
import { kvGet } from '../surge/parse.js';
import { REASON } from './reason.js';
import { dnsServers, encryptedDnsBy, ipv6On, isHttpUrl, testTimeout } from './common.js';
import { buildSurgeDialect, checkSurgeDialect } from './surge-dialect.js';

const ID = 'surfboard';
/** 支持的内置策略（写法与 Surge 相同）。 */
const BUILTINS = { DIRECT: 'DIRECT', REJECT: 'REJECT', 'REJECT-DROP': 'REJECT-DROP', 'REJECT-NO-DROP': 'REJECT-NO-DROP', 'REJECT-TINYGIF': 'REJECT-TINYGIF' };
/** Surfboard 的内置策略名（含全局模式使用的 Global Proxy），节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(Object.values(BUILTINS).concat('Global Proxy'));
const TLS = ['sni', 'skip-cert-verify', 'server-cert-fingerprint-sha256'];
const XHTTP = /^xhttp(-|$)/;

const C = {
  id: ID,
  params: {
    http: ['username', 'password'], https: ['username', 'password'].concat(TLS), socks5: ['username', 'password', 'udp-relay'],
    'socks5-tls': ['username', 'password', 'udp-relay'].concat(TLS),
    'h2-connect': ['username', 'password', 'headers', 'max-streams', 'udp-relay'].concat(TLS),
    ss: ['encrypt-method', 'password', 'udp-relay', 'obfs', 'obfs-host', 'obfs-uri'],
    vmess: ['username', 'tls', 'ws', 'ws-path', 'ws-headers', 'vmess-aead', 'encrypt-method', 'udp-relay'].concat(TLS),
    vless: ['username', 'tls', 'flow', 'reality-public-key', 'reality-short-id', 'encryption', 'udp-relay', 'alpn', 'server-cert-verify-name',
      'ws', 'ws-path', 'ws-headers', 'ws-http-upgrade', 'grpc', 'grpc-service-name', 'grpc-mode', 'grpc-authority', XHTTP].concat(TLS),
    trojan: ['password', 'ws', 'ws-path', 'ws-headers', 'udp-relay'].concat(TLS),
    hysteria2: ['password', 'download-bandwidth', 'port-hopping', 'port-hopping-interval', 'salamander-password', 'gecko-password', 'udp-relay'].concat(TLS),
    'tuic-v5': ['uuid', 'password', 'alpn', 'port-hopping', 'port-hopping-interval', 'udp-relay'].concat(TLS),
    anytls: ['password', 'reuse', 'udp-relay'].concat(TLS),
    snell: ['psk', 'version', 'obfs', 'obfs-host', 'obfs-uri', 'udp-relay'],
    wireguard: ['section-name'],
  },
  common: ['underlying-proxy', 'block-quic'],
  supported: null,
  ssCiphers: new Set(['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
    '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', 'none']),
  // http / socks5 的用户名与密码只接受位置参数
  positionalAuth: true,
  // 这些协议在 Surge 中始终转发 UDP，客户端的默认值各不相同，统一写明
  udpOn: new Set(['vmess', 'vless', 'trojan', 'hysteria2', 'tuic-v5', 'anytls']),
  tuicV5Only: true,
  builtins: BUILTINS,
  reserved: RESERVED,
  groupTypes: { select: 'select', 'url-test': 'url-test', fallback: 'fallback', 'load-balance': 'load-balance', smart: 'url-test', subnet: 'subnet', ssid: 'subnet' },
  groupParams: { 'url-test': ['url', 'interval', 'tolerance', 'timeout'], fallback: ['url', 'interval', 'timeout'], 'load-balance': ['persistent'] },
  groupCommon: ['hidden', 'no-alert'],
  httpTestUrl: true,
  rulesetOpts: new Set(['no-resolve', 'update-interval']),
  hostSetKeys: true,
  wireguardSections: true,
  general: generalLines,
};

export function buildSurfboard(model, opts) { return buildSurgeDialect(C, model, opts); }

/** 发布前检查，见 checkSurgeDialect。 */
export const check = out => checkSurgeDialect(C, out);

/** [General]：加密 DNS 只保留支持的协议，测速地址须为 http。 */
function generalLines(model) {
  const get = k => kvGet(model.general, k);
  const rep = model.report, out = [];
  const dns = dnsServers(model);
  if (dns.length) out.push('dns-server = ' + dns.join(', '));
  const enc = encryptedDnsBy(model, ID, { https: 'ok', h3: 'ok', quic: 'ok', tls: 'ok', tcp: 'ok' }).ok;
  if (enc) out.push('encrypted-dns-server = ' + enc.join(', '));
  for (const k of ['encrypted-dns-skip-cert-verification', 'skip-proxy', 'always-real-ip', 'udp-policy-not-supported-behaviour']) if (get(k)) out.push(k + ' = ' + get(k));
  out.push('ipv6 = ' + ipv6On(model));
  for (const k of ['proxy-test-url', 'internet-test-url']) {
    if (!get(k)) continue;
    if (isHttpUrl(get(k))) out.push(k + ' = ' + get(k)); else rep.other.push({ item: '[General] ' + k, target: ID, reason: REASON.httpTestUrl });
  }
  const timeout = testTimeout(model);
  if (timeout) out.push('test-timeout = ' + Math.max(1, Math.round(timeout)));
  return out;
}
