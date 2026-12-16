/**
 * 节点 → Clash 配置的 proxies 条目。
 * 节点模型本身采用 mihomo 内核的字段命名，这里负责内核专属的校验、默认值，以及节点用到的需要较新内核的特性（分级特性，门槛见 features.js）：
 * mihomo 遇到无法初始化的节点会拒绝加载整份配置，因此能在生成阶段发现的问题都在这里跳过并说明原因。
 */
import { ss2022KeyIssue } from '../model.js';
import { REASON } from '../../targets/reason.js';

const SS_CIPHERS = new Set(['aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-gcm', 'aes-192-gcm',
  'aes-256-gcm', 'aes-128-ccm', 'aes-192-ccm', 'aes-256-ccm', 'aes-128-gcm-siv', 'aes-256-gcm-siv', 'chacha20-ietf', 'chacha20', 'xchacha20',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'chacha8-ietf-poly1305', 'xchacha8-ietf-poly1305', '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'rc4-md5', 'none']);

/** 节点 → {out, approx, needs（用到的分级特性的键）} 或 {skip}。 */
export function nodeToClash(node) {
  const o = JSON.parse(JSON.stringify(node));
  // Surge 写法中指纹的原值只用于生成 Surge 写法（见 model.js）
  delete o['surge-client-fingerprint'];
  const approx = [], needs = [];
  const need = key => { if (!needs.includes(key)) needs.push(key); };
  switch (o.type) {
    case 'ss': {
      if (!SS_CIPHERS.has(o.cipher)) return { skip: REASON.cipher(o.cipher) };
      const key = ss2022KeyIssue(o);
      if (key) return { skip: key };
      break;
    }
    case 'vless':
      if (o['reality-opts']) {
        const r = o['reality-opts'];
        if (!/^[A-Za-z0-9_-]{43}$/.test(r['public-key'] || '')) return { skip: 'REALITY 公钥格式无效，mihomo 将拒绝加载' };
        if (r['short-id'] && !/^([0-9a-fA-F]{2}){0,8}$/.test(r['short-id'])) return { skip: 'REALITY short-id 格式无效，mihomo 将拒绝加载' };
        if (!o['client-fingerprint']) o['client-fingerprint'] = 'chrome';
        if (r['mldsa65-verify']) { delete r['mldsa65-verify']; approx.push(REASON.mldsa65); }
      }
      if (o.udp && !o['packet-encoding']) o['packet-encoding'] = 'xudp';
      if (o.encryption) need('vless-encryption');
      break;
    case 'hysteria2':
      if (o.ports && o.ports.split(',').length > 28) return { skip: '端口跳跃超过 28 段' };
      if (!(o.up && o.down)) { delete o.up; delete o.down; }
      if (o.obfs === 'gecko') need('hysteria2-gecko');
      break;
    case 'tuic':
      if (o.ports) { approx.push('TUIC 不支持端口跳跃，只使用主端口'); delete o.ports; }
      break;
    case 'snell':
      if (o.version >= 6) need('snell-v6'); else if (o.version >= 4) need('snell-v4');
      break;
    case 'anytls': need('anytls'); break;
    case 'trusttunnel':
      if (o['client-random-prefix']) return { skip: REASON.randomPrefix() };
      need('trusttunnel');
      break;
    default: break;
  }
  if (o.network === 'xhttp') need('xhttp');
  if (o['ech-opts']) need('ech');
  if (o['shadow-tls-opts']) need('shadow-tls');
  return { out: o, approx, needs };
}
