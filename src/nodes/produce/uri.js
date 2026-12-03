/**
 * 节点 → 协议链接（通用订阅）。与 parse/uri.js 互逆：解析生成的链接应得到等价节点。
 * 无标准链接格式的协议（snell、ssh、trusttunnel）返回 {skip: 原因}。
 */
import { encodeBase64 } from '../../util/base64.js';
import { buildQuery, hostPort, pctEncode } from '../../util/uri.js';

const SS_2022 = /^2022-blake3-/;

function tlsPairs(n, sniKey = 'sni') {
  return [
    [sniKey, n.sni || n.servername],
    ['alpn', n.alpn && n.alpn.join(',')],
    ['fp', n['client-fingerprint']],
    ['allowInsecure', n['skip-cert-verify'] ? '1' : undefined],
  ];
}

function transportPairs(n) {
  const net = n.network;
  if (!net) return [['type', 'tcp']];
  if (net === 'ws') {
    const o = n['ws-opts'] || {};
    const host = o.headers && (o.headers.Host || o.headers.host);
    return [['type', o['v2ray-http-upgrade'] ? 'httpupgrade' : 'ws'], ['host', host], ['path', o.path]];
  }
  if (net === 'grpc') return [['type', 'grpc'], ['serviceName', (n['grpc-opts'] || {})['grpc-service-name']]];
  if (net === 'h2') { const o = n['h2-opts'] || {}; return [['type', 'http'], ['host', o.host && o.host.join(',')], ['path', o.path]]; }
  if (net === 'http') {
    const o = n['http-opts'] || {};
    const host = o.headers && (o.headers.Host || o.headers.host);
    return [['type', 'tcp'], ['headerType', 'http'], ['host', Array.isArray(host) ? host.join(',') : host], ['path', o.path && [].concat(o.path).join(',')]];
  }
  if (net === 'xhttp') { const o = n['xhttp-opts'] || {}; return [['type', 'xhttp'], ['host', o.host], ['path', o.path], ['mode', o.mode]]; }
  return [['type', net]];
}

const tag = n => '#' + pctEncode(n.name);

function ssUri(n) {
  const cred = SS_2022.test(n.cipher) ? pctEncode(n.cipher) + ':' + pctEncode(n.password) : encodeBase64(n.cipher + ':' + n.password, true);
  let plugin;
  const o = n['plugin-opts'] || {};
  if (n.plugin === 'obfs') plugin = ['obfs-local', 'obfs=' + (o.mode || 'http'), o.host && 'obfs-host=' + o.host].filter(Boolean).join(';');
  else if (n.plugin === 'v2ray-plugin') plugin = ['v2ray-plugin', 'mode=' + (o.mode || 'websocket'), o.tls && 'tls', o.host && 'host=' + o.host, o.path && 'path=' + o.path, o.mux && 'mux=true'].filter(Boolean).join(';');
  else if (n.plugin === 'shadow-tls') plugin = ['shadow-tls', 'host=' + o.host, 'password=' + o.password, 'version=' + (o.version || 3)].join(';');
  else if (n.plugin) return { skip: 'ss 插件 ' + n.plugin + ' 无通用链接写法' };
  return { uri: 'ss://' + cred + '@' + hostPort(n.server, n.port) + buildQuery([['plugin', plugin], ['udp-over-tcp', n['udp-over-tcp'] ? '1' : undefined]]) + tag(n) };
}

function ssrUri(n) {
  const b = s => encodeBase64(s, true);
  const q = [['obfsparam', n['obfs-param'] && b(n['obfs-param'])], ['protoparam', n['protocol-param'] && b(n['protocol-param'])], ['remarks', b(n.name)]]
    .filter(x => x[1]).map(x => x.join('=')).join('&');
  const main = [n.server, n.port, n.protocol, n.cipher, n.obfs, b(n.password)].join(':') + '/?' + q;
  return { uri: 'ssr://' + b(main) };
}

function vmessUri(n) {
  const t = Object.fromEntries(transportPairs(n));
  const j = {
    v: '2', ps: n.name, add: n.server, port: String(n.port), id: n.uuid, aid: String(n.alterId || 0), scy: n.cipher || 'auto',
    net: t.type === 'tcp' ? 'tcp' : t.type === 'http' ? 'h2' : t.type, type: t.headerType || 'none', host: t.host || '',
    path: t.type === 'grpc' ? t.serviceName || '' : t.path || '', tls: n.tls ? 'tls' : '',
    sni: n.servername || n.sni || '', alpn: n.alpn ? n.alpn.join(',') : '', fp: n['client-fingerprint'] || '',
  };
  if (n['skip-cert-verify']) j.allowInsecure = true;
  return { uri: 'vmess://' + encodeBase64(JSON.stringify(j)) };
}

function vlessUri(n) {
  const r = n['reality-opts'];
  const pairs = [['encryption', n.encryption || 'none'], ['security', r ? 'reality' : n.tls ? 'tls' : 'none'], ['flow', n.flow]];
  if (n.tls) pairs.push(...tlsPairs(n));
  if (r) pairs.push(['pbk', r['public-key']], ['sid', r['short-id']]);
  pairs.push(...transportPairs(n));
  return { uri: 'vless://' + n.uuid + '@' + hostPort(n.server, n.port) + buildQuery(pairs) + tag(n) };
}

function trojanUri(n) {
  const r = n['reality-opts'];
  const pairs = [...tlsPairs(n)];
  if (r) pairs.push(['security', 'reality'], ['pbk', r['public-key']], ['sid', r['short-id']]);
  pairs.push(...transportPairs(n).filter(([k, v]) => !(k === 'type' && v === 'tcp')));
  return { uri: 'trojan://' + pctEncode(n.password) + '@' + hostPort(n.server, n.port) + buildQuery(pairs) + tag(n) };
}

function hysteria2Uri(n) {
  const pairs = [...tlsPairs(n).map(([k, v]) => [k === 'allowInsecure' ? 'insecure' : k, v])];
  if (n.obfs) pairs.push(['obfs', n.obfs], ['obfs-password', n['obfs-password']]);
  if (n.fingerprint) pairs.push(['pinSHA256', n.fingerprint]);
  if (n.ports) pairs.push(['mport', n.ports]);
  pairs.push(['up', n.up], ['down', n.down]);
  return { uri: 'hysteria2://' + (n.password ? pctEncode(n.password) + '@' : '') + hostPort(n.server, n.port) + '/' + buildQuery(pairs) + tag(n) };
}

function hysteriaUri(n) {
  const pairs = [['protocol', n.protocol], ['auth', n['auth-str']], ['peer', n.sni], ['insecure', n['skip-cert-verify'] ? '1' : undefined],
    ['upmbps', n.up], ['downmbps', n.down], ['alpn', n.alpn && n.alpn.join(',')], ['obfsParam', n.obfs], ['mport', n.ports]];
  return { uri: 'hysteria://' + hostPort(n.server, n.port) + buildQuery(pairs) + tag(n) };
}

function tuicUri(n) {
  const auth = n.uuid ? n.uuid + ':' + pctEncode(n.password) : pctEncode(n.token);
  const pairs = [['congestion_control', n['congestion-controller']], ['udp_relay_mode', n['udp-relay-mode']], ['alpn', n.alpn && n.alpn.join(',')],
    ['sni', n.sni], ['allow_insecure', n['skip-cert-verify'] ? '1' : undefined], ['disable_sni', n['disable-sni'] ? '1' : undefined], ['reduce_rtt', n['reduce-rtt'] ? '1' : undefined]];
  return { uri: 'tuic://' + auth + '@' + hostPort(n.server, n.port) + buildQuery(pairs) + tag(n) };
}

function wireguardUri(n) {
  const addr = [n.ip && n.ip + '/32', n.ipv6 && n.ipv6 + '/128'].filter(Boolean).join(',');
  const pairs = [['publickey', n['public-key']], ['address', addr], ['presharedkey', n['pre-shared-key']],
    ['reserved', Array.isArray(n.reserved) ? n.reserved.join(',') : n.reserved], ['mtu', n.mtu]];
  return { uri: 'wireguard://' + pctEncode(n['private-key']) + '@' + hostPort(n.server, n.port) + buildQuery(pairs) + tag(n) };
}

function anytlsUri(n) {
  return { uri: 'anytls://' + pctEncode(n.password) + '@' + hostPort(n.server, n.port) + buildQuery(tlsPairs(n).map(([k, v]) => [k === 'allowInsecure' ? 'insecure' : k, v])) + tag(n) };
}

function socksHttpUri(n) {
  const scheme = n.type === 'socks5' ? (n.tls ? 'socks5+tls' : 'socks5') : n.tls ? 'https' : 'http';
  const auth = n.username ? pctEncode(n.username) + (n.password ? ':' + pctEncode(n.password) : '') + '@' : '';
  return { uri: scheme + '://' + auth + hostPort(n.server, n.port) + (n.tls ? buildQuery(tlsPairs(n)) : '') + tag(n) };
}

const PRODUCERS = {
  ss: ssUri, ssr: ssrUri, vmess: vmessUri, vless: vlessUri, trojan: trojanUri, hysteria2: hysteria2Uri, hysteria: hysteriaUri,
  tuic: tuicUri, wireguard: wireguardUri, anytls: anytlsUri, socks5: socksHttpUri, http: socksHttpUri,
};

/** 单个节点 → {uri} 或 {skip}。 */
export function nodeToUri(n) {
  const fn = PRODUCERS[n.type];
  return fn ? fn(n) : { skip: n.type + ' 没有通用的分享链接格式' };
}

/** 节点列表 → 通用订阅（Base64 编码的链接列表）。返回 {text, skipped}。 */
export function produceUriList(nodes) {
  const lines = [], skipped = [];
  for (const n of nodes) {
    const r = nodeToUri(n);
    if (r.uri) lines.push(r.uri); else skipped.push({ name: n.name, reason: r.skip });
  }
  return { text: encodeBase64(lines.join('\n')), skipped };
}
