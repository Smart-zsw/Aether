// ───────────────────────────── 基础工具 ─────────────────────────────

/** 按分隔符切分，忽略引号内和括号内的分隔符；引号内支持 \" 与 \\ 转义。 */
export function splitTop(s, sep) {
  sep = sep || ',';
  const out = [];
  let cur = '', depth = 0, inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '\\' && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === '\\')) { cur += c + s[i + 1]; i++; continue; }
      if (c === '"') inQ = false;
      cur += c;
      continue;
    }
    if (c === '"') { inQ = true; cur += c; continue; }
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim());
}

/** 去掉首尾空白与成对引号，并还原 \" \\ 转义。 */
export function unq(s) {
  s = String(s == null ? '' : s).trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return s;
}

/** 通配匹配：* 为任意长度的字符串，? 为任一字符；双指针贪心，遇到不匹配时只退回最近的 *，不回溯，O(n·m)。 */
export function wildcard(p, s) {
  let i = 0, j = 0, star = -1, from = 0;
  while (j < s.length) {
    if (i < p.length && (p[i] === '?' || p[i] === s[j])) { i++; j++; }
    else if (i < p.length && p[i] === '*') { star = i++; from = j; }
    else if (star >= 0) { i = star + 1; j = ++from; }
    else return false;
  }
  while (p[i] === '*') i++;
  return i === p.length;
}

/** 逗号分隔的键值参数：键不区分大小写，重复时默认取最后一项。 */
export function namedParams(parts, firstWins = false) {
  const out = {};
  for (const part of parts) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const key = part.slice(0, i).trim().toLowerCase();
    if (!firstWins || !hasOwn(out, key)) out[key] = unq(part.slice(i + 1));
  }
  return out;
}

/** 加双引号，并转义其中的 \ 与 "（unq 的逆操作）。 */
export function quote(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }

/**
 * 写进配置的名称与值中不保留的字符：C0 控制字符（含制表符）、DEL、C1 控制字符，以及 Unicode 行分隔符与段分隔符
 * （部分客户端按换行处理）。lineSafe 把它们换成空格；q、qName、proxyNameForLine、namer 与节点名的规范化都经过它，
 * 写出的名称不含这些字符。
 */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
export const lineSafe = s => String(s).replace(UNSAFE_CHARS, ' ');

/** 需要时给 Surge 的值加引号；先经过 lineSafe。 */
export function q(s) {
  s = lineSafe(s);
  return /^[A-Za-z0-9_.:\/@+\-*?=]+$/.test(s) ? s : quote(s);
}

/** 策略名在策略组成员里的写法：先经过 lineSafe，只有简单名称不加引号。 */
export function qName(s) {
  s = lineSafe(s);
  return /^[A-Za-z0-9_\-.]+$/.test(s) ? s : quote(s);
}

export function isComment(line) {
  const t = line.trim();
  return t === '' || t[0] === '#' || t.startsWith('//') || t[0] === ';';
}
export function lines(text) { return String(text || '').split(/\r?\n/); }
/** 回读检查拦截的控制字符：会截断或拆开一行的 CR、制表符以外的 C0 控制字符与 DEL。 */
export const CONTROL_CHAR = /[\u0000-\u0008\u000a-\u001f\u007f]/;
/** 连接 a 与 b，相接处一侧是字母或数字时加一个空格（另一侧为中文，如「TLS 指纹与 ECH」「在 iOS 6.1」）。 */
export const cjkJoin = (a, b) => a + (/[A-Za-z0-9]$/.test(a) || /^[A-Za-z0-9]/.test(b) ? ' ' : '') + b;
/** 列出前三项（以顿号分隔），多于三项时接上 more（如「 等」）。 */
export const listFew = (list, more) => list.slice(0, 3).join('、') + (list.length > 3 ? more : '');
export function bool(v) { return /^(true|1|on|yes)$/i.test(String(v).trim()); }
export function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

/**
 * 16 位十六进制的非加密哈希：标准的 32 位 FNV-1a，拼接一个换用乘数并混入前者的 32 位变体。
 * 用于缓存键、ETag 与变化检测，不能用于安全用途。
 */
export function hash(str) {
  str = String(str);
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c; h2 = Math.imul(h2, 0x01000193 + 2) >>> 0; h2 ^= h1 >>> 7;
  }
  return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + (h2 >>> 0).toString(16)).slice(-8);
}

/** 打码显示地址：只保留协议和主机。 */
export function maskUrl(u) {
  const m = /^(\w+:\/\/)([^\/?#]+)/.exec(String(u));
  return m ? m[1] + m[2] + '/…' : (String(u).length > 24 ? String(u).slice(0, 12) + '…' : String(u));
}

/** 域名中的一段非 ASCII 标签转 punycode（RFC 3492）。 */
function punycodeLabel(label) {
  const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
  const input = Array.from(label).map(c => c.codePointAt(0));
  let n = 128, delta = 0, bias = 72, output = '';
  const basic = input.filter(c => c < 128);
  output = basic.map(c => String.fromCharCode(c)).join('');
  let h = basic.length;
  const b = h;
  if (b > 0) output += '-';
  const adapt = (d, numPoints, first) => {
    d = first ? Math.floor(d / damp) : d >> 1;
    d += Math.floor(d / numPoints);
    let k = 0;
    while (d > ((base - tMin) * tMax) >> 1) { d = Math.floor(d / (base - tMin)); k += base; }
    return k + Math.floor(((base - tMin + 1) * d) / (d + skew));
  };
  const digit = d => String.fromCharCode(d + 22 + 75 * (d < 26));
  while (h < input.length) {
    let m = Infinity;
    for (const c of input) if (c >= n && c < m) m = c;
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of input) {
      if (c < n) delta++;
      if (c === n) {
        let qq = delta;
        for (let k = base; ; k += base) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (qq < t) break;
          output += digit(t + ((qq - t) % (base - t)));
          qq = Math.floor((qq - t) / (base - t));
        }
        output += digit(qq);
        bias = adapt(delta, h + 1, h === b);
        delta = 0;
        h++;
      }
    }
    delta++; n++;
  }
  return 'xn--' + output;
}
/** 中文域名等非 ASCII 域名转 punycode，ASCII 部分转小写。 */
export function toAsciiDomain(d) {
  d = String(d);
  if (/^[\x00-\x7f]*$/.test(d)) return d.toLowerCase();
  return d.split('.').map(l => (/^[\x00-\x7f]*$/.test(l) ? l.toLowerCase() : punycodeLabel(l.toLowerCase()))).join('.');
}

/** 版本号比较（以 . 分隔的数字，缺少的段按 0）：a 较新时为正数，较旧时为负数，相同时为 0。 */
export function compareVersion(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
