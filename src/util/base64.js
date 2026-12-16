/**
 * Base64 编解码（含 URL 安全变体），以 UTF-8 处理文本。
 * Surge 的 JavaScriptCore 环境不保证提供 atob / btoa / TextEncoder，因此自行实现。
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) t[ALPHABET.charCodeAt(i)] = i;
  t['-'.charCodeAt(0)] = 62;
  t['_'.charCodeAt(0)] = 63;
  return t;
})();

/** 字符串 → UTF-8 字节数组。 */
export function utf8Encode(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

/** UTF-8 字节数组 → 字符串；无效序列以 U+FFFD 代替。 */
function utf8Decode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    let c, n;
    if (b < 0x80) { c = b; n = 1; }
    else if (b >= 0xc2 && b < 0xe0) { c = b & 31; n = 2; }
    else if (b >= 0xe0 && b < 0xf0) { c = b & 15; n = 3; }
    else if (b >= 0xf0 && b < 0xf5) { c = b & 7; n = 4; }
    else { out += '�'; i++; continue; }
    let ok = i + n <= bytes.length;
    for (let k = 1; ok && k < n; k++) {
      const x = bytes[i + k];
      if ((x & 0xc0) !== 0x80) ok = false; else c = (c << 6) | (x & 63);
    }
    if (!ok) { out += '�'; i++; continue; }
    i += n;
    if (c >= 0x10000) { c -= 0x10000; out += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023)); }
    else out += String.fromCharCode(c);
  }
  return out;
}

/** 字节数组 → Base64。urlSafe 时使用 -_ 且不补 =。 */
function bytesToBase64(bytes, urlSafe) {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + '==';
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + '=';
  }
  return urlSafe ? toUrlSafeBase64(out) : out;
}

/** Base64（标准或 URL 安全，补位可省略，允许夹杂空白）→ 字节数组；含非法字符时返回 null。 */
function base64ToBytes(input) {
  const s = String(input).replace(/[\s=]+/g, '');
  if (s.length % 4 === 1) return null;
  const out = [];
  let acc = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const v = code < 128 ? LOOKUP[code] : -1;
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  return out;
}

export function encodeBase64(str, urlSafe) { return bytesToBase64(utf8Encode(String(str)), urlSafe); }

/** 解码为文本；不是合法 Base64 时返回 null。 */
export function decodeBase64(input) {
  const bytes = base64ToBytes(input);
  return bytes ? utf8Decode(bytes) : null;
}

/** 判断一段文本是否像 Base64（只含 Base64 字符且长度合理）。 */
export function looksLikeBase64(input) {
  const s = String(input).replace(/\s+/g, '');
  return s.length >= 8 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(s) && s.length % 4 !== 1;
}

/** 标准 Base64（带补位符）解码后的字节数；不合法时返回 -1。 */
export function base64Len(s) {
  s = String(s || '');
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return -1;
  return s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
}

/** 十六进制字符串 → 标准 Base64（带补位符）。 */
export function hexToBase64(hex) {
  const bytes = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytesToBase64(bytes, false);
}

/** Base64 → URL 安全、不带补位符的写法：+ 换成 -，/ 换成 _，去掉 =。 */
export function toUrlSafeBase64(s) { return String(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''); }
