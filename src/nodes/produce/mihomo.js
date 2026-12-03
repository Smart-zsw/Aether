/**
 * 节点 → mihomo proxies 条目。
 * 节点模型本身采用 mihomo 字段命名，这里负责 mihomo 专属的校验、默认值与最低内核版本推断：
 * mihomo 遇到无法初始化的节点会拒绝加载整份配置，因此能在生成阶段发现的问题都在这里跳过并说明原因。
 */

export const MIHOMO_SS_CIPHERS = new Set(['aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'aes-128-gcm', 'aes-192-gcm',
  'aes-256-gcm', 'aes-128-ccm', 'aes-192-ccm', 'aes-256-ccm', 'aes-128-gcm-siv', 'aes-256-gcm-siv', 'chacha20-ietf', 'chacha20', 'xchacha20',
  'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'chacha8-ietf-poly1305', 'xchacha8-ietf-poly1305', '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'rc4-md5', 'none']);
export const MIHOMO_RESERVED = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'GLOBAL', 'COMPATIBLE', 'PASS', 'PASS-RULE']);

/** 标准 Base64 解码后的字节数；不合法返回 -1。 */
export function base64Len(s) {
  s = String(s || '');
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return -1;
  return s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
}

/**
 * 节点 → {obj, approx} 或 {skip}。ctx.minCore(版本) 用于记录所需的最低内核版本。
 */
export function nodeToMihomo(node, ctx) {
  const o = JSON.parse(JSON.stringify(node));
  const approx = [];
  const need = v => ctx && ctx.minCore && ctx.minCore(v);
  switch (o.type) {
    case 'ss': {
      if (!MIHOMO_SS_CIPHERS.has(o.cipher)) return { skip: 'mihomo 不支持加密方式 ' + (o.cipher || '(空)') };
      if (/^2022-/.test(o.cipher)) {
        const len = /aes-128/.test(o.cipher) ? 16 : 32;
        if (String(o.password).split(':').some(k => base64Len(k) !== len)) return { skip: 'SS-2022 密钥不是 ' + len + ' 字节的 Base64 编码，mihomo 将拒绝加载' };
      }
      break;
    }
    case 'vless':
      if (o['reality-opts']) {
        const r = o['reality-opts'];
        if (!/^[A-Za-z0-9_-]{43}$/.test(r['public-key'] || '')) return { skip: 'REALITY 公钥格式无效，mihomo 将拒绝加载' };
        if (r['short-id'] && !/^([0-9a-fA-F]{2}){0,8}$/.test(r['short-id'])) return { skip: 'REALITY short-id 格式无效，mihomo 将拒绝加载' };
        if (!o['client-fingerprint']) o['client-fingerprint'] = 'chrome';
      }
      if (o.udp && !o['packet-encoding']) o['packet-encoding'] = 'xudp';
      if (o.encryption) need('1.19.13');
      break;
    case 'hysteria2':
      if (o.ports && o.ports.split(',').length > 28) return { skip: '端口跳跃超过 28 段' };
      if (!(o.up && o.down)) { delete o.up; delete o.down; }
      if (o.obfs === 'gecko') need('1.19.26');
      break;
    case 'tuic':
      if (o.ports) { approx.push('mihomo 的 TUIC 不支持端口跳跃，仅使用主端口'); delete o.ports; }
      break;
    case 'snell':
      if (o.version >= 6) need('1.19.34'); else if (o.version >= 4) need('1.19.26');
      break;
    case 'anytls': need('1.19.3'); break;
    case 'trusttunnel': need('1.19.21'); break;
    default: break;
  }
  if (o.network === 'xhttp') need('1.19.22');
  if (o['ech-opts']) need('1.19.9');
  if (o['shadow-tls-opts']) need('1.19.29');
  return { obj: o, approx };
}
