/**
 * Quantumult X 节点写法：「协议=服务器:端口, 键=值, …, tag=名称」。
 */
import { splitTop, unq } from '../../util/text.js';
import { toBool } from '../model.js';

const QUANTUMULT_X_TYPES = new Set(['shadowsocks', 'vmess', 'vless', 'trojan', 'http', 'socks5', 'hysteria2', 'anytls']);

export function isQuantumultXLine(line) {
  const m = /^\s*([a-z0-9]+)\s*=\s*([^,]+?):(\d+)\s*(,|$)/i.exec(line);
  return !!m && QUANTUMULT_X_TYPES.has(m[1].toLowerCase()) && /tag\s*=/.test(line);
}

export function parseQuantumultXLine(line) {
  const parts = splitTop(line);
  const first = /^\s*([a-z0-9]+)\s*=\s*(.+):(\d+)\s*$/i.exec(parts[0]);
  if (!first) throw new Error('无法解析的 Quantumult X 节点行');
  const type = first[1].toLowerCase();
  const o = {};
  for (const x of parts.slice(1)) { const e = x.indexOf('='); if (e > 0) o[x.slice(0, e).trim().toLowerCase()] = unq(x.slice(e + 1)); }
  const n = { name: o.tag || '', server: first[2].replace(/^\[|\]$/g, ''), port: Number(first[3]) };
  if (toBool(o['fast-open'])) n.tfo = true;
  if (o['udp-relay'] !== undefined) n.udp = toBool(o['udp-relay']);
  const obfs = String(o.obfs || '').toLowerCase();
  const tlsOn = obfs === 'over-tls' || obfs === 'wss' || toBool(o['over-tls']);
  // TLS 参数；withFlag 用于 TLS 可选的协议（vmess、vless、http、socks5），trojan 等协议本身基于 TLS，不写 tls 字段
  const applyTls = (sniKey, withFlag) => {
    if (withFlag) n.tls = true;
    if (o['tls-host'] || o['obfs-host']) n[sniKey] = o['tls-host'] || o['obfs-host'];
    if (toBool(o['tls-verification']) === false) n['skip-cert-verify'] = true;
    if (o['tls-alpn']) n.alpn = o['tls-alpn'].split(',').map(s => s.trim());
  };
  const applyWs = () => {
    if (obfs === 'ws' || obfs === 'wss') { n.network = 'ws'; n['ws-opts'] = { path: o['obfs-uri'] || '/', headers: o['obfs-host'] ? { Host: o['obfs-host'] } : undefined }; }
    else if (obfs === 'http') { n.network = 'http'; n['http-opts'] = { path: [o['obfs-uri'] || '/'], headers: o['obfs-host'] ? { Host: [o['obfs-host']] } : undefined }; }
  };
  switch (type) {
    case 'shadowsocks':
      if (o['ssr-protocol']) return { ...n, type: 'ssr', cipher: o.method, password: o.password, protocol: o['ssr-protocol'], 'protocol-param': o['ssr-protocol-param'], obfs: o.obfs || 'plain', 'obfs-param': o['obfs-host'] };
      Object.assign(n, { type: 'ss', cipher: o.method, password: o.password });
      if (obfs === 'http' || obfs === 'tls') { n.plugin = 'obfs'; n['plugin-opts'] = { mode: obfs, host: o['obfs-host'] }; }
      else if (obfs === 'ws' || obfs === 'wss') { n.plugin = 'v2ray-plugin'; n['plugin-opts'] = { mode: 'websocket', tls: obfs === 'wss' || undefined, host: o['obfs-host'], path: o['obfs-uri'] }; }
      return n;
    case 'vmess':
      Object.assign(n, { type: 'vmess', cipher: o.method || 'auto', uuid: o.password, alterId: toBool(o.aead) === false ? 1 : 0 });
      if (tlsOn) applyTls('servername', true);
      applyWs();
      return n;
    case 'vless':
      Object.assign(n, { type: 'vless', uuid: o.password });
      if (o['vless-flow']) n.flow = o['vless-flow'];
      if (tlsOn || o['reality-base64-pubkey']) applyTls('servername', true);
      if (o['reality-base64-pubkey']) n['reality-opts'] = { 'public-key': o['reality-base64-pubkey'], 'short-id': o['reality-hex-shortid'] };
      applyWs();
      return n;
    case 'trojan':
      Object.assign(n, { type: 'trojan', password: o.password });
      applyTls('sni');
      applyWs();
      return n;
    case 'hysteria2':
      Object.assign(n, { type: 'hysteria2', password: o.password });
      applyTls('sni');
      return n;
    case 'anytls':
      Object.assign(n, { type: 'anytls', password: o.password });
      applyTls('sni');
      return n;
    case 'http': case 'socks5':
      Object.assign(n, { type, username: o.username, password: o.password });
      if (toBool(o['over-tls'])) applyTls('sni', true);
      return n;
    default:
      throw new Error('不支持的 Quantumult X 节点类型 ' + type);
  }
}
