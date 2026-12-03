/**
 * 两步验证：HMAC（RFC 2104）、Base32（RFC 4648）与基于时间的一次性密码 TOTP（RFC 6238，HMAC-SHA1、30 秒、6 位）。
 * 与常见的验证器应用（Google Authenticator、Microsoft Authenticator、1Password 等）兼容。
 */
import { sha1Bytes } from '../util/sha1.js';
import { utf8Encode } from '../util/base64.js';

export function hmac(hash, key, msg, blockSize = 64) {
  let k = key.length > blockSize ? hash(key) : key.slice();
  while (k.length < blockSize) k.push(0);
  const ipad = k.map(b => b ^ 0x36), opad = k.map(b => b ^ 0x5c);
  return hash(opad.concat(hash(ipad.concat(msg))));
}
export const hmacSha1 = (key, msg) => hmac(sha1Bytes, key, msg);

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes) {
  let out = '', bits = 0, acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(acc >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

/** Base32 解码；忽略空格、连字符与补位，大小写不敏感。非法时返回 null。 */
export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[\s=-]+/g, '');
  const out = [];
  let bits = 0, acc = 0;
  for (const c of clean) {
    const v = B32.indexOf(c);
    if (v < 0) return null;
    acc = (acc << 5) | v; bits += 5;
    if (bits >= 8) { out.push((acc >>> (bits - 8)) & 255); bits -= 8; }
  }
  return out;
}

/** 计算某一时间步的 TOTP。digits 默认 6。 */
export function totp(secretBytes, step, digits = 6) {
  const msg = [];
  let n = step;
  for (let i = 7; i >= 0; i--) { msg[i] = n & 255; n = Math.floor(n / 256); }
  const h = hmacSha1(secretBytes, msg);
  const o = h[h.length - 1] & 15;
  const code = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % Math.pow(10, digits);
  return String(code).padStart(digits, '0');
}

/**
 * 校验验证码：允许前后各一个时间步的时钟偏差；同一时间步只能使用一次（lastStep 为上次成功使用的时间步）。
 * 返回成功匹配的时间步，失败返回 null。
 */
export function verifyTotp(secretB32, code, nowSec, lastStep = -1) {
  const key = base32Decode(secretB32);
  if (!key || !/^\d{6}$/.test(String(code || ''))) return null;
  const cur = Math.floor(nowSec / 30);
  for (const s of [cur, cur - 1, cur + 1]) {
    if (s <= lastStep) continue;
    let diff = 0;
    const exp = totp(key, s);
    for (let i = 0; i < 6; i++) diff |= exp.charCodeAt(i) ^ String(code).charCodeAt(i);
    if (diff === 0) return s;
  }
  return null;
}

export function otpauthUri(secretB32, account, issuer = 'Aether') {
  return 'otpauth://totp/' + encodeURIComponent(issuer + ':' + account) + '?secret=' + secretB32 + '&issuer=' + encodeURIComponent(issuer) + '&algorithm=SHA1&digits=6&period=30';
}

export { utf8Encode };
