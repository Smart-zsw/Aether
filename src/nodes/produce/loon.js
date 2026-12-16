/**
 * 节点 → Loon 节点行（[Proxy] 中「名称 = 协议,服务器,端口,…」的部分，不含名称）。
 * 依据 Loon 3.5.3 正式版：Snell、XHTTP、gRPC、VLESS Encryption、Hysteria2 Gecko 只在测试版中提供，按不支持处理。
 */
import { REASON } from '../../targets/reason.js';

const SS_CIPHERS = new Set(['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'rc4', 'rc4-md5', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-ctr',
  'aes-192-ctr', 'aes-256-ctr', 'bf-cfb', 'camellia-128-cfb', 'camellia-192-cfb', 'camellia-256-cfb', 'cast5-cfb', 'des-cfb', 'idea-cfb',
  'rc2-cfb', 'seed-cfb', 'salsa20', 'chacha20', 'chacha20-ietf']);
const VMESS_CIPHER = { auto: 'auto', 'aes-128-gcm': 'aes-128-gcm', 'chacha20-poly1305': 'chacha20-ietf-poly1305', none: 'none' };
const IP_VERSION = { ipv4: 'v4-only', ipv6: 'v6-only', 'ipv4-prefer': 'prefer-v4', 'ipv6-prefer': 'prefer-v6', dual: 'dual' };

/** 值里含逗号或空白时整体加双引号；Loon 没有转义写法，值本身含双引号或换行时无法表示（返回 null）。 */
function val(v) {
  const s = String(v);
  if (/["\r\n]/.test(s)) return null;
  return /[,\s]/.test(s) ? '"' + s + '"' : s;
}
/** 位置参数里的密码、UUID 一律加双引号。 */
function quoted(v) { const s = String(v); return /["\r\n]/.test(s) ? null : '"' + s + '"'; }

/** 节点 → {out, approx} 或 {skip}。 */
export function nodeToLoon(n) {
  const approx = [];
  const parts = [];
  const opts = [];
  let bad = false;
  const add = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    const x = val(v);
    if (x === null) bad = true; else opts.push(k + '=' + x);
  };
  const pos = v => { const x = quoted(v); if (x === null) bad = true; else parts.push(x); };
  const tls = (withFlag) => {
    if (withFlag) add('over-tls', 'true');
    add('sni', n.sni || n.servername);
    if (n['skip-cert-verify']) add('skip-cert-verify', 'true');
    if (n.alpn && n.alpn.length) add('alpn', n.alpn.join(','));
    if (n.fingerprint) add('tls-cert-sha256', n.fingerprint);
    if (n['reality-opts']) {
      add('public-key', n['reality-opts']['public-key']); add('short-id', n['reality-opts']['short-id']);
      if (n['reality-opts']['mldsa65-verify']) approx.push(REASON.mldsa65);
    }
    if (n['ech-opts']) approx.push(REASON.ech);
  };
  const transport = (allowed) => {
    const net = n.network || 'tcp';
    if (!allowed.includes(net)) return '3.5.3 版不支持 ' + net + ' 传输';
    if (net === 'ws') {
      const o = n['ws-opts'] || {};
      if (o['v2ray-http-upgrade']) return REASON.httpUpgrade;
      const h = o.headers || {};
      add('transport', 'ws'); add('path', o.path || '/'); add('host', h.Host || h.host);
      if (Object.keys(h).some(k => k.toLowerCase() !== 'host')) approx.push(REASON.wsHostOnly);
    } else if (net === 'http') {
      const o = n['http-opts'] || {};
      const h = (o.headers && (o.headers.Host || o.headers.host)) || [];
      add('transport', 'http'); add('path', [].concat(o.path || '/')[0]); add('host', [].concat(h)[0]);
    } else add('transport', 'tcp');
    return null;
  };
  let err = null;
  switch (n.type) {
    case 'ss': {
      if (!SS_CIPHERS.has(n.cipher)) return { skip: REASON.cipher(n.cipher) };
      parts.push('Shadowsocks', n.server, n.port, n.cipher); pos(n.password);
      const o = n['plugin-opts'] || {};
      if (n.plugin === 'obfs') { add('obfs-name', o.mode || 'http'); add('obfs-host', o.host); add('obfs-uri', o.path); }
      else if (n.plugin === 'shadow-tls') { add('shadow-tls-password', o.password); add('shadow-tls-sni', o.host); add('shadow-tls-version', o.version || 3); }
      else if (n.plugin) return { skip: REASON.ssPlugin(n.plugin) };
      if (n['udp-over-tcp'] && n.plugin !== 'obfs') add('udp-over-tcp', 'true');
      break;
    }
    case 'vmess': {
      const c = VMESS_CIPHER[n.cipher || 'auto'];
      if (!c) return { skip: REASON.vmessCipher(n.cipher) };
      parts.push('VMess', n.server, n.port, c); pos(n.uuid);
      err = transport(['tcp', 'ws', 'http']);
      add('alterId', n.alterId || 0);
      if (n.tls) tls(true);
      break;
    }
    case 'vless':
      if (n.encryption && n.encryption !== 'none') return { skip: 'VLESS Encryption 需要 3.5.4 或更新版本' };
      parts.push('VLESS', n.server, n.port); pos(n.uuid);
      err = transport(['tcp', 'ws', 'http']);
      add('flow', n.flow);
      if (n.tls || n['reality-opts']) tls(true);
      break;
    case 'trojan':
      parts.push('Trojan', n.server, n.port); pos(n.password);
      err = transport(['tcp', 'ws']);
      tls(false);
      break;
    case 'hysteria2':
      if (n.obfs && n.obfs !== 'salamander') return { skip: 'Hysteria2 ' + n.obfs + ' 混淆需要 3.5.4 或更新版本' };
      parts.push('Hysteria2', n.server, n.port); pos(n.password);
      tls(false);
      if (n.obfs) add('salamander-password', n['obfs-password']);
      if (n.ports) { add('server-ports', n.ports); add('hop-interval', n['hop-interval']); }
      if (n.down) { const m = /^\s*(\d+)/.exec(String(n.down)); if (m) add('download-bandwidth', m[1]); }
      break;
    case 'anytls':
      parts.push('AnyTLS', n.server, n.port); pos(n.password);
      tls(false);
      break;
    case 'http':
      parts.push(n.tls ? 'https' : 'http', n.server, n.port);
      if (n.username !== undefined) { parts.push(n.username); pos(n.password || ''); }
      if (n.tls) tls(false);
      if (n.headers) approx.push(REASON.httpHeaders);
      break;
    case 'socks5':
      parts.push('socks5', n.server, n.port);
      if (n.username !== undefined) { parts.push(n.username); pos(n.password || ''); }
      if (n.tls) tls(true);
      break;
    case 'snell':
      return { skip: 'Snell 需要 3.5.4 或更新版本' };
    default:
      return { skip: REASON.unsupportedNode(n.type) };
  }
  if (err) return { skip: err };
  if (/^(ss|vmess|vless|trojan|hysteria2|anytls|socks5)$/.test(n.type)) add('udp', n.udp ? 'true' : 'false');
  if (n.tfo) add('fast-open', 'true');
  if (n['ip-version'] && IP_VERSION[n['ip-version']]) add('ip-mode', IP_VERSION[n['ip-version']]);
  if (bad) return { skip: '密码或参数中含有双引号或换行，无法表示' };
  if (parts.some(p => /[,\s"]/.test(String(p)) && !/^".*"$/.test(String(p)))) return { skip: '用户名中含有逗号或空白，无法表示' };
  return { out: parts.concat(opts).join(','), approx };
}
