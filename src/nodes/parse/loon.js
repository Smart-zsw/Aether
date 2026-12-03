/**
 * Loon 节点写法：「名称 = 类型, 服务器, 端口, 位置参数…, 键=值…」。
 * 类型名与 Surge 部分重叠（vmess、trojan、http、socks5），以位置参数是否为“键=值”区分。
 */
import { splitTop, unq } from '../../util/text.js';
import { toBool } from '../model.js';

const LOON_ONLY = new Set(['shadowsocks', 'shadowsocksr']);
/** 只在 Loon 写法中出现的参数名（Surge 对应写作 udp-relay、sni、tfo、server-cert-fingerprint-sha256 等）。 */
const LOON_KEYS = new Set(['udp', 'tls-name', 'fast-open', 'transport', 'over-tls', 'obfs-name', 'tls-cert-sha256', 'tls-pubkey-sha256']);
const POSITIONAL_SECRET = new Set(['vmess', 'vless', 'trojan', 'hysteria2', 'anytls']);

/** 判断一行是否为 Loon 写法。 */
export function isLoonLine(line) {
  const e = line.indexOf('=');
  if (e <= 0) return false;
  const parts = splitTop(line.slice(e + 1));
  const type = String(parts[0] || '').toLowerCase();
  if (LOON_ONLY.has(type)) return true;
  if (parts.slice(3).some(x => { const i = x.indexOf('='); return i > 0 && LOON_KEYS.has(x.slice(0, i).trim().toLowerCase()); })) return true;
  if (type === 'vless' && parts[0] === 'VLESS') return true;
  return POSITIONAL_SECRET.has(type) && parts.length > 3 && !/^[\w-]+\s*=/.test(parts[3]);
}

function kvs(parts) {
  const o = {};
  for (const x of parts) { const e = x.indexOf('='); if (e > 0) o[x.slice(0, e).trim().toLowerCase()] = unq(x.slice(e + 1)); }
  return o;
}

function tls(n, o, sniKey = 'sni') {
  if (o['tls-name'] || o.sni) n[sniKey] = o['tls-name'] || o.sni;
  if (toBool(o['skip-cert-verify'])) n['skip-cert-verify'] = true;
  if (o.alpn) n.alpn = o.alpn.split(',').map(s => s.trim());
  if (o['tls-cert-sha256']) n.fingerprint = o['tls-cert-sha256'].replace(/:/g, '').toLowerCase();
}

function transport(n, o) {
  const t = String(o.transport || 'tcp').toLowerCase();
  if (t === 'ws') { n.network = 'ws'; n['ws-opts'] = { path: o.path || '/', headers: o.host ? { Host: o.host } : undefined }; }
  else if (t === 'http') { n.network = 'http'; n['http-opts'] = { path: [o.path || '/'], headers: o.host ? { Host: [o.host] } : undefined }; }
  else if (t === 'grpc') { n.network = 'grpc'; n['grpc-opts'] = { 'grpc-service-name': o['grpc-service-name'] || o.path || '' }; }
  else if (t !== 'tcp') throw new Error('不支持的 Loon 传输方式 ' + t);
}

export function parseLoonLine(line) {
  const e = line.indexOf('=');
  const name = unq(line.slice(0, e));
  const parts = splitTop(line.slice(e + 1));
  const type = String(parts[0]).toLowerCase();
  const server = unq(parts[1]), port = Number(parts[2]);
  const pos = parts.slice(3).filter(x => !/^[\w-]+\s*=/.test(x)).map(unq);
  const o = kvs(parts.slice(3));
  const base = { name, server, port };
  if (toBool(o['fast-open'])) base.tfo = true;
  if (o.udp !== undefined) base.udp = toBool(o.udp);
  switch (type) {
    case 'shadowsocks': {
      const n = { ...base, type: 'ss', cipher: pos[0], password: pos[1] };
      if (o['obfs-name']) n.plugin = 'obfs', n['plugin-opts'] = { mode: o['obfs-name'], host: o['obfs-host'] };
      return n;
    }
    case 'shadowsocksr':
      return { ...base, type: 'ssr', cipher: pos[0], password: pos[1], protocol: o.protocol, 'protocol-param': o['protocol-param'], obfs: o.obfs, 'obfs-param': o['obfs-param'] };
    case 'vmess': {
      const n = { ...base, type: 'vmess', cipher: pos[0], uuid: pos[1], alterId: Number(o.alterid || 0) };
      if (toBool(o['over-tls'])) { n.tls = true; tls(n, o, 'servername'); }
      transport(n, o);
      return n;
    }
    case 'vless': {
      const n = { ...base, type: 'vless', uuid: pos[0] };
      if (o.flow) n.flow = o.flow;
      if (toBool(o['over-tls']) || o['public-key']) { n.tls = true; tls(n, o, 'servername'); }
      if (o['public-key']) n['reality-opts'] = { 'public-key': o['public-key'], 'short-id': o['short-id'] };
      transport(n, o);
      return n;
    }
    case 'trojan': {
      const n = { ...base, type: 'trojan', password: pos[0] };
      tls(n, o);
      transport(n, o);
      return n;
    }
    case 'hysteria2': {
      const n = { ...base, type: 'hysteria2', password: pos[0] || o.password };
      tls(n, o);
      if (o['salamander-password']) { n.obfs = 'salamander'; n['obfs-password'] = o['salamander-password']; }
      if (o['download-bandwidth']) n.down = o['download-bandwidth'];
      return n;
    }
    case 'anytls': {
      const n = { ...base, type: 'anytls', password: pos[0] || o.password };
      tls(n, o);
      return n;
    }
    case 'http': case 'https': case 'socks5': {
      const n = { ...base, type: type === 'socks5' ? 'socks5' : 'http', username: pos[0], password: pos[1] };
      if (type === 'https' || toBool(o['over-tls'])) { n.tls = true; tls(n, o); }
      return n;
    }
    default:
      throw new Error('不支持的 Loon 节点类型 ' + parts[0]);
  }
}
