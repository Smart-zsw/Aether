/**
 * 节点 → Stash 配置的 proxies 条目。写法与 Clash 大体相同，差别按 Stash 文档处理：
 * hysteria2 等协议的字段改名，去掉 Stash 没有的字段。依据 Stash 5.0 正式版。
 */
import { mbps, ss2022KeyIssue } from '../model.js';
import { REASON } from '../../targets/reason.js';

const SS_CIPHERS = new Set(['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-ctr', 'aes-192-ctr',
  'aes-256-ctr', 'rc4-md5', 'chacha20', 'chacha20-ietf', 'xchacha20', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm']);
/** Stash 没有、生成时去掉的节点字段（surge-client-fingerprint 只用于生成 Surge 写法，见 model.js）。 */
const DROP = ['tfo', 'mptcp', 'ip-version', 'name-cert-verify', 'disable-sni', 'smux', 'routing-mark', 'interface-name', 'surge-client-fingerprint'];

/** 节点 → {out, approx} 或 {skip}。 */
export function nodeToStash(node) {
  const o = JSON.parse(JSON.stringify(node));
  const approx = [];
  const ws = o['ws-opts'] || {};
  if (ws['v2ray-http-upgrade']) return { skip: REASON.httpUpgrade };
  if (o['shadow-tls-opts']) return { skip: '只支持 Shadowsocks 使用 Shadow TLS' };
  const speeds = () => {
    for (const [a, b] of [['up', 'up-speed'], ['down', 'down-speed']]) { if (o[a] !== undefined) { const v = mbps(o[a]); if (v) o[b] = v; delete o[a]; } }
  };
  switch (o.type) {
    case 'ss': {
      if (!SS_CIPHERS.has(o.cipher)) return { skip: REASON.cipher(o.cipher) };
      const key = ss2022KeyIssue(o);
      if (key) return { skip: key };
      const po = o['plugin-opts'] || {};
      if (o.plugin === 'v2ray-plugin' && po.mode && po.mode !== 'websocket') return { skip: REASON.v2rayPluginWsOnly };
      if (o.plugin === 'shadow-tls' && ![2, 3].includes(Number(po.version))) return { skip: 'Shadow TLS 只支持 v2、v3' };
      if (o.plugin && !['obfs', 'v2ray-plugin', 'shadow-tls'].includes(o.plugin)) return { skip: REASON.ssPlugin(o.plugin) };
      break;
    }
    case 'vless':
      if (o.servername) { o.sni = o.servername; delete o.servername; }
      if (o['reality-opts'] && o['reality-opts']['mldsa65-verify']) { delete o['reality-opts']['mldsa65-verify']; approx.push(REASON.mldsa65); }
      break;
    case 'trusttunnel':
      if (o['client-random-prefix']) return { skip: REASON.randomPrefix() };
      break;
    case 'hysteria2':
      o.auth = o.password; delete o.password;
      speeds();
      if (o.tfo) o['fast-open'] = true;
      break;
    case 'tuic':
      o.version = o.token ? 4 : 5;
      if (!o.alpn) o.alpn = ['h3'];
      if (o['disable-sni']) approx.push(REASON.noEquivalent('disable-sni'));
      break;
    case 'snell':
      if (o['obfs-opts'] && o['obfs-opts'].mode === 'shadow-tls') return { skip: 'Snell 不支持 Shadow TLS' };
      break;
    case 'ssh':
      if (o.username !== undefined) { o.user = o.username; delete o.username; }
      break;
    case 'anytls':
      for (const k of Object.keys(o)) if (/^(idle-session|min-idle|disable-reuse)/.test(k)) delete o[k];
      break;
    default: break;
  }
  if (o.fingerprint) { o['server-cert-fingerprint'] = o.fingerprint; delete o.fingerprint; }
  if (o['ech-opts']) { delete o['ech-opts']; approx.push('ECH 需要 5.1 或更新版本，已去掉'); }
  for (const k of DROP) delete o[k];
  return { out: o, approx };
}
