/**
 * sing-box 配置（JSON）：读取 outbounds 与 endpoints 中的代理出站。
 * 支持 shadowsocks（含经 shadowtls 出站的链式写法）、vmess、vless、trojan、hysteria、hysteria2、tuic、
 * wireguard（旧版 outbound 与新版 endpoint）、anytls、socks、http、ssh。
 */

const SKIP_TYPES = new Set(['direct', 'block', 'dns', 'selector', 'urltest', 'shadowtls']);

/** sing-box 的时长（如 "30s"、"1m"、"1h30m"，纯数字按秒）换算为秒。 */
function seconds(v) {
  if (typeof v === 'number') return v > 0 ? v : undefined;
  let total = 0, any = false;
  String(v).replace(/(\d+(?:\.\d+)?)(ms|h|m|s)?/g, (x, num, unit) => { any = true; total += Number(num) * ({ h: 3600, m: 60, s: 1, ms: 0.001 }[unit] || 1); return x; });
  return any && total >= 1 ? Math.round(total) : undefined;
}

/** sing-box 的 ECH 配置是 PEM（多行、带 BEGIN/END 头尾），取出中间的 Base64。 */
function pemBody(pem) {
  return String(pem).split(/\r?\n/).filter(l => l.trim() && !/^-----/.test(l.trim())).map(l => l.trim()).join('');
}

function applyTls(n, t, sniKey = 'sni') {
  if (!t || !t.enabled) return;
  n.tls = true;
  if (t.server_name) n[sniKey] = t.server_name;
  if (t.insecure) n['skip-cert-verify'] = true;
  if (t.alpn) n.alpn = [].concat(t.alpn);
  if (t.utls && t.utls.enabled && t.utls.fingerprint) n['client-fingerprint'] = t.utls.fingerprint;
  if (t.reality && t.reality.enabled) n['reality-opts'] = { 'public-key': t.reality.public_key, 'short-id': t.reality.short_id };
  if (t.ech && t.ech.enabled && t.ech.config) n['ech-opts'] = { enable: true, config: pemBody([].concat(t.ech.config).join('\n')) };
}

function applyTransport(n, tr) {
  if (!tr || !tr.type) return;
  const headers = tr.headers || {};
  const host = headers.Host || headers.host;
  switch (tr.type) {
    case 'ws': n.network = 'ws'; n['ws-opts'] = { path: tr.path || '/', headers: host ? { Host: [].concat(host)[0] } : undefined, 'max-early-data': tr.max_early_data, 'early-data-header-name': tr.early_data_header_name }; break;
    case 'httpupgrade': n.network = 'ws'; n['ws-opts'] = { path: tr.path || '/', headers: tr.host ? { Host: tr.host } : undefined, 'v2ray-http-upgrade': true }; break;
    case 'grpc': n.network = 'grpc'; n['grpc-opts'] = { 'grpc-service-name': tr.service_name || '' }; break;
    case 'http': n.network = 'h2'; n['h2-opts'] = { host: tr.host ? [].concat(tr.host) : undefined, path: tr.path || '/' }; break;
    default: throw new Error('不支持的 sing-box 传输方式 ' + tr.type);
  }
}

function serverPorts(list) {
  return [].concat(list || []).map(s => String(s).replace(':', '-')).join(',');
}

export function isSingBoxJson(text) {
  const t = text.trim();
  return t.startsWith('{') && /"(outbounds|endpoints)"\s*:/.test(t);
}

/** 返回 {items: [节点对象或 {error}]}。 */
export function parseSingBox(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error('JSON 格式无效：' + e.message); }
  const outbounds = [].concat(doc.outbounds || [], doc.endpoints || []);
  const byTag = Object.fromEntries(outbounds.filter(o => o && o.tag).map(o => [o.tag, o]));
  const items = [];
  for (const o of outbounds) {
    if (!o || SKIP_TYPES.has(o.type)) continue;
    try { items.push(convert(o, byTag)); } catch (e) { items.push({ error: e.message, name: o.tag }); }
  }
  return { items };
}

function convert(o, byTag) {
  const n = { name: o.tag || '', server: o.server, port: o.server_port };
  switch (o.type) {
    case 'shadowsocks': {
      Object.assign(n, { type: 'ss', cipher: o.method, password: o.password, udp: o.network !== 'tcp' });
      if (o.plugin) {
        const opts = Object.fromEntries(String(o.plugin_opts || '').split(';').filter(Boolean).map(kv => { const e = kv.indexOf('='); return e >= 0 ? [kv.slice(0, e), kv.slice(e + 1)] : [kv, 'true']; }));
        if (o.plugin === 'obfs-local') { n.plugin = 'obfs'; n['plugin-opts'] = { mode: opts.obfs || 'http', host: opts['obfs-host'] }; }
        else if (o.plugin === 'v2ray-plugin') { n.plugin = 'v2ray-plugin'; n['plugin-opts'] = { mode: 'websocket', tls: opts.tls === 'true' || undefined, host: opts.host, path: opts.path }; }
        else throw new Error('不支持的 ss 插件 ' + o.plugin);
      }
      if (o.udp_over_tcp) n['udp-over-tcp'] = true;
      const st = o.detour && byTag[o.detour];
      if (st && st.type === 'shadowtls') {
        Object.assign(n, { server: st.server, port: st.server_port });
        n.plugin = 'shadow-tls';
        n['plugin-opts'] = { host: st.tls && st.tls.server_name, password: st.password, version: st.version || 3 };
      }
      return n;
    }
    case 'vmess':
      Object.assign(n, { type: 'vmess', uuid: o.uuid, alterId: o.alter_id || 0, cipher: o.security || 'auto', udp: true });
      applyTls(n, o.tls, 'servername'); applyTransport(n, o.transport);
      return n;
    case 'vless':
      Object.assign(n, { type: 'vless', uuid: o.uuid, flow: o.flow || undefined, udp: true });
      applyTls(n, o.tls, 'servername'); applyTransport(n, o.transport);
      return n;
    case 'trojan':
      Object.assign(n, { type: 'trojan', password: o.password, udp: true });
      applyTls(n, o.tls); applyTransport(n, o.transport);
      return n;
    case 'hysteria':
      Object.assign(n, { type: 'hysteria', 'auth-str': o.auth_str, up: o.up_mbps && String(o.up_mbps), down: o.down_mbps && String(o.down_mbps), obfs: o.obfs, udp: true });
      applyTls(n, o.tls);
      return n;
    case 'hysteria2':
      Object.assign(n, { type: 'hysteria2', password: o.password, udp: true, up: o.up_mbps && String(o.up_mbps), down: o.down_mbps && String(o.down_mbps) });
      if (o.server_ports && o.server_ports.length) n.ports = serverPorts(o.server_ports);
      if (o.hop_interval) n['hop-interval'] = seconds(o.hop_interval);
      if (o.obfs && o.obfs.type) { n.obfs = o.obfs.type; n['obfs-password'] = o.obfs.password; }
      applyTls(n, o.tls);
      return n;
    case 'tuic':
      Object.assign(n, { type: 'tuic', uuid: o.uuid, password: o.password, 'congestion-controller': o.congestion_control, 'udp-relay-mode': o.udp_relay_mode, udp: true });
      applyTls(n, o.tls);
      return n;
    case 'anytls':
      Object.assign(n, { type: 'anytls', password: o.password, udp: true });
      applyTls(n, o.tls);
      return n;
    case 'wireguard': {
      const peer = (o.peers && o.peers[0]) || o;
      Object.assign(n, {
        type: 'wireguard', server: peer.address || o.server, port: peer.port || o.server_port, 'private-key': o.private_key,
        'public-key': peer.public_key || o.peer_public_key, 'pre-shared-key': peer.pre_shared_key || o.pre_shared_key,
        reserved: peer.reserved || o.reserved, mtu: o.mtu, udp: true,
      });
      for (const a of [].concat(o.address || o.local_address || [])) { const ip = String(a).replace(/\/\d+$/, ''); if (ip.includes(':')) n.ipv6 = ip; else n.ip = ip; }
      return n;
    }
    case 'socks':
      return Object.assign(n, { type: 'socks5', username: o.username, password: o.password, udp: true });
    case 'http': {
      Object.assign(n, { type: 'http', username: o.username, password: o.password });
      applyTls(n, o.tls);
      return n;
    }
    case 'ssh':
      return Object.assign(n, { type: 'ssh', username: o.user, password: o.password, 'private-key': o.private_key ? [].concat(o.private_key).join('\n') : undefined });
    default:
      throw new Error('不支持的 sing-box 出站类型 ' + o.type);
  }
}
