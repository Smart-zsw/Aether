/**
 * 节点 → Surge 的 [Proxy] 写法。与 parse/surge.js 互逆。
 * Surge 不支持的协议或参数组合返回 {skip: 原因}。需要较新版本的参数（分级特性，见 features.js）由 opts.features 决定：
 * 目标不支持时省略该参数，节点照常连接；TrustTunnel 的 client-random-prefix 由服务器要求，省略后无法连接，目标不支持时返回 {skip}。
 */
import { proxyNameForLine } from '../../surge/parse.js';
import { SURGE_CLIENT_FP } from '../parse/surge.js';
import { hasOwn, q } from '../../util/text.js';
import { mbps } from '../model.js';
import { REASON } from '../../targets/reason.js';
import { sinceText } from '../../targets/features.js';

const SS_CIPHERS = new Set(['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'rc4', 'rc4-md5', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-ctr', 'aes-192-ctr',
  'aes-256-ctr', 'salsa20', 'chacha20', 'chacha20-ietf', 'none']);
const IP_VERSION = { dual: 'dual', ipv4: 'v4-only', ipv6: 'v6-only', 'ipv4-prefer': 'prefer-v4', 'ipv6-prefer': 'prefer-v6' };
/**
 * TLS 指纹（mihomo / Xray 分享链接的取值）→ Surge 的 client-fingerprint，按 Surge 手册中分享链接导入的对应关系：
 * Chromium 系 → chromium-155，Apple 系 → apple-26，firefox、golang 与随机类 → auto。uTLS 标识（如 hellochrome_120、HelloRandomizedALPN）
 * 去掉 hello 后按开头的浏览器名对应。无法识别时为 null。来自 Surge 写法的节点另有原值，见 surgeFp。
 */
const CLIENT_FP = [[/^(chrom|edge|android|360|qq)/, 'chromium-155'], [/^(safari|ios)/, 'apple-26'], [/^(firefox|golang|random)/, 'auto']];
const clientFp = v => { const s = String(v).toLowerCase().replace(/^hello/, ''); const m = CLIENT_FP.find(([re]) => re.test(s)); return m ? m[1] : null; };
/**
 * 来自 Surge 写法的节点中 client-fingerprint 的原值（surge-client-fingerprint，见 parse/surge.js），没有时为 null。
 * 原值对应的通用取值与节点的 client-fingerprint 不一致（规则或脚本改过指纹）时以 client-fingerprint 为准，也为 null。
 */
function surgeFp(n) {
  const v = n['surge-client-fingerprint'];
  return hasOwn(SURGE_CLIENT_FP, v) && SURGE_CLIENT_FP[v] === (n['client-fingerprint'] || null) ? v : null;
}
const VMESS_CIPHER = { 'chacha20-poly1305': 'chacha20-ietf-poly1305', 'aes-128-gcm': 'aes-128-gcm', none: 'none', auto: 'auto', zero: 'none' };

/**
 * opts.features：目标 Surge 支持的分级特性（键的集合：tls-fingerprint 对应 client-fingerprint，ech 对应 ech-config，
 * reality-mldsa65 对应 reality-mldsa65-verify，trusttunnel-client-random-prefix 对应 client-random-prefix），未提供时都不支持。
 * 返回 {out, ignored, approx} 或 {skip}；ignored 为节点用到、但因目标不支持而省略的特性，approx 为无法对应而省略的参数的说明。
 */
export function nodeToSurge(n, opts = {}) {
  const P = [], ignored = [], approx = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '') P.push(k + '=' + (typeof v === 'string' ? q(v) : v)); };
  const has = key => !!opts.features && opts.features.has(key);
  const feature = (key, k, v) => { if (has(key)) add(k, v); else ignored.push(key); };
  const addStls = o => { add('shadow-tls-password', o.password); add('shadow-tls-sni', o.host); add('shadow-tls-version', o.version || 3); };
  const tls = () => {
    add('sni', n['disable-sni'] ? 'off' : n.sni || n.servername);
    if (n['skip-cert-verify']) add('skip-cert-verify', true);
    if (n.fingerprint) add('server-cert-fingerprint-sha256', n.fingerprint);
    if (n['name-cert-verify']) add('server-cert-verify-name', n['name-cert-verify']);
    if (n.alpn) add('alpn', n.alpn.join(','));
    const orig = surgeFp(n);
    if (orig) feature('tls-fingerprint', 'client-fingerprint', orig);
    else if (n['client-fingerprint']) {
      const fp = clientFp(n['client-fingerprint']);
      if (fp) feature('tls-fingerprint', 'client-fingerprint', fp); else approx.push(REASON.clientFingerprint(n['client-fingerprint']));
    }
    if (n['ech-opts'] && n['ech-opts'].config) feature('ech', 'ech-config', n['ech-opts'].config);
  };
  const ws = (allowed) => {
    if (!n.network) return null;
    if (n.network !== 'ws' || !allowed.includes('ws')) return n.type + ' 不支持 ' + n.network + ' 传输';
    const o = n['ws-opts'] || {};
    add('ws', true);
    add('ws-path', o.path || '/');
    if (o.headers && Object.keys(o.headers).length) add('ws-headers', Object.entries(o.headers).map(([k, v]) => k + ':' + v).join('|'));
    if (o['v2ray-http-upgrade']) add('ws-http-upgrade', true);
    return null;
  };
  let type, err = null;
  switch (n.type) {
    case 'http':
      type = n.tls ? 'https' : 'http';
      add('username', n.username); add('password', n.password);
      if (n.tls) tls();
      if (n.headers) add('headers', Object.entries(n.headers).map(([k, v]) => k + ':' + v).join(';'));
      break;
    case 'socks5':
      type = n.tls ? 'socks5-tls' : 'socks5';
      add('username', n.username); add('password', n.password);
      if (n.tls) tls();
      if (n.udp) add('udp-relay', true);
      break;
    case 'ss':
      if (!SS_CIPHERS.has(n.cipher)) return { skip: REASON.cipher(n.cipher) };
      type = 'ss';
      add('encrypt-method', n.cipher); add('password', n.password);
      if (n.udp) add('udp-relay', true);
      if (n.plugin === 'obfs') { const o = n['plugin-opts'] || {}; add('obfs', o.mode || 'http'); add('obfs-host', o.host); }
      else if (n.plugin === 'shadow-tls') addStls(n['plugin-opts'] || {});
      else if (n.plugin) return { skip: REASON.ssPlugin(n.plugin) };
      break;
    case 'snell':
      type = 'snell';
      add('psk', n.psk); add('version', n.version || 1);
      if (n['obfs-opts']) {
        const o = n['obfs-opts'];
        if (o.mode === 'shadow-tls') addStls(o);
        else { add('obfs', o.mode); add('obfs-host', o.host); }
      }
      if (n.reuse !== undefined) add('reuse', n.reuse);
      add('mode', n.mode);
      break;
    case 'vmess':
      type = 'vmess';
      add('username', n.uuid);
      if (VMESS_CIPHER[n.cipher || 'auto'] === undefined) return { skip: REASON.vmessCipher(n.cipher) };
      if ((n.cipher || 'auto') !== 'auto') add('encrypt-method', VMESS_CIPHER[n.cipher]);
      if (!n.alterId) add('vmess-aead', true);
      if (n.tls) { add('tls', true); tls(); }
      err = ws(['ws']);
      break;
    case 'vless':
      type = 'vless';
      add('username', n.uuid);
      add('flow', n.flow);
      add('encryption', n.encryption);
      if (n['reality-opts']) {
        const r = n['reality-opts'];
        add('reality-public-key', r['public-key']); add('reality-short-id', r['short-id']);
        if (r['mldsa65-verify']) feature('reality-mldsa65', 'reality-mldsa65-verify', r['mldsa65-verify']);
        tls();
      }
      else if (n.tls) { add('tls', true); tls(); }
      if (n.network === 'grpc') { add('grpc', true); add('grpc-service-name', (n['grpc-opts'] || {})['grpc-service-name']); }
      else if (n.network === 'xhttp') {
        const o = n['xhttp-opts'] || {};
        add('xhttp', true); add('xhttp-path', o.path); add('xhttp-host', o.host); add('xhttp-mode', o.mode);
        if (o.headers && Object.keys(o.headers).length) add('xhttp-headers', Object.entries(o.headers).map(([k, v]) => k + ':' + v).join('|'));
      } else err = ws(['ws']);
      break;
    case 'trojan':
      if (n['reality-opts']) return { skip: 'Trojan 不支持 REALITY' };
      type = 'trojan';
      add('password', n.password);
      tls();
      err = ws(['ws']);
      break;
    case 'tuic':
      type = n.uuid ? 'tuic-v5' : 'tuic';
      if (n.uuid) { add('uuid', n.uuid); add('password', n.password); } else add('token', n.token);
      tls();
      if (n.ports) add('port-hopping', n.ports.split(',').join(';'));
      break;
    case 'hysteria2':
      if (n.obfs && !['salamander', 'gecko'].includes(n.obfs)) return { skip: '不支持 Hysteria2 混淆 ' + n.obfs };
      type = 'hysteria2';
      add('password', n.password);
      tls();
      if (n.ports) add('port-hopping', n.ports.split(',').join(';'));
      add('port-hopping-interval', n['hop-interval']);
      if (n.obfs) add(n.obfs + '-password', n['obfs-password']);
      add('download-bandwidth', mbps(n.down));
      break;
    case 'anytls':
      type = 'anytls';
      add('password', n.password);
      tls();
      if (n['disable-reuse']) add('reuse', false);
      break;
    case 'trusttunnel':
      type = 'trust-tunnel';
      add('username', n.username); add('password', n.password);
      if (n['client-random-prefix']) {
        if (!has('trusttunnel-client-random-prefix')) return { skip: REASON.randomPrefix('Surge ' + sinceText('surge', 'trusttunnel-client-random-prefix')) };
        add('client-random-prefix', n['client-random-prefix']);
      }
      tls();
      if (n.quic) add('h3', true);
      break;
    case 'ssh':
      if (n['private-key']) return { skip: 'SSH 私钥需要存入 Surge 密钥库，无法直接写入' };
      type = 'ssh';
      add('username', n.username); add('password', n.password);
      break;
    case 'wireguard': return { skip: 'WireGuard 需要单独的配置段，暂不支持写入' };
    default: return { skip: REASON.unsupportedNode(n.type) };
  }
  if (err) return { skip: err };
  if (n.tfo) add('tfo', true);
  if (n['ip-version'] && IP_VERSION[n['ip-version']]) add('ip-version', IP_VERSION[n['ip-version']]);
  if (n['dialer-proxy']) add('underlying-proxy', n['dialer-proxy']);
  if (n['shadow-tls-opts']) addStls(n['shadow-tls-opts']);
  const port = n.port || Number(String(n.ports).split(/[,-]/)[0]);
  return { out: proxyNameForLine(n.name) + ' = ' + [type, n.server, port].concat(P).join(', '), ignored, approx };
}
