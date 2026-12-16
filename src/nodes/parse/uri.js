/**
 * 节点链接解析：ss、ssr、vmess、vless、trojan、hysteria、hysteria2/hy2、tuic、wireguard/wg、anytls、socks、http(s)。
 * 每个解析器返回 mihomo 字段命名的节点对象（未规范化），无法识别时抛出 Error。
 */
import { decodeBase64, toUrlSafeBase64 } from '../../util/base64.js';
import { parseUri, pctDecode } from '../../util/uri.js';
import { toBool, isUuid } from '../model.js';

const truthy = v => toBool(v) === true;
const list = v => (v == null || v === '' ? undefined : String(v).split(',').map(s => s.trim()).filter(Boolean));
const num = v => (v == null || v === '' || isNaN(Number(v)) ? undefined : Number(v));

/** TLS 相关的通用参数（Xray 分享链接约定）。 */
function applyTls(n, p, { sniKey = 'sni' } = {}) {
  const sni = p.sni || p.peer || p.servername;
  if (sni) n[sniKey] = sni;
  if (p.alpn) n.alpn = list(p.alpn);
  if (p.fp) n['client-fingerprint'] = p.fp;
  if (truthy(p.allowinsecure) || truthy(p.insecure) || truthy(p.allow_insecure) || truthy(p['skip-cert-verify'])) n['skip-cert-verify'] = true;
  if (p.pinsha256 || p.fingerprint) n.fingerprint = String(p.pinsha256 || p.fingerprint).replace(/:/g, '').toLowerCase();
  if (p.ech) n['ech-opts'] = { enable: true, config: p.ech };
}

/** 传输层参数（type / network、host、path、serviceName、mode、headerType）。 */
function applyTransport(n, p) {
  let type = String(p.type || p.network || p.net || 'tcp').toLowerCase();
  const host = p.host || p.obfsparam;
  const path = p.path;
  if (type === 'tcp' && String(p.headertype).toLowerCase() === 'http') {
    n.network = 'http';
    n['http-opts'] = { path: path ? list(path) : ['/'], headers: host ? { Host: list(host) } : undefined };
    return;
  }
  if (type === 'tcp' || type === 'raw' || type === 'none') return;
  if (type === 'websocket') type = 'ws';
  if (type === 'ws') {
    n.network = 'ws';
    n['ws-opts'] = { path: path || '/', headers: host ? { Host: host } : undefined };
    return;
  }
  if (type === 'httpupgrade') {
    n.network = 'ws';
    n['ws-opts'] = { path: path || '/', headers: host ? { Host: host } : undefined, 'v2ray-http-upgrade': true };
    return;
  }
  if (type === 'grpc' || type === 'gun') {
    n.network = 'grpc';
    n['grpc-opts'] = { 'grpc-service-name': p.servicename || p.path || '' };
    return;
  }
  if (type === 'h2' || type === 'http') {
    n.network = 'h2';
    n['h2-opts'] = { host: host ? list(host) : undefined, path: path || '/' };
    return;
  }
  if (type === 'xhttp' || type === 'splithttp') {
    n.network = 'xhttp';
    n['xhttp-opts'] = { path: path || '/', host: host || undefined, mode: p.mode || undefined };
    return;
  }
  throw new Error('不支持的传输方式 ' + type);
}

function nameOf(u, fallback) { return u.fragment || fallback; }

// ── ss ──
function parseSS(s) {
  const body = s.slice(5);
  const hashAt = body.indexOf('#');
  const name = hashAt >= 0 ? pctDecode(body.slice(hashAt + 1)) : '';
  let main = hashAt >= 0 ? body.slice(0, hashAt) : body;
  // 标准 Base64 的 userinfo 可能含 /，会被当成路径起点；在 @ 之前转义掉
  const qAt0 = main.indexOf('?'), head = qAt0 >= 0 ? main.slice(0, qAt0) : main, at0 = head.lastIndexOf('@');
  if (at0 > 0) main = head.slice(0, at0).replace(/\//g, '%2F') + head.slice(at0) + (qAt0 >= 0 ? main.slice(qAt0) : '');
  let u = parseUri('ss://' + main);
  let method, password;
  if (u && u.host && u.port && u.userinfo != null) {
    // SIP002：userinfo 为 Base64(method:password) 或明文 method:password
    const decoded = u.userinfo.includes(':') ? null : decodeBase64(pctDecode(u.userinfo));
    const cred = decoded != null && decoded.includes(':') ? decoded : pctDecode(u.userinfo);
    const c = cred.indexOf(':');
    if (c < 0) throw new Error('无法解析 ss 认证信息');
    method = cred.slice(0, c); password = cred.slice(c + 1);
  } else {
    // 旧式：ss://Base64(method:password@host:port)
    const q = main.indexOf('?');
    const decoded = decodeBase64(q >= 0 ? main.slice(0, q) : main);
    if (!decoded) throw new Error('无法解析 ss 链接');
    u = parseUri('ss://' + decoded.replace(/^([^:]+):(.*)@([^@]+)$/, (m, a, b, c) => encodeURIComponent(a) + ':' + encodeURIComponent(b) + '@' + c) + (q >= 0 ? main.slice(q) : ''));
    if (!u || !u.port) throw new Error('无法解析 ss 链接');
    method = u.user; password = u.pass;
  }
  const n = { name, type: 'ss', server: u.host, port: u.port, cipher: method.toLowerCase(), password, udp: true };
  const plugin = u.params.plugin;
  if (plugin) applySsPlugin(n, plugin);
  if (truthy(u.params['udp-over-tcp']) || truthy(u.params.uot)) n['udp-over-tcp'] = true;
  return n;
}

function applySsPlugin(n, plugin) {
  const parts = plugin.split(';');
  const kind = parts.shift().toLowerCase();
  const o = {};
  for (const kv of parts) { const e = kv.indexOf('='); o[(e >= 0 ? kv.slice(0, e) : kv).toLowerCase()] = e >= 0 ? kv.slice(e + 1) : 'true'; }
  if (kind === 'obfs-local' || kind === 'simple-obfs' || kind === 'obfs') {
    n.plugin = 'obfs';
    n['plugin-opts'] = { mode: o.obfs || 'http', host: o['obfs-host'] || undefined };
  } else if (kind === 'v2ray-plugin') {
    n.plugin = 'v2ray-plugin';
    n['plugin-opts'] = { mode: o.mode === 'quic' ? 'quic' : 'websocket', tls: o.tls === 'true' || undefined, host: o.host, path: o.path, mux: o.mux === 'true' || undefined };
  } else if (kind === 'shadow-tls') {
    n.plugin = 'shadow-tls';
    n['plugin-opts'] = { host: o.host, password: o.password, version: num(o.version) || 3 };
  } else {
    throw new Error('不支持的 ss 插件 ' + kind);
  }
}

// ── ssr ──
function parseSSR(s) {
  const decoded = decodeBase64(s.slice(6).replace(/#.*$/, ''));
  if (!decoded) throw new Error('无法解析 ssr 链接');
  const [main, query = ''] = decoded.split('/?');
  const parts = main.split(':');
  if (parts.length < 6) throw new Error('无法解析 ssr 链接');
  const pwd = parts.pop(), obfs = parts.pop(), method = parts.pop(), protocol = parts.pop(), port = parts.pop();
  const server = parts.join(':');
  const p = {};
  for (const kv of query.split('&')) { const e = kv.indexOf('='); if (e > 0) p[kv.slice(0, e)] = decodeBase64(kv.slice(e + 1)) || ''; }
  return {
    name: p.remarks || '', type: 'ssr', server, port: Number(port), cipher: method, password: decodeBase64(pwd) || '',
    protocol, obfs, 'protocol-param': p.protoparam || undefined, 'obfs-param': p.obfsparam || undefined, udp: true,
  };
}

// ── vmess ──
function parseVMess(s) {
  const raw = s.slice(8);
  const u = parseUri(s);
  if (u && u.userinfo && isUuid(u.user) && u.port) {
    // 标准节点链接 vmess://uuid@host:port?...
    const n = { name: nameOf(u, ''), type: 'vmess', server: u.host, port: u.port, uuid: u.user, alterId: num(u.params.alterid || u.params.aid) || 0, cipher: u.params.encryption || u.params.scy || 'auto', udp: true };
    if (['tls', 'reality'].includes(String(u.params.security).toLowerCase())) { n.tls = true; applyTls(n, u.params, { sniKey: 'servername' }); }
    applyTransport(n, u.params);
    return n;
  }
  const q = raw.search(/[?#]/);
  const decoded = decodeBase64(q >= 0 ? raw.slice(0, q) : raw);
  if (!decoded) throw new Error('无法解析 vmess 链接');
  if (decoded.trim().startsWith('{')) {
    // v2rayN 格式：Base64(JSON)
    let j;
    try { j = JSON.parse(decoded); } catch (e) { throw new Error('vmess JSON 无效'); }
    const p = {};
    for (const k of Object.keys(j)) p[k.toLowerCase()] = typeof j[k] === 'string' ? j[k].trim() : j[k];
    const n = { name: String(p.ps || ''), type: 'vmess', server: p.add, port: num(p.port), uuid: p.id, alterId: num(p.aid) || 0, cipher: p.scy || 'auto', udp: true };
    const tls = String(p.tls || '').toLowerCase();
    if (tls === 'tls' || tls === 'reality' || tls === '1' || tls === 'true') { n.tls = true; applyTls(n, p, { sniKey: 'servername' }); }
    applyTransport(n, { type: p.net, host: p.host, path: p.path, headertype: p.type, servicename: p.path });
    if (n.network === 'grpc') n['grpc-opts']['grpc-service-name'] = p.path || p.servicename || '';
    return n;
  }
  // Shadowrocket 旧格式：Base64(method:uuid@host:port)?remarks=...&obfs=websocket&tls=1
  const m = /^([^:]+):([^@]+)@(.+):(\d+)$/.exec(decoded.trim());
  if (!m) throw new Error('无法解析 vmess 链接');
  const params = parseUri('x://h' + (q >= 0 ? raw.slice(q) : '')).params;
  const n = { name: params.remarks || '', type: 'vmess', server: m[3].replace(/^\[|\]$/g, ''), port: Number(m[4]), uuid: m[2], alterId: num(params.alterid) || 0, cipher: m[1], udp: true };
  if (truthy(params.tls)) { n.tls = true; if (params.peer) n.servername = params.peer; if (truthy(params.allowinsecure)) n['skip-cert-verify'] = true; }
  if (params.obfs === 'websocket') applyTransport(n, { type: 'ws', host: params.obfsparam, path: params.path });
  return n;
}

// ── vless ──
function parseVLESS(s) {
  const u = parseUri(s);
  if (!u || !u.user || !u.port) throw new Error('无法解析 vless 链接');
  const p = u.params;
  const n = { name: nameOf(u, ''), type: 'vless', server: u.host, port: u.port, uuid: u.user, udp: true };
  if (p.flow) n.flow = p.flow;
  if (p.encryption && p.encryption !== 'none') n.encryption = p.encryption;
  const sec = String(p.security || '').toLowerCase();
  if (sec === 'tls' || sec === 'reality' || sec === 'xtls') {
    n.tls = true;
    applyTls(n, p, { sniKey: 'servername' });
    if (sec === 'reality') {
      if (!p.pbk) throw new Error('REALITY 缺少公钥');
      n['reality-opts'] = { 'public-key': p.pbk, 'short-id': p.sid || undefined, 'mldsa65-verify': p.pqv ? toUrlSafeBase64(p.pqv) : undefined };
    }
  }
  applyTransport(n, p);
  return n;
}

// ── trojan ──
function parseTrojan(s) {
  const u = parseUri(s);
  if (!u || u.userinfo == null || !u.port) throw new Error('无法解析 trojan 链接');
  const p = u.params;
  const n = { name: nameOf(u, ''), type: 'trojan', server: u.host, port: u.port, password: pctDecode(u.userinfo), udp: true };
  applyTls(n, p);
  if (String(p.security).toLowerCase() === 'reality' && p.pbk) n['reality-opts'] = { 'public-key': p.pbk, 'short-id': p.sid || undefined };
  applyTransport(n, p);
  return n;
}

// ── hysteria2 ──
function parseHysteria2(s) {
  const m = /^(hysteria2|hy2):\/\/(?:([^@]*)@)?(\[[^\]]+\]|[^:/?#]+)(?::([\d,-]+))?\/?(\?[^#]*)?(#.*)?$/i.exec(s.trim());
  if (!m) throw new Error('无法解析 hysteria2 链接');
  const p = parseUri('x://h' + (m[5] || '')).params;
  const portSpec = m[4] || '443';
  const n = { name: m[6] ? pctDecode(m[6].slice(1)) : '', type: 'hysteria2', server: m[3].replace(/^\[|\]$/g, ''), password: pctDecode(m[2] || ''), udp: true };
  if (/^\d+$/.test(portSpec)) n.port = Number(portSpec);
  else { n.port = Number(portSpec.split(/[,-]/)[0]); n.ports = portSpec; }
  if (p.mport) n.ports = p.mport;
  applyTls(n, p);
  if (p.obfs && p.obfs !== 'none') { n.obfs = p.obfs; n['obfs-password'] = p['obfs-password'] || p.obfspassword || ''; }
  if (p.up) n.up = p.up;
  if (p.down) n.down = p.down;
  if (p.hopinterval || p['hop-interval']) n['hop-interval'] = num(p.hopinterval || p['hop-interval']);
  return n;
}

// ── hysteria（v1）──
function parseHysteria(s) {
  const u = parseUri(s);
  if (!u || !u.port) throw new Error('无法解析 hysteria 链接');
  const p = u.params;
  const n = { name: nameOf(u, ''), type: 'hysteria', server: u.host, port: u.port, udp: true };
  if (p.auth) n['auth-str'] = p.auth;
  if (p.protocol) n.protocol = p.protocol;
  if (p.upmbps || p.up) n.up = String(p.upmbps || p.up);
  if (p.downmbps || p.down) n.down = String(p.downmbps || p.down);
  if (p.obfs || p.obfsparam) n.obfs = p.obfsparam || p.obfs;
  if (p.mport) n.ports = p.mport;
  applyTls(n, p);
  return n;
}

// ── tuic ──
function parseTUIC(s) {
  const u = parseUri(s);
  if (!u || !u.port || !u.user) throw new Error('无法解析 tuic 链接');
  const p = u.params;
  const n = { name: nameOf(u, ''), type: 'tuic', server: u.host, port: u.port, udp: true };
  if (u.pass != null && isUuid(u.user)) { n.uuid = u.user; n.password = u.pass; } else n.token = u.user;
  if (p.congestion_control || p.congestion_controller) n['congestion-controller'] = p.congestion_control || p.congestion_controller;
  if (p.udp_relay_mode) n['udp-relay-mode'] = p.udp_relay_mode;
  if (truthy(p.disable_sni)) n['disable-sni'] = true;
  if (truthy(p.reduce_rtt)) n['reduce-rtt'] = true;
  applyTls(n, p);
  if (!n.alpn) n.alpn = ['h3'];
  return n;
}

// ── wireguard ──
function parseWireGuard(s) {
  const u = parseUri(s);
  if (!u || !u.port) throw new Error('无法解析 wireguard 链接');
  const p = u.params;
  const n = { name: nameOf(u, ''), type: 'wireguard', server: u.host, port: u.port, 'private-key': u.user || p.privatekey || p.secretkey, 'public-key': p.publickey || p.peer_public_key, udp: true };
  for (const a of list(p.address || p.ip || '') || []) {
    const addr = a.replace(/\/\d+$/, '');
    if (addr.includes(':')) n.ipv6 = addr; else n.ip = addr;
  }
  if (p.presharedkey || p['pre-shared-key']) n['pre-shared-key'] = p.presharedkey || p['pre-shared-key'];
  if (p.reserved) { const r = list(p.reserved).map(Number); n.reserved = r.length === 3 && r.every(x => !isNaN(x)) ? r : p.reserved; }
  if (p.mtu) n.mtu = num(p.mtu);
  return n;
}

// ── anytls ──
function parseAnyTLS(s) {
  const u = parseUri(s);
  if (!u || !u.port || u.userinfo == null) throw new Error('无法解析 anytls 链接');
  const n = { name: nameOf(u, ''), type: 'anytls', server: u.host, port: u.port, password: pctDecode(u.userinfo), udp: true };
  applyTls(n, u.params);
  return n;
}

// ── socks / http ──
function parseSocksHttp(s) {
  const u = parseUri(s);
  if (!u || !u.port) throw new Error('无法解析链接');
  const scheme = u.scheme;
  const n = { name: nameOf(u, ''), type: scheme.startsWith('socks') ? 'socks5' : 'http', server: u.host, port: u.port };
  let user = u.user, pass = u.pass;
  if (user != null && pass == null) {
    const d = decodeBase64(user);
    if (d && d.includes(':')) { const c = d.indexOf(':'); user = d.slice(0, c); pass = d.slice(c + 1); }
  }
  if (user) n.username = user;
  if (pass) n.password = pass;
  if (scheme === 'https' || scheme.endsWith('+tls') || truthy(u.params.tls)) { n.tls = true; applyTls(n, u.params); }
  if (n.type === 'socks5') n.udp = true;
  return n;
}

const SCHEMES = {
  ss: parseSS, ssr: parseSSR, vmess: parseVMess, vless: parseVLESS, trojan: parseTrojan,
  hysteria2: parseHysteria2, hy2: parseHysteria2, hysteria: parseHysteria, tuic: parseTUIC,
  wireguard: parseWireGuard, wg: parseWireGuard, anytls: parseAnyTLS,
  socks: parseSocksHttp, socks5: parseSocksHttp, socks5h: parseSocksHttp, 'socks5+tls': parseSocksHttp, http: parseSocksHttp, https: parseSocksHttp,
};

/** 解析一条节点链接；不是已知协议时返回 null，格式错误时抛出 Error。 */
export function parseUriNode(line) {
  const m = /^([a-zA-Z0-9+.-]+):\/\//.exec(String(line).trim());
  if (!m) return null;
  const fn = SCHEMES[m[1].toLowerCase()];
  if (!fn) return null;
  return fn(String(line).trim());
}
