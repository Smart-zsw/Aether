/**
 * YAML 解析（覆盖订阅文件常用的子集）。
 *
 * 支持：块状映射与序列、流式 {} 与 []、单双引号字符串及转义、块文本 | 与 >（含 +/- 截断标记）、
 * 锚点 & / 别名 * / 合并键 <<、注释、文档标记 --- 与 ...、标签（忽略）。
 * 标量按 YAML 1.2 核心模式解析：null、true/false、十进制/十六进制/八进制整数、浮点数；
 * 带前导零的数字（如 0123）保留为字符串，避免 short-id 一类字段被误读。
 * 出错时抛出 YamlError，带行号。
 */

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? message + '（第 ' + line + ' 行）' : message);
    this.line = line;
  }
}

export function parseYaml(text) {
  const p = new Parser(String(text));
  return p.parseDocument();
}

/**
 * 去掉行内注释：# 前必须是行首或空白，且不在引号字符串内。
 * 引号只有出现在一个值的开头（行首，或紧跟在 : - [ { , 及空白之后）才开启字符串，普通文本中的撇号按字面处理。
 */
function stripComment(s) {
  let inS = false, inD = false, prevSig = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inD) { if (c === '\\') i++; else if (c === '"') inD = false; continue; }
    if (inS) { if (c === "'") { if (s[i + 1] === "'") i++; else inS = false; } continue; }
    const atValueStart = i === 0 || ((/[\s[{,]/.test(s[i - 1])) && (prevSig === '' || ':-[{,'.includes(prevSig)));
    if ((c === '"' || c === "'") && atValueStart) { if (c === '"') inD = true; else inS = true; continue; }
    if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) return s.slice(0, i);
    if (!/\s/.test(c)) prevSig = c;
  }
  return s;
}

const RE_INT = /^[-+]?(0|[1-9][0-9]*)$/;
const RE_HEX = /^0x[0-9a-fA-F]+$/;
const RE_OCT = /^0o[0-7]+$/;
const RE_FLOAT = /^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/;

function resolvePlain(s) {
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (RE_INT.test(s)) { const n = Number(s); return Number.isSafeInteger(n) ? n : s; }
  if (RE_HEX.test(s)) return parseInt(s.slice(2), 16);
  if (RE_OCT.test(s)) return parseInt(s.slice(2), 8);
  if (RE_FLOAT.test(s) && /[0-9]/.test(s) && !/^[-+]?0[0-9]/.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  return s;
}

function unescapeDouble(s, line) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    switch (n) {
      case 'n': out += '\n'; break;
      case 't': case '\t': out += '\t'; break;
      case 'r': out += '\r'; break;
      case '0': out += '\0'; break;
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'e': out += '\x1b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case ' ': out += ' '; break;
      case '/': out += '/'; break;
      case '"': out += '"'; break;
      case '\\': out += '\\'; break;
      case 'N': out += '\u0085'; break;
      case '_': out += ' '; break;
      case 'x': case 'u': case 'U': {
        const len = n === 'x' ? 2 : n === 'u' ? 4 : 8;
        const hex = s.slice(i + 1, i + 1 + len);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) throw new YamlError('无效的转义 \\' + n + hex, line);
        out += String.fromCodePoint(parseInt(hex, 16));
        i += len;
        break;
      }
      default: throw new YamlError('无效的转义 \\' + n, line);
    }
  }
  return out;
}

class Parser {
  constructor(text) {
    this.anchors = Object.create(null);
    this.lines = [];
    const raw = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
    for (let i = 0; i < raw.length; i++) {
      const line = raw[i];
      if (/^\t/.test(line) && line.trim()) throw new YamlError('缩进不能使用制表符', i + 1);
      const indent = line.length - line.replace(/^ +/, '').length;
      this.lines.push({ no: i + 1, indent, raw: line });
    }
    this.i = 0;
  }

  /** 当前行去注释后的内容；空行与纯注释行返回 null。 */
  content(l) {
    if (l.text === undefined) l.text = stripComment(l.raw.slice(l.indent)).replace(/\s+$/, '');
    return l.text === '' ? null : l.text;
  }

  skipBlank() {
    while (this.i < this.lines.length) {
      const l = this.lines[this.i];
      const c = this.content(l);
      if (c === null || (l.indent === 0 && /^%/.test(c))) { this.i++; continue; }
      if (l.indent === 0 && (c === '---' || c === '...' || /^--- /.test(c))) {
        if (/^--- /.test(c)) { l.text = c.slice(4).trim(); l.indent = 4; return l; }
        this.i++; continue;
      }
      return l;
    }
    return null;
  }

  parseDocument() {
    const l = this.skipBlank();
    if (!l) return null;
    const v = this.parseNode(l.indent);
    const rest = this.skipBlank();
    if (rest && !(rest.indent === 0 && rest.text === '---')) throw new YamlError('无法解析的内容', rest.no);
    return v;
  }

  /** 解析从当前行开始、缩进为 indent 的节点。 */
  parseNode(indent) {
    const l = this.skipBlank();
    if (!l || l.indent < indent) return null;
    const c = l.text;
    if (c === '-' || c.startsWith('- ')) return this.parseSeq(l.indent);
    if (this.keyOf(c, l.no)) return this.parseMap(l.indent);
    return this.parseScalarLines(l.indent);
  }

  /** 判断一行是否为“键: 值”，返回 {key, rest} 或 null。 */
  keyOf(c, no) {
    let i = 0, key;
    if (c[0] === '"' || c[0] === "'") {
      const end = this.findQuoteEnd(c, 0);
      if (end < 0) return null;
      key = c[0] === '"' ? unescapeDouble(c.slice(1, end), no) : c.slice(1, end).replace(/''/g, "'");
      i = end + 1;
      while (c[i] === ' ') i++;
      if (c[i] !== ':' || (c[i + 1] !== undefined && c[i + 1] !== ' ')) return null;
      return { key, rest: c.slice(i + 1).trim() };
    }
    if (c[0] === '[' || c[0] === '{') return null;
    for (; i < c.length; i++) {
      if (c[i] === ':' && (i + 1 === c.length || c[i + 1] === ' ')) {
        key = c.slice(0, i).trim();
        if (!key) return null;
        return { key, rest: c.slice(i + 1).trim() };
      }
    }
    return null;
  }

  findQuoteEnd(s, start) {
    const q = s[start];
    for (let i = start + 1; i < s.length; i++) {
      if (q === '"' && s[i] === '\\') { i++; continue; }
      if (s[i] === q) {
        if (q === "'" && s[i + 1] === "'") { i++; continue; }
        return i;
      }
    }
    return -1;
  }

  parseMap(indent) {
    const out = {};
    const merges = [];
    for (;;) {
      const l = this.skipBlank();
      if (!l || l.indent < indent) break;
      if (l.indent > indent) throw new YamlError('缩进不一致', l.no);
      const kv = this.keyOf(l.text, l.no);
      if (!kv) break;
      this.i++;
      const value = this.parseValue(kv.rest, indent, l.no, true);
      if (kv.key === '<<') merges.push(value);
      else out[kv.key] = value;
    }
    if (merges.length) {
      const merged = {};
      for (const m of merges) for (const src of Array.isArray(m) ? m : [m]) {
        if (src && typeof src === 'object' && !Array.isArray(src)) for (const k of Object.keys(src)) if (!(k in merged)) merged[k] = src[k];
      }
      for (const k of Object.keys(merged)) if (!(k in out)) out[k] = merged[k];
    }
    return out;
  }

  parseSeq(indent) {
    const out = [];
    for (;;) {
      const l = this.skipBlank();
      if (!l || l.indent !== indent || !(l.text === '-' || l.text.startsWith('- '))) {
        if (l && l.indent > indent) throw new YamlError('缩进不一致', l.no);
        break;
      }
      const item = l.text === '-' ? '' : l.text.slice(2).trimStart();
      const offset = l.text === '-' ? 2 : l.text.length - item.length;
      if (item && !/^[&!]/.test(item) && (item.startsWith('- ') || item === '-' || this.keyOf(item, l.no))) {
        // 序列项本身是映射或序列：把该行改写为缩进更深的一行再解析。
        l.indent += offset;
        l.text = item;
        out.push(this.parseNode(l.indent));
      } else {
        this.i++;
        out.push(this.parseValue(item, indent, l.no, false));
      }
    }
    return out;
  }

  /** 解析“键:”或“- ”之后的值；值为空时读取下一层块节点。 */
  parseValue(rest, indent, no, inMap) {
    let anchor = null;
    for (;;) {
      const m = /^(&[^\s]+|![^\s]*)(?:\s+|$)/.exec(rest);
      if (!m) break;
      if (m[1][0] === '&') anchor = m[1].slice(1);
      rest = rest.slice(m[0].length);
    }
    let value;
    if (rest === '') {
      const n = this.skipBlank();
      if (n && (n.indent > indent || (inMap && n.indent === indent && (n.text === '-' || n.text.startsWith('- '))))) value = this.parseNode(n.indent);
      else value = null;
    } else if (rest[0] === '*') {
      const name = rest.slice(1).trim();
      if (!(name in this.anchors)) throw new YamlError('未定义的锚点 ' + name, no);
      value = this.anchors[name];
    } else if (/^[|>]/.test(rest)) {
      value = this.parseBlockScalar(rest, indent, no);
    } else if (rest[0] === '[' || rest[0] === '{') {
      value = this.parseFlowText(rest, no);
    } else if (rest[0] === '"' || rest[0] === "'") {
      value = this.parseQuotedMultiline(rest, no);
    } else {
      value = this.parsePlainMultiline(rest, indent);
    }
    if (anchor) this.anchors[anchor] = value;
    return value;
  }

  parseScalarLines(indent) {
    const l = this.skipBlank();
    this.i++;
    return this.parseValue(l.text, indent - 1, l.no, false);
  }

  /** 普通标量可跨行续写（后续行缩进更深），按空格连接。 */
  parsePlainMultiline(first, indent) {
    let s = first;
    while (this.i < this.lines.length) {
      const l = this.lines[this.i];
      const c = this.content(l);
      if (c === null) break;
      if (l.indent <= indent || this.keyOf(c, l.no) || c.startsWith('- ')) break;
      s += ' ' + c.trim();
      this.i++;
    }
    return resolvePlain(s.trim());
  }

  parseQuotedMultiline(first, no) {
    let s = first;
    while (this.findQuoteEnd(s, 0) < 0 && this.i < this.lines.length) {
      s += ' ' + this.lines[this.i].raw.trim();
      this.i++;
    }
    const end = this.findQuoteEnd(s, 0);
    if (end < 0) throw new YamlError('引号未闭合', no);
    if (s.slice(end + 1).trim()) throw new YamlError('引号后存在多余内容', no);
    const body = s.slice(1, end);
    return s[0] === '"' ? unescapeDouble(body, no) : body.replace(/''/g, "'");
  }

  parseBlockScalar(header, indent, no) {
    const m = /^([|>])([+-]?)(\d?)([+-]?)\s*$/.exec(header);
    if (!m) throw new YamlError('无效的块文本标记', no);
    const folded = m[1] === '>';
    const chomp = m[2] || m[4];
    const lines = [];
    let blockIndent = m[3] ? indent + Number(m[3]) : -1;
    while (this.i < this.lines.length) {
      const l = this.lines[this.i];
      const isBlank = l.raw.trim() === '';
      if (!isBlank) {
        if (blockIndent < 0) blockIndent = l.indent;
        if (l.indent < blockIndent || l.indent <= indent) break;
      }
      lines.push(isBlank ? '' : l.raw.slice(blockIndent));
      this.i++;
    }
    let trailing = 0;
    while (lines.length && lines[lines.length - 1] === '') { lines.pop(); trailing++; }
    let text = folded ? foldLines(lines) : lines.join('\n');
    if (lines.length && chomp !== '-') text += '\n';
    if (chomp === '+') text += '\n'.repeat(trailing);
    return text;
  }

  /** 流式集合可以跨多行，直到括号配平。 */
  parseFlowText(first, no) {
    let s = first;
    while (!balanced(s) && this.i < this.lines.length) {
      s += ' ' + stripComment(this.lines[this.i].raw).trim();
      this.i++;
    }
    const f = new FlowParser(s, no, this.anchors);
    const v = f.value();
    f.ws();
    if (f.pos < s.length) throw new YamlError('流式集合后存在多余内容', no);
    return v;
  }
}

/**
 * 折叠块文本：相邻的普通行以空格连接；每个空行产生一个换行；缩进更深的行及其前后保留换行。
 */
function foldLines(lines) {
  let out = '', blanks = 0, prevMore = false, first = true;
  for (const ln of lines) {
    if (ln === '') { blanks++; continue; }
    const more = /^\s/.test(ln);
    if (first) out = '\n'.repeat(blanks) + ln;
    else if (blanks) out += '\n'.repeat(blanks + (more || prevMore ? 1 : 0)) + ln;
    else out += (more || prevMore ? '\n' : ' ') + ln;
    blanks = 0; prevMore = more; first = false;
  }
  return out;
}

/** 括号是否已配平。引号只在值的开头才算字符串开始（与 stripComment 一致），值中间的 ' " 是普通字符。 */
function balanced(s) {
  let depth = 0, inS = false, inD = false, prevSig = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inD) { if (c === '\\') i++; else if (c === '"') inD = false; continue; }
    if (inS) { if (c === "'") { if (s[i + 1] === "'") i++; else inS = false; } continue; }
    const atValueStart = i === 0 || ((/[\s[{,]/.test(s[i - 1])) && (prevSig === '' || ':-[{,'.includes(prevSig)));
    if ((c === '"' || c === "'") && atValueStart) { if (c === '"') inD = true; else inS = true; continue; }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    if (!/\s/.test(c)) prevSig = c;
  }
  return depth <= 0;
}

class FlowParser {
  constructor(s, no, anchors) { this.s = s; this.pos = 0; this.no = no; this.anchors = anchors; }
  ws() { while (this.pos < this.s.length && /\s/.test(this.s[this.pos])) this.pos++; }
  fail(msg) { throw new YamlError(msg, this.no); }

  value() {
    this.ws();
    let anchor = null;
    while (this.s[this.pos] === '&' || this.s[this.pos] === '!') {
      const m = /^[&!][^\s,\]}]*/.exec(this.s.slice(this.pos));
      if (this.s[this.pos] === '&') anchor = m[0].slice(1);
      this.pos += m[0].length;
      this.ws();
    }
    const c = this.s[this.pos];
    let v;
    if (c === '{') v = this.map();
    else if (c === '[') v = this.seq();
    else if (c === '"' || c === "'") v = this.quoted();
    else if (c === '*') {
      const m = /^\*([^\s,\]}]+)/.exec(this.s.slice(this.pos));
      if (!m || !(m[1] in this.anchors)) this.fail('未定义的锚点');
      this.pos += m[0].length;
      v = this.anchors[m[1]];
    } else v = resolvePlain(this.plain());
    if (anchor) this.anchors[anchor] = v;
    return v;
  }

  quoted() {
    const q = this.s[this.pos];
    let i = this.pos + 1;
    for (; i < this.s.length; i++) {
      if (q === '"' && this.s[i] === '\\') { i++; continue; }
      if (this.s[i] === q) { if (q === "'" && this.s[i + 1] === "'") { i++; continue; } break; }
    }
    if (i >= this.s.length) this.fail('引号未闭合');
    const body = this.s.slice(this.pos + 1, i);
    this.pos = i + 1;
    return q === '"' ? unescapeDouble(body, this.no) : body.replace(/''/g, "'");
  }

  /** 流式上下文中的普通标量：到 , ] } 或 “: ” 为止。 */
  plain() {
    const start = this.pos;
    for (; this.pos < this.s.length; this.pos++) {
      const c = this.s[this.pos];
      if (c === ',' || c === ']' || c === '}') break;
      if (c === ':' && (this.pos + 1 >= this.s.length || /[\s,\]}]/.test(this.s[this.pos + 1]))) break;
      if (c === '#' && /\s/.test(this.s[this.pos - 1] || '')) break;
    }
    return this.s.slice(start, this.pos).trim();
  }

  map() {
    const out = {};
    this.pos++;
    for (;;) {
      this.ws();
      if (this.s[this.pos] === '}') { this.pos++; return out; }
      const c = this.s[this.pos];
      const key = c === '"' || c === "'" ? this.quoted() : this.plain();
      this.ws();
      let v = null;
      if (this.s[this.pos] === ':') { this.pos++; this.ws(); v = /[,}]/.test(this.s[this.pos]) ? null : this.value(); }
      if (key === '<<' && v && typeof v === 'object') {
        for (const src of Array.isArray(v) ? v : [v]) for (const k of Object.keys(src || {})) if (!(k in out)) out[k] = src[k];
      } else out[String(key)] = v;
      this.ws();
      if (this.s[this.pos] === ',') { this.pos++; continue; }
      if (this.s[this.pos] === '}') { this.pos++; return out; }
      this.fail('流式映射缺少 , 或 }');
    }
  }

  seq() {
    const out = [];
    this.pos++;
    for (;;) {
      this.ws();
      if (this.s[this.pos] === ']') { this.pos++; return out; }
      const v = this.value();
      this.ws();
      if (this.s[this.pos] === ':' && (typeof v === 'string' || typeof v === 'number')) {
        this.pos++;
        out.push({ [v]: this.value() });
        this.ws();
      } else out.push(v);
      if (this.s[this.pos] === ',') { this.pos++; continue; }
      if (this.s[this.pos] === ']') { this.pos++; return out; }
      this.fail('流式序列缺少 , 或 ]');
    }
  }
}
