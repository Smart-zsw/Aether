/**
 * 节点 → Surge 的 [Proxy] 写法。与 parse/surge.js 互逆。
 * Surge 不支持的协议或参数组合返回 {skip: 原因}；需要较新版本的参数由 opts 决定：
 * 不支持 client-fingerprint 时省略该参数，不支持 ECH 时跳过整个节点。
 */
import { proxyNameForLine } from '../../surge/parse.js';
import { q } from '../../util/text.js';

export const SURGE_SS_CIPHERS = new Set(['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'rc4', 'rc4-md5', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-ctr', 'aes-192-ctr',
  'aes-256-ctr', 'salsa20', 'chacha20', 'chacha20-ietf', 'none']);
const IP_VERSION = { dual: 'dual', ipv4: 'v4-only', ipv6: 'v6-only', 'ipv4-prefer': 'prefer-v4', 'ipv6-prefer': 'prefer-v6' };
const CLIENT_FP = { chrome: 'chromium-155', edge: 'chromium-155', chromium: 'chromium-155', ios: 'apple-26', safari: 'apple-26' };
const VMESS_CIPHER = { 'chacha20-poly1305': 'chacha20-ietf-poly1305', 'aes-128-gcm': 'aes-128-gcm', none: 'none', auto: 'auto', zero: 'none' };

/** mihomo 的带宽写法（纯数字为 Mbps，也可带单位如 "1 Gbps"、"500 Kbps"）换算为 Surge 使用的整数 Mbps。 */
export function mbps(v) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)(?:bps|b)?\s*$/i.exec(String(v == null ? '' : v));
  if (!m) return undefined;
  const r = Number(m[1]) * ({ k: 0.001, m: 1, g: 1000, t: 1e6 }[m[2].toLowerCase()] || 1);
  return r >= 1 ? Math.round(r) : undefined;
}

/**
 * opts.clientFingerprint / opts.ech：目标 Surge 是否支持 client-fingerprint、ech-config（Mac 6.13 / iOS 6.1 起）。
 * 返回 {line} 或 {skip}。
 */
export function nodeToSurge(n, opts = {}) {
  const P = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '') P.push(k + '=' + (typeof v === 'string' ? q(v) : v)); };
  const addStls = o => { add('shadow-tls-password', o.password); add('shadow-tls-sni', o.host); add('shadow-tls-version', o.version || 3); };
  const tls = () => {
    add('sni', n['disable-sni'] ? 'off' : n.sni || n.servername);
    if (n['skip-cert-verify']) add('skip-cert-verify', true);
    if (n.fingerprint) add('server-cert-fingerprint-sha256', n.fingerprint);
    if (n['name-cert-verify']) add('server-cert-verify-name', n['name-cert-verify']);
    if (n.alpn) add('alpn', n.alpn.join(','));
    if (opts.clientFingerprint && CLIENT_FP[n['client-fingerprint']]) add('client-fingerprint', CLIENT_FP[n['client-fingerprint']]);
    if (n['ech-opts'] && n['ech-opts'].config) {
      if (!opts.ech) return 'ECH 需要 Surge Mac 6.13 / iOS 6.1 或更新版本';
      add('ech-config', n['ech-opts'].config);
    }
    return null;
  };
  const ws = (allowed) => {
    if (!n.network) return null;
    if (n.network !== 'ws' || !allowed.includes('ws')) return 'Surge 的 ' + n.type + ' 不支持 ' + n.network + ' 传输';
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
      if (n.tls) err = tls();
      if (n.headers) add('headers', Object.entries(n.headers).map(([k, v]) => k + ':' + v).join(';'));
      break;
    case 'socks5':
      type = n.tls ? 'socks5-tls' : 'socks5';
      add('username', n.username); add('password', n.password);
      if (n.tls) err = tls();
      if (n.udp) add('udp-relay', true);
      break;
    case 'ss':
      if (!SURGE_SS_CIPHERS.has(n.cipher)) return { skip: 'Surge 不支持加密方式 ' + n.cipher };
      type = 'ss';
      add('encrypt-method', n.cipher); add('password', n.password);
      if (n.udp) add('udp-relay', true);
      if (n.plugin === 'obfs') { const o = n['plugin-opts'] || {}; add('obfs', o.mode || 'http'); add('obfs-host', o.host); }
      else if (n.plugin === 'shadow-tls') addStls(n['plugin-opts'] || {});
      else if (n.plugin) return { skip: 'Surge 不支持 ss 插件 ' + n.plugin };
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
      if (VMESS_CIPHER[n.cipher || 'auto'] === undefined) return { skip: 'Surge 不支持 VMess 加密方式 ' + n.cipher };
      if ((n.cipher || 'auto') !== 'auto') add('encrypt-method', VMESS_CIPHER[n.cipher]);
      if (!n.alterId) add('vmess-aead', true);
      if (n.tls) { add('tls', true); err = tls(); }
      err = err || ws(['ws']);
      break;
    case 'vless':
      type = 'vless';
      add('username', n.uuid);
      add('flow', n.flow);
      add('encryption', n.encryption);
      if (n['reality-opts']) { add('reality-public-key', n['reality-opts']['public-key']); add('reality-short-id', n['reality-opts']['short-id']); err = tls(); }
      else if (n.tls) { add('tls', true); err = tls(); }
      if (n.network === 'grpc') { add('grpc', true); add('grpc-service-name', (n['grpc-opts'] || {})['grpc-service-name']); }
      else if (n.network === 'xhttp') {
        const o = n['xhttp-opts'] || {};
        add('xhttp', true); add('xhttp-path', o.path); add('xhttp-host', o.host); add('xhttp-mode', o.mode);
        if (o.headers && Object.keys(o.headers).length) add('xhttp-headers', Object.entries(o.headers).map(([k, v]) => k + ':' + v).join('|'));
      } else err = err || ws(['ws']);
      break;
    case 'trojan':
      if (n['reality-opts']) return { skip: 'Surge 的 Trojan 不支持 REALITY' };
      type = 'trojan';
      add('password', n.password);
      err = tls() || ws(['ws']);
      break;
    case 'tuic':
      type = n.uuid ? 'tuic-v5' : 'tuic';
      if (n.uuid) { add('uuid', n.uuid); add('password', n.password); } else add('token', n.token);
      err = tls();
      if (n.ports) add('port-hopping', n.ports.split(',').join(';'));
      break;
    case 'hysteria2':
      if (n.obfs && !['salamander', 'gecko'].includes(n.obfs)) return { skip: 'Surge 不支持 Hysteria 2 混淆 ' + n.obfs };
      type = 'hysteria2';
      add('password', n.password);
      err = tls();
      if (n.ports) add('port-hopping', n.ports.split(',').join(';'));
      add('port-hopping-interval', n['hop-interval']);
      if (n.obfs) add(n.obfs + '-password', n['obfs-password']);
      add('download-bandwidth', mbps(n.down));
      break;
    case 'anytls':
      type = 'anytls';
      add('password', n.password);
      err = tls();
      if (n['disable-reuse']) add('reuse', false);
      break;
    case 'trusttunnel':
      type = 'trust-tunnel';
      add('username', n.username); add('password', n.password);
      err = tls();
      if (n.quic) add('h3', true);
      break;
    case 'ssh':
      if (n['private-key']) return { skip: 'SSH 私钥需要存入 Surge 密钥库，无法直接写入' };
      type = 'ssh';
      add('username', n.username); add('password', n.password);
      break;
    case 'ssr': return { skip: 'Surge 不支持 SSR' };
    case 'hysteria': return { skip: 'Surge 不支持 Hysteria v1' };
    case 'wireguard': return { skip: 'Surge 的 WireGuard 需要单独的配置段，暂不支持写入' };
    default: return { skip: 'Surge 不支持的节点类型 ' + n.type };
  }
  if (err) return { skip: err };
  if (n.tfo) add('tfo', true);
  if (n['ip-version'] && IP_VERSION[n['ip-version']]) add('ip-version', IP_VERSION[n['ip-version']]);
  if (n['dialer-proxy']) add('underlying-proxy', n['dialer-proxy']);
  if (n['shadow-tls-opts']) addStls(n['shadow-tls-opts']);
  const port = n.port || Number(String(n.ports).split(/[,-]/)[0]);
  return { line: proxyNameForLine(n.name) + ' = ' + [type, n.server, port].concat(P).join(', ') };
}
