/**
 * 节点 → Quantumult X 节点行（「协议=服务器:端口, 参数=值, …」，名称 tag=… 由调用方在末尾补上）。依据 Quantumult X 1.9.0。
 * Quantumult X 的参数以逗号分隔且没有引号写法，值里含逗号的节点无法表示。
 */
import { REASON } from '../../targets/reason.js';

const SS_CIPHERS = new Set(['none', 'rc4-md5', 'rc4-md5-6', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-ctr', 'aes-192-ctr',
  'aes-256-ctr', 'bf-cfb', 'cast5-cfb', 'des-cfb', 'rc2-cfb', 'salsa20', 'chacha20', 'chacha20-ietf', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm']);
const VMESS_CIPHER = { auto: 'chacha20-poly1305', 'chacha20-poly1305': 'chacha20-poly1305', 'aes-128-gcm': 'aes-128-gcm', none: 'none' };

/** ALPN 列表 → Quantumult X 的 tls-alpn（ALPN 扩展内容的十六进制：每个协议名前加 1 字节长度）。 */
function alpnHex(list) {
  let out = '';
  for (const p of list) {
    const b = unescape(encodeURIComponent(p));
    if (!b.length || b.length > 255) return null;
    out += b.length.toString(16).padStart(2, '0');
    for (const c of b) out += c.charCodeAt(0).toString(16).padStart(2, '0');
  }
  return out;
}

/** 节点 → {out, approx, needs（用到的分级特性的键，见 features.js）} 或 {skip}。 */
export function nodeToQuantumultX(n) {
  const approx = [], needs = [];
  const kv = [];
  let bad = false;
  const add = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    if (/[,\r\n]/.test(String(v))) bad = true; else kv.push(k + '=' + v);
  };
  const verify = () => add('tls-verification', n['skip-cert-verify'] ? 'false' : 'true');
  const tlsExtra = () => {
    if (n.fingerprint) add('tls-cert-sha256', n.fingerprint);
    if (n.alpn && n.alpn.length) { const h = alpnHex(n.alpn); if (h) add('tls-alpn', h); }
    if (n['reality-opts']) {
      add('reality-base64-pubkey', n['reality-opts']['public-key']); add('reality-hex-shortid', n['reality-opts']['short-id'] || '');
      if (n['reality-opts']['mldsa65-verify']) approx.push(REASON.mldsa65);
    }
    if (n['ech-opts']) approx.push(REASON.ech);
  };
  // vmess / vless / ss(v2ray-plugin) 的传输与 TLS：obfs=ws|wss|over-tls|http，SNI 与 WebSocket Host 共用 obfs-host
  const v2Obfs = () => {
    const net = n.network || 'tcp';
    const sni = n.servername || n.sni;
    if (net === 'ws') {
      const o = n['ws-opts'] || {};
      if (o['v2ray-http-upgrade']) return REASON.httpUpgrade;
      const host = o.headers && (o.headers.Host || o.headers.host);
      if (n.tls && host && sni && host !== sni) approx.push('SNI 与 WebSocket Host 不同，只能写一个，使用 Host');
      if (o.headers && Object.keys(o.headers).some(k => k.toLowerCase() !== 'host')) approx.push(REASON.wsHostOnly);
      add('obfs', n.tls ? 'wss' : 'ws'); add('obfs-host', host || sni); add('obfs-uri', o.path || '/');
    } else if (net === 'http') {
      if (n.tls) return '不支持 HTTP 伪装加 TLS';
      const o = n['http-opts'] || {};
      const h = o.headers && (o.headers.Host || o.headers.host);
      add('obfs', 'http'); add('obfs-host', h && [].concat(h)[0]); add('obfs-uri', [].concat(o.path || '/')[0]);
    } else if (net === 'tcp') {
      if (n.tls || n['reality-opts']) { add('obfs', 'over-tls'); add('obfs-host', sni); }
    } else return '不支持 ' + net + ' 传输';
    if (n.tls || n['reality-opts']) { verify(); tlsExtra(); }
    return null;
  };
  const tlsOver = () => { add('over-tls', 'true'); add('tls-host', n.sni); verify(); tlsExtra(); };
  const hp = (n.server.includes(':') ? '[' + n.server + ']' : n.server) + ':' + n.port;
  let head, err = null;
  switch (n.type) {
    case 'ss': {
      if (!SS_CIPHERS.has(n.cipher)) return { skip: REASON.cipher(n.cipher) };
      head = 'shadowsocks=' + hp;
      add('method', n.cipher); add('password', n.password);
      const o = n['plugin-opts'] || {};
      if (n.plugin === 'obfs') { add('obfs', o.mode || 'http'); add('obfs-host', o.host); if ((o.mode || 'http') === 'http') add('obfs-uri', o.path); }
      else if (n.plugin === 'v2ray-plugin') {
        if (o.mode && o.mode !== 'websocket') return { skip: REASON.v2rayPluginWsOnly };
        add('obfs', o.tls ? 'wss' : 'ws'); add('obfs-host', o.host); add('obfs-uri', o.path || '/');
      } else if (n.plugin) return { skip: REASON.ssPlugin(n.plugin) };
      if (n['udp-over-tcp']) add('udp-over-tcp', Number(n['udp-over-tcp-version']) === 1 ? 'sp.v1' : 'sp.v2');
      break;
    }
    case 'vmess': {
      const m = VMESS_CIPHER[n.cipher || 'auto'];
      if (!m) return { skip: REASON.vmessCipher(n.cipher) };
      head = 'vmess=' + hp;
      add('method', m); add('password', n.uuid);
      err = v2Obfs();
      if (n.alterId) add('aead', 'false');
      break;
    }
    case 'vless':
      if (n.encryption && n.encryption !== 'none') return { skip: '不支持 VLESS Encryption' };
      if (n.flow && !/^xtls-rprx-vision/.test(n.flow)) return { skip: '不支持流控 ' + n.flow };
      head = 'vless=' + hp;
      add('method', 'none'); add('password', n.uuid);
      err = v2Obfs();
      if (n.flow) add('vless-flow', 'xtls-rprx-vision');
      break;
    case 'trojan': {
      head = 'trojan=' + hp;
      add('password', n.password);
      const net = n.network || 'tcp';
      if (net === 'ws') {
        const o = n['ws-opts'] || {};
        if (o['v2ray-http-upgrade']) return { skip: REASON.httpUpgrade };
        const host = o.headers && (o.headers.Host || o.headers.host);
        add('obfs', 'wss'); add('obfs-host', host || n.sni); add('obfs-uri', o.path || '/'); verify(); tlsExtra();
      } else if (net === 'tcp') tlsOver();
      else return { skip: 'Trojan 不支持 ' + net + ' 传输' };
      break;
    }
    case 'http': case 'socks5':
      head = n.type + '=' + hp;
      add('username', n.username); add('password', n.password);
      if (n.tls) tlsOver();
      if (n.headers) approx.push(REASON.httpHeaders);
      break;
    case 'hysteria2':
      head = 'hysteria2=' + hp;
      needs.push('hysteria2');
      add('password', n.password);
      add('tls-host', n.sni); verify(); tlsExtra();
      if (n.obfs === 'gecko') add('gecko-password', n['obfs-password']);
      else if (n.obfs) add('salamander-password', n['obfs-password']);
      if (n.ports) { add('port-hopping', n.ports); add('port-hopping-interval', n['hop-interval']); }
      if (n.down) { const m = /^\s*(\d+)/.exec(String(n.down)); if (m) add('download-bandwidth', m[1]); }
      break;
    case 'anytls':
      head = 'anytls=' + hp;
      add('password', n.password);
      tlsOver();
      break;
    default:
      return { skip: REASON.unsupportedNode(n.type) };
  }
  if (err) return { skip: err };
  if (n.tfo) add('fast-open', 'true');
  add('udp-relay', n.udp || n.type === 'hysteria2' || n.type === 'anytls' ? 'true' : 'false');
  if (bad) return { skip: '密码或参数中含有逗号或换行，无法表示' };
  return { out: [head].concat(kv).join(', '), approx, needs };
}
