/**
 * Surge 节点写法 → 节点模型。
 * 只做字段对应，不套用任何客户端的限制；各客户端的支持情况由对应生成器判断。
 */
import { ALIAS_TYPES, parseProxyLine } from '../../surge/parse.js';
import { bool, hasOwn, unq } from '../../util/text.js';
import { REASON } from '../../targets/reason.js';
import { toUrlSafeBase64 } from '../../util/base64.js';

const IP_VERSION = { dual: 'dual', 'v4-only': 'ipv4', 'v6-only': 'ipv6', 'prefer-v4': 'ipv4-prefer', 'prefer-v6': 'ipv6-prefer' };
/**
 * Surge 的 client-fingerprint → 节点模型中供其他客户端使用的 TLS 指纹：auto 为 Surge 推荐的指纹 apple-26，按 ios 对应；
 * none 为普通的 ClientHello，不设指纹（值为 null）。原值另存在 surge-client-fingerprint，生成 Surge 写法时使用（见 produce/surge.js）。
 */
export const SURGE_CLIENT_FP = { 'apple-26': 'ios', 'chromium-155': 'chrome', auto: 'ios', none: null };

function splitList(v) { return String(v).split(',').map(x => x.trim()).filter(Boolean); }
function headerPairs(v, sep) {
  const out = {};
  for (const part of String(v).split(sep)) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = unq(part.slice(i + 1).trim());
  }
  return out;
}

/** Shadow TLS 参数：握手 SNI 记在 host，不覆盖内层 TLS 的 sni；未写版本时按 Surge 的默认值 2。 */
function stlsOpts(P) {
  const o = P['shadow-tls-sni'] ? { host: P['shadow-tls-sni'] } : {};
  return Object.assign(o, { password: P['shadow-tls-password'], version: parseInt(P['shadow-tls-version'] || '2', 10) });
}

/**
 * 解析后的 Surge 节点（parseProxyLine 的结果）→ {node, approx} | {skip} | {builtin}。
 * approx 记录 Surge 特有、节点模型无法表达的参数。
 */
export function surgeProxyToNode(p) {
  const P = {}; for (const [k, v] of p.params) P[k] = v;
  const o = { name: p.name };
  const approx = [];
  const tls = () => {
    if (P['sni'] !== undefined && String(P['sni']).toLowerCase() !== 'off') o[(o.type === 'vmess' || o.type === 'vless') ? 'servername' : 'sni'] = P['sni'];
    if (P['skip-cert-verify'] !== undefined) o['skip-cert-verify'] = bool(P['skip-cert-verify']);
    if (P['server-cert-fingerprint-sha256']) o.fingerprint = String(P['server-cert-fingerprint-sha256']).replace(/:/g, '').toLowerCase();
    if (P['server-cert-verify-name']) o['name-cert-verify'] = P['server-cert-verify-name'];
    if (P['alpn']) o.alpn = splitList(P['alpn']);
    const fp = P['client-fingerprint'];
    if (hasOwn(SURGE_CLIENT_FP, fp)) {
      o['surge-client-fingerprint'] = fp;
      if (SURGE_CLIENT_FP[fp]) o['client-fingerprint'] = SURGE_CLIENT_FP[fp];
    }
    if (P['ech-config']) o['ech-opts'] = { enable: true, config: String(P['ech-config']).replace(/-/g, '+').replace(/_/g, '/') };
  };
  const ws = () => {
    if (!bool(P['ws'])) return;
    o.network = 'ws';
    const w = { path: P['ws-path'] || '/' };
    if (P['ws-headers']) w.headers = headerPairs(P['ws-headers'], '|');
    if (bool(P['ws-http-upgrade'])) w['v2ray-http-upgrade'] = true;
    o['ws-opts'] = w;
  };
  if (hasOwn(ALIAS_TYPES, p.type)) return { builtin: ALIAS_TYPES[p.type] };
  if (P['client-cert']) return { skip: REASON.clientCert };
  switch (p.type) {
    case 'http': case 'https':
      Object.assign(o, { type: 'http', server: p.server, port: p.port });
      if (P['username'] !== undefined) o.username = P['username'];
      if (P['password'] !== undefined) o.password = P['password'];
      if (p.type === 'https') { o.tls = true; tls(); }
      if (P['headers']) o.headers = headerPairs(P['headers'], ';');
      break;
    case 'socks5': case 'socks5-tls':
      Object.assign(o, { type: 'socks5', server: p.server, port: p.port });
      if (P['username'] !== undefined) o.username = P['username'];
      if (P['password'] !== undefined) o.password = P['password'];
      if (p.type === 'socks5-tls') {
        o.tls = true;
        if (P['skip-cert-verify'] !== undefined) o['skip-cert-verify'] = bool(P['skip-cert-verify']);
        if (P['server-cert-fingerprint-sha256']) o.fingerprint = String(P['server-cert-fingerprint-sha256']).replace(/:/g, '').toLowerCase();
      }
      o.udp = bool(P['udp-relay']);
      break;
    case 'ss': case 'custom': {
      // 旧式 custom 用位置参数写加密方式与密码：custom, 服务器, 端口, 加密方式, 密码, 模块地址
      const pos = p.type === 'custom' ? p.positional : [];
      Object.assign(o, { type: 'ss', server: p.server, port: p.port, cipher: String(P['encrypt-method'] || pos[0] || '').toLowerCase(), password: P['password'] || pos[1] || '' });
      o.udp = bool(P['udp-relay']);
      const hasObfs = !!P['obfs'], hasStls = !!P['shadow-tls-password'];
      if (hasObfs && hasStls) return { skip: '同时使用 obfs 与 Shadow TLS，无法用单一插件表示' };
      if (hasObfs) {
        o.plugin = 'obfs';
        o['plugin-opts'] = { mode: P['obfs'] };
        if (P['obfs-host']) o['plugin-opts'].host = P['obfs-host'];
        if (P['obfs-uri']) approx.push(REASON.noEquivalent('obfs-uri'));
      }
      if (hasStls) {
        if (!P['shadow-tls-sni']) return { skip: 'Shadow TLS 缺少 shadow-tls-sni' };
        o.plugin = 'shadow-tls';
        o['plugin-opts'] = stlsOpts(P);
      }
      if (P['udp-port']) approx.push(REASON.noEquivalent('udp-port'));
      break;
    }
    case 'snell': {
      const ver = parseInt(P['version'] || '1', 10);
      Object.assign(o, { type: 'snell', server: p.server, port: p.port, psk: P['psk'] || '', version: ver });
      o.udp = ver >= 3;
      if (P['obfs']) {
        if (ver >= 6) return { skip: 'Snell v6 不支持 obfs' };
        o['obfs-opts'] = { mode: P['obfs'] };
        if (P['obfs-host']) o['obfs-opts'].host = P['obfs-host'];
      }
      if (P['shadow-tls-password']) {
        if (P['obfs']) return { skip: 'Snell 同时使用 obfs 与 Shadow TLS' };
        if (!P['shadow-tls-sni']) return { skip: 'Shadow TLS 缺少 shadow-tls-sni' };
        o['obfs-opts'] = Object.assign({ mode: 'shadow-tls' }, stlsOpts(P));
      }
      if (P['reuse'] !== undefined && ver >= 4) o.reuse = bool(P['reuse']);
      if (P['mode'] && ver >= 6) o.mode = P['mode'];
      break;
    }
    case 'vmess': {
      Object.assign(o, { type: 'vmess', server: p.server, port: p.port, uuid: P['username'] || '', alterId: bool(P['vmess-aead']) ? 0 : 1 });
      const em = String(P['encrypt-method'] || 'auto').toLowerCase();
      o.cipher = em === 'chacha20-ietf-poly1305' ? 'chacha20-poly1305' : (em === 'aes-128-gcm' || em === 'none' ? em : 'auto');
      o.udp = true;
      if (bool(P['tls'])) { o.tls = true; tls(); }
      ws();
      break;
    }
    case 'vless': {
      Object.assign(o, { type: 'vless', server: p.server, port: p.port, uuid: P['username'] || '' });
      o.udp = true;
      if (P['flow']) o.flow = String(P['flow']).replace(/-udp443$/, '');
      if (P['encryption']) o.encryption = P['encryption'];
      if (P['reality-public-key']) {
        o.tls = true;
        o['reality-opts'] = { 'public-key': P['reality-public-key'] };
        if (P['reality-short-id']) o['reality-opts']['short-id'] = P['reality-short-id'];
        if (P['reality-mldsa65-verify']) o['reality-opts']['mldsa65-verify'] = toUrlSafeBase64(P['reality-mldsa65-verify']);
        tls();
      } else if (bool(P['tls'])) { o.tls = true; tls(); }
      if (bool(P['grpc'])) {
        o.network = 'grpc';
        o['grpc-opts'] = { 'grpc-service-name': P['grpc-service-name'] || '' };
        if (P['grpc-mode'] && P['grpc-mode'] !== 'gun') approx.push('grpc-mode=' + P['grpc-mode'] + ' 按 gun 处理');
      } else if (bool(P['xhttp'])) {
        o.network = 'xhttp';
        const x = {};
        if (P['xhttp-path']) x.path = P['xhttp-path'];
        if (P['xhttp-host']) x.host = P['xhttp-host'];
        if (P['xhttp-mode']) x.mode = P['xhttp-mode'];
        if (P['xhttp-headers']) x.headers = headerPairs(P['xhttp-headers'], '|');
        o['xhttp-opts'] = x;
        if (Object.keys(P).some(k => /^xhttp-(padding|session|seq|uplink|xmux|max|min|no)/.test(k))) approx.push('部分 xhttp 高级参数未转换');
      } else ws();
      break;
    }
    case 'trojan':
      Object.assign(o, { type: 'trojan', server: p.server, port: p.port, password: P['password'] || '' });
      o.udp = true; tls(); ws();
      break;
    case 'tuic': case 'tuic-v5': {
      Object.assign(o, { type: 'tuic', server: p.server, port: p.port });
      if (p.type === 'tuic-v5' || (P['uuid'] && !P['token'])) { o.uuid = P['uuid'] || ''; o.password = P['password'] || ''; }
      else o.token = P['token'] || '';
      o.udp = true; tls();
      if (!o.alpn) o.alpn = ['h3'];
      if (String(P['sni'] || '').toLowerCase() === 'off') o['disable-sni'] = true;
      if (P['port-hopping']) o.ports = String(P['port-hopping']).split(/[;,]/).map(x => x.trim()).filter(Boolean).join(',');
      break;
    }
    case 'hysteria2':
      Object.assign(o, { type: 'hysteria2', server: p.server, port: p.port, password: P['password'] || '' });
      o.udp = true; tls();
      if (P['port-hopping']) {
        o.ports = String(P['port-hopping']).split(/[;,]/).map(x => x.trim()).filter(Boolean).join(',');
        if (P['port-hopping-interval']) o['hop-interval'] = parseInt(P['port-hopping-interval'], 10);
      }
      if (P['gecko-password']) { o.obfs = 'gecko'; o['obfs-password'] = P['gecko-password']; }
      else if (P['salamander-password']) { o.obfs = 'salamander'; o['obfs-password'] = P['salamander-password']; }
      if (P['download-bandwidth']) o.down = String(P['download-bandwidth']);
      break;
    case 'anytls':
      Object.assign(o, { type: 'anytls', server: p.server, port: p.port, password: P['password'] || '' });
      o.udp = true; tls();
      if (P['reuse'] !== undefined && !bool(P['reuse'])) o['disable-reuse'] = true;
      break;
    case 'trust-tunnel':
      if (P['headers'] || P['client-random-auth-key']) return { skip: 'TrustTunnel 的 headers / client-random-auth-key 无法表示' };
      Object.assign(o, { type: 'trusttunnel', server: p.server, port: p.port, username: P['username'] || '', password: P['password'] || '' });
      if (P['client-random-prefix']) o['client-random-prefix'] = P['client-random-prefix'];
      o.udp = false; tls();
      if (bool(P['h3'])) o.quic = true;
      break;
    case 'ssh':
      if (P['private-key']) return { skip: REASON.sshKey };
      Object.assign(o, { type: 'ssh', server: p.server, port: p.port, username: P['username'] || '', password: P['password'] || '' });
      for (const k of ['server-fingerprint', 'idle-timeout']) if (P[k]) approx.push(REASON.noEquivalent(k));
      break;
    case 'wireguard':
      return { skip: 'WireGuard 节点的参数在单独的 [WireGuard] 段中' };
    default:
      return { skip: REASON.unsupportedNode(p.type) };
  }
  if (P['tfo'] !== undefined) o.tfo = bool(P['tfo']);
  if (P['ip-version'] && IP_VERSION[P['ip-version']]) o['ip-version'] = IP_VERSION[P['ip-version']];
  if (P['underlying-proxy']) o['dialer-proxy'] = P['underlying-proxy'];
  if (P['shadow-tls-password'] && !['ss', 'snell'].includes(o.type)) {
    o['shadow-tls-opts'] = stlsOpts(P);
  }
  return { node: o, approx };
}

/** 解析一行 Surge 节点；返回节点对象，内置策略返回 null，不支持时抛出 Error。 */
export function parseSurgeLine(line) {
  const p = parseProxyLine(line);
  if (!p) throw new Error('无法解析的 Surge 节点行');
  const r = surgeProxyToNode(p);
  if (r.builtin) return null;
  if (r.skip) throw new Error(r.skip);
  return r.node;
}
