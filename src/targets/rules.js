/**
 * Surge 规则在各客户端的写法，以及规则集文件的转换。
 * [Rule] 中的规则与规则集文件里的行共用同一套单行转换：输入为 parseRule 的结果，返回该客户端的写法，不支持时返回 null。
 */
import { LAN_RULESET, LOGICAL, parseDomainSetText, parseRule, parseRulesetText } from '../surge/parse.js';
import { CONTROL_CHAR, toAsciiDomain } from '../util/text.js';
import { isRulesetRule } from './common.js';
import { requiredOf } from './features.js';

const lower = s => String(s).toLowerCase();
/** 规则是否带 no-resolve 修饰符。 */
export const hasNr = r => r.opts.some(o => lower(o) === 'no-resolve');
/** 含逗号的值加引号（原样包住，不转义；值里本身有引号时无法表示，返回 null）。 */
const qv = v => /"/.test(v) ? null : /,/.test(v) ? '"' + v + '"' : v;
const withMask = v => /\//.test(v) ? v : v + (v.includes(':') ? '/128' : '/32');

// ───────────────────────────── Surge 写法（Surfboard、Shadowrocket、Loon） ─────────────────────────────

/**
 * 规则写法与 Surge 相同的客户端，只是支持的类型与修饰符不同；键为规则集格式名。
 * types：支持的规则类型；protocol：PROTOCOL 支持的取值；mods：保留的修饰符；alias：需要改名的类型；
 * logical：是否支持 AND / OR / NOT；asn：IP-ASN 的值是否只能写数字；mask：IP-CIDR 是否必须带掩码。
 */
export const SURGE_DIALECT = {
  surfboard: {
    types: new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'IP-CIDR', 'IP-CIDR6', 'GEOIP', 'USER-AGENT',
      'DEST-PORT', 'SRC-PORT', 'IN-PORT', 'SRC-IP', 'PROTOCOL', 'SUBNET']),
    protocol: new Set(['HTTP', 'HTTPS', 'TCP', 'UDP', 'QUIC']),
    mods: new Set(['no-resolve']), alias: { 'DST-PORT': 'DEST-PORT' }, logical: true,
  },
  shadowrocket: {
    types: new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'USER-AGENT', 'URL-REGEX', 'IP-CIDR', 'IP-CIDR6',
      'IP-ASN', 'GEOIP', 'DST-PORT', 'PROTOCOL']),
    protocol: null,
    mods: new Set(['no-resolve', 'extended-matching', 'pre-matching']), alias: { 'DEST-PORT': 'DST-PORT' }, logical: true, asn: true, mask: true,
  },
  loon: {
    types: new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'IP-CIDR', 'IP-CIDR6', 'GEOIP', 'IP-ASN', 'URL-REGEX',
      'USER-AGENT', 'DEST-PORT', 'SRC-PORT', 'PROTOCOL', 'PROCESS-NAME']),
    protocol: new Set(['HTTP', 'HTTPS', 'TCP', 'QUIC', 'STUN', 'UDP']),
    mods: new Set(['no-resolve']), alias: { 'DST-PORT': 'DEST-PORT' }, logical: true, asn: true, mask: true,
  },
};

/**
 * 单条规则（不含策略部分）→ {expr, opts, same} 或 null。expr 为「类型,值」或逻辑规则的整体写法，opts 为保留的修饰符；
 * same 表示与原文语义和写法都一致（规则集可以原样使用）。逻辑规则里不能嵌套规则集。
 */
export function surgeDialectExpr(spec, r) {
  const t = spec.alias[r.type] || r.type;
  if (LOGICAL[t]) {
    if (!spec.logical) return null;
    const subs = [];
    let same = true;
    for (const s of r.subs || []) {
      const x = surgeDialectExpr(spec, s);
      if (!x) return null;
      same = same && x.same;
      subs.push('(' + [x.expr].concat(x.opts).join(',') + ')');
    }
    if (!subs.length || (t === 'NOT' && subs.length !== 1)) return null;
    return { expr: t + ',(' + subs.join(',') + ')', opts: [], same: same && !r.opts.length };
  }
  if (!spec.types.has(t)) return null;
  let v = String(r.value == null ? '' : r.value);
  if (t === 'PROTOCOL' && spec.protocol && !spec.protocol.has(v.toUpperCase())) return null;
  let same = t === r.type;
  if (t === 'IP-ASN' && spec.asn && /^AS/i.test(v)) { v = v.replace(/^AS/i, ''); same = false; }
  if ((t === 'IP-CIDR' || t === 'IP-CIDR6') && spec.mask && !/\//.test(v)) { v = withMask(v); same = false; }
  const opts = r.opts.filter(o => spec.mods.has(lower(o)));
  if (opts.length !== r.opts.length) same = false;
  const value = qv(v);
  return value === null ? null : { expr: t + ',' + value, opts, same };
}

/** parseRule 的结果不做转换、按 surgeDialectExpr 的写法拼成「类型,值」或逻辑规则的整体写法；值无法表示时为 null。 */
function rawExpr(r) {
  if (LOGICAL[r.type]) {
    const subs = (r.subs || []).map(s => { const e = rawExpr(s); return e === null ? null : '(' + [e].concat(s.opts).join(',') + ')'; });
    return subs.includes(null) ? null : r.type + ',(' + subs.join(',') + ')';
  }
  const v = qv(String(r.value == null ? '' : r.value));
  return v === null ? null : r.type + ',' + v;
}

/**
 * 读回检查：一条规则（parseRule 的结果）是否已是该客户端的写法。surgeDialectExpr 的结果连同修饰符拼成一行，
 * 须与原规则按同一写法拼出的一行相同：类型（需要改名的按客户端写法，如 Shadowrocket 的 DST-PORT）、值（如 IP-ASN 不带 AS、
 * IP-CIDR 带掩码）与修饰符都已是客户端写法，逻辑规则的子规则同样如此。
 */
export function surgeDialectRuleOk(spec, r) {
  const x = surgeDialectExpr(spec, r);
  const raw = rawExpr(r);
  return !!x && raw !== null && [x.expr].concat(x.opts).join(',') === [raw].concat(r.opts).join(',');
}

/** surgeDialectExpr 的结果加上策略：逻辑规则的修饰符已在各子规则里，策略写在末尾；其余规则的修饰符写在策略之后。 */
export function surgeDialectLine(x, policy) {
  return LOGICAL[x.expr.split(',')[0]] ? x.expr + ',' + policy : [x.expr, policy].concat(x.opts).join(',');
}

// ───────────────────────────── Quantumult X ─────────────────────────────

const QUANTUMULT_X_TYPE = { DOMAIN: 'host', 'DOMAIN-SUFFIX': 'host-suffix', 'DOMAIN-KEYWORD': 'host-keyword', 'DOMAIN-WILDCARD': 'host-wildcard',
  'IP-CIDR': 'ip-cidr', 'IP-CIDR6': 'ip6-cidr', GEOIP: 'geoip', 'IP-ASN': 'ip-asn', 'USER-AGENT': 'user-agent' };

/**
 * 单条规则 → {pairs, partial} 或 null。pairs 为 Quantumult X 的 [类型, 值] 列表，一条规则可能对应多条：
 * Quantumult X 没有逻辑规则与 no-resolve，OR 按其中可转换的子规则拆成多条（partial 表示有子规则被舍弃，匹配范围变窄）；
 * 只有一个子规则的 AND 按该子规则写出；其他 AND 与 NOT 无法表示。
 */
export function quantumultXPairs(r) {
  if (r.type === 'OR') {
    const out = [];
    let partial = false;
    for (const s of r.subs || []) {
      const x = quantumultXPairs(s);
      if (!x) { partial = true; continue; }
      out.push(...x.pairs);
      partial = partial || x.partial;
    }
    return out.length ? { pairs: out, partial } : null;
  }
  if (r.type === 'AND' && (r.subs || []).length === 1) return quantumultXPairs(r.subs[0]);
  const t = QUANTUMULT_X_TYPE[r.type];
  if (!t) return null;
  let v = String(r.value == null ? '' : r.value);
  if (/,/.test(v)) return null;
  if (t.startsWith('host')) v = toAsciiDomain(v);
  else if (t === 'ip-cidr' || t === 'ip6-cidr') v = withMask(v);
  else if (t === 'geoip') v = v.toLowerCase();
  else if (t === 'ip-asn') v = v.replace(/^AS/i, '');
  return { pairs: [[t, v]], partial: false };
}
export const quantumultXLine = (pair, policy) => pair[0] + ', ' + pair[1] + ', ' + policy;

/** Quantumult X 支持的规则类型（quantumultXPairs 写出的类型）。 */
export const QUANTUMULT_X_RULE_TYPES = new Set(Object.values(QUANTUMULT_X_TYPE));

/** Quantumult X 的一行规则 → {type, value, policy}；不是「类型, 值, 策略」或类型不支持时返回 null。 */
export function parseQuantumultXRule(line) {
  const f = String(line).split(',').map(x => x.trim());
  return f.length === 3 && QUANTUMULT_X_RULE_TYPES.has(f[0]) && f[1] && f[2] ? { type: f[0], value: f[1], policy: f[2] } : null;
}

// ───────────────────────────── Clash ─────────────────────────────

/** 端口条件 → Clash 的 DST-PORT 写法（单个端口或范围，以 / 分隔），无法表示时返回 null。 */
function portExpr(v) {
  const out = [];
  for (let s of String(v).split(/[\/,;\s]+/).filter(Boolean)) {
    let m;
    if ((m = /^>=\s*(\d+)$/.exec(s))) s = m[1] + '-65535';
    else if ((m = /^>\s*(\d+)$/.exec(s))) s = (+m[1] + 1) + '-65535';
    else if ((m = /^<=\s*(\d+)$/.exec(s))) s = '0-' + m[1];
    else if ((m = /^<\s*(\d+)$/.exec(s))) s = '0-' + (+m[1] - 1);
    if (!/^\d+(-\d+)?$/.test(s)) return null;
    out.push(s);
  }
  return out.length ? out.join('/') : null;
}

/**
 * 单条规则 → Clash 规则表达式（不含策略），或 null。ctx.minCore(版本) 记录所需的最低 mihomo 内核版本，
 * ctx.rulesetExpr(规则) 给出逻辑规则里嵌套的规则集的写法（无法引用时为 null）；OR 中有子规则被舍弃时置 ctx.partial。
 * negated 表示处在 NOT 之下。
 */
export function clashExpr(r, ctx, negated = false) {
  const t = r.type;
  const nr = hasNr(r) ? ',no-resolve' : '';
  switch (t) {
    case 'DOMAIN': case 'DOMAIN-SUFFIX': case 'DOMAIN-KEYWORD':
      return t + ',' + toAsciiDomain(r.value);
    case 'DOMAIN-WILDCARD':
      ctx.minCore(requiredOf('clash', 'domain-wildcard'));
      return t + ',' + toAsciiDomain(r.value);
    case 'IP-CIDR': case 'IP-CIDR6':
      return t + ',' + withMask(r.value) + nr;
    case 'GEOIP':
      if (String(r.value).toUpperCase() === 'UNKNOWN') return null;
      return 'GEOIP,' + r.value + nr;
    case 'IP-ASN':
      if (String(r.value).toUpperCase() === 'UNKNOWN') return null;
      return 'IP-ASN,' + String(r.value).replace(/^AS/i, '') + nr;
    case 'DEST-PORT': case 'DST-PORT': {
      const v = portExpr(r.value);
      return v ? 'DST-PORT,' + v : null;
    }
    case 'PROTOCOL': {
      const v = String(r.value).toUpperCase();
      if (v === 'TCP') return 'NETWORK,tcp';
      if (v === 'UDP') return 'NETWORK,udp';
      if (v === 'QUIC') return 'AND,((NETWORK,udp),(DST-PORT,443))';
      return null;
    }
    case 'AND': case 'OR': case 'NOT':
      return logicalExpr(r, ctx, negated, clashExpr);
    default:
      return null;
  }
}

/**
 * 逻辑规则（Clash、Stash 写法相同）。OR 里去掉转换不了的子规则只会让匹配变窄，这时置 ctx.partial；
 * 但处在 NOT 之下时会让匹配变宽，这时整条放弃。
 */
function logicalExpr(r, ctx, negated, sub) {
  const t = r.type;
  const neg = t === 'NOT' ? !negated : negated;
  const parts = [];
  for (const s of r.subs || []) {
    const e = isRulesetRule(s) ? ctx.rulesetExpr(s) : sub(s, ctx, neg);
    if (e === null) {
      if (t === 'OR' && !neg) { ctx.partial = true; continue; }
      return null;
    }
    parts.push('(' + e + ')');
  }
  if (!parts.length || (t === 'NOT' && parts.length !== 1)) return null;
  return t + ',(' + parts.join(',') + ')';
}

// ───────────────────────────── Stash ─────────────────────────────

const STASH_PROTOCOL = { TCP: 'TCP', UDP: 'UDP', HTTP: 'HTTP', HTTPS: 'TLS', QUIC: 'QUIC', STUN: 'STUN' };

/** 单条规则 → Stash 规则表达式（不含策略），或 null。在 Clash 写法上增加 Clash 配置不转换、Stash 支持的类型。 */
export function stashExpr(r, ctx, negated = false) {
  const t = r.type;
  const v = String(r.value == null ? '' : r.value);
  switch (t) {
    case 'USER-AGENT': case 'URL-REGEX': case 'DOMAIN-REGEX': case 'PROCESS-NAME':
      return /,/.test(v) ? null : t + ',' + v;
    case 'SRC-IP': return 'SRC-IP,' + v;
    case 'SRC-PORT': return /^\d+(-\d+)?$/.test(v) ? 'SRC-PORT,' + v : null;
    case 'PROTOCOL': { const p = STASH_PROTOCOL[v.toUpperCase()]; return p ? 'PROTOCOL,' + p : null; }
    case 'GEOIP': return 'GEOIP,' + v + (hasNr(r) ? ',no-resolve' : '');
    case 'IP-ASN': return 'IP-ASN,' + v.replace(/^AS/i, '') + (hasNr(r) ? ',no-resolve' : '');
    case 'AND': case 'OR': case 'NOT': return logicalExpr(r, ctx, negated, stashExpr);
    default: return clashExpr(r, ctx, negated);
  }
}

/** Clash 格式规则集的类别（也是 provider 名称的后缀与 Stash 规则集格式名的后缀），按写入配置的顺序排列。 */
export const PROVIDER_KINDS = ['domain', 'classical', 'ipcidr-no-resolve', 'ipcidr'];

/**
 * 规则集里的一行 → Clash 格式规则集的 {kind, v}：域名归 domain，IP 归 ipcidr（行内带 no-resolve 时归 ipcidr-no-resolve），
 * 其他类型由 expr 转换后归 classical。无法表示时返回 null。
 */
export function providerBucket(r, expr) {
  const t = r.type;
  if (t === 'DOMAIN') return { kind: 'domain', v: toAsciiDomain(r.value) };
  if (t === 'DOMAIN-SUFFIX') return { kind: 'domain', v: '+.' + toAsciiDomain(r.value).replace(/^\./, '') };
  if (t === 'IP-CIDR' || t === 'IP-CIDR6') return { kind: hasNr(r) ? 'ipcidr-no-resolve' : 'ipcidr', v: withMask(r.value) };
  if (isRulesetRule(r) || t === 'FINAL') return null;
  const e = expr(r);
  return e === null ? null : { kind: 'classical', v: e };
}

/** 转换规则集文件里的行时用的上下文：规则集文件不能再引用规则集，逻辑规则里嵌套的规则集无法表示。 */
const ROW_CTX = { minCore: () => {}, rulesetExpr: () => null };
const stashRow = r => stashExpr(r, ROW_CTX);

// ───────────────────────────── 规则集文件 ─────────────────────────────

/**
 * 读出规则集的全部条目，并展开其中嵌套的 RULE-SET（各客户端的规则集文件都不能再引用规则集）。
 * src = {text, domainSet}；resolve(url) 返回被引用规则集的文本或 null。nested 表示展开过嵌套，missing 为取不到的嵌套规则集数。
 */
export function rulesetItems(src, resolve) {
  if (src.domainSet) return { list: parseDomainSetText(src.text), nested: false, missing: 0 };
  const list = [];
  let nested = false, missing = 0;
  const walk = (items, depth) => {
    for (const it of items) {
      if (it.type === 'RULE-SET' && depth < 8) {
        nested = true;
        const text = it.value === 'LAN' ? LAN_RULESET : resolve(it.value);
        if (text == null) missing++; else walk(parseRulesetText(text), depth + 1);
      } else list.push(it);
    }
  };
  walk(parseRulesetText(src.text), 0);
  return { list, nested, missing };
}

/**
 * Aether 提供的规则集格式（规则集地址 rules/<格式>/… 中的一段）→ 使用它的客户端（注册表 id）：规则集应答按这个客户端的版本渲染（见 serve.js）。
 */
export const RULESET_CLIENT = Object.assign(
  { surfboard: 'surfboard', shadowrocket: 'shadowrocket', loon: 'loon', 'loon-no-resolve': 'loon', 'quantumult-x': 'quantumult-x' },
  Object.fromEntries(PROVIDER_KINDS.map(k => ['stash-' + k, 'stash'])));

/** Aether 提供的规则集格式名。 */
export const RULESET_FORMATS = Object.keys(RULESET_CLIENT);

/** 规则集地址中订阅地址公共部分之后的一段：rules/<格式>/<标识>[/<策略>].list，策略为 URL 安全的 Base64（Quantumult X 的规则每行都带策略）。 */
export const RULESET_PATH = new RegExp('^rules/(' + RULESET_FORMATS.join('|') + ')/([a-z0-9]+)(?:/([A-Za-z0-9_-]+))?\\.list$');

/**
 * 规则集 → 指定客户端的规则集文件。fmt：surfboard / shadowrocket / loon（Surge 写法）、loon-no-resolve（引用处带 no-resolve，
 * IP 规则逐条加上）、quantumult-x（每行带策略）、stash-<类别>（见 PROVIDER_KINDS）。
 * opt：{policy（quantumult-x 每行的策略）, resolve}。
 * 返回 {lines, dropped, same}；same 表示客户端可以直接使用原文件（无需由 Aether 转换后提供）。
 */
export function convertRuleset(fmt, src, opt = {}) {
  const { list, nested, missing } = rulesetItems(src, opt.resolve || (() => null));
  const out = [];
  let dropped = missing, same = !nested && !missing;
  const nrAll = fmt === 'loon-no-resolve';
  if (nrAll) fmt = 'loon';
  if (SURGE_DIALECT[fmt]) {
    const spec = SURGE_DIALECT[fmt];
    // Surfboard 与 Shadowrocket 直接支持 DOMAIN-SET；Loon 没有，按域名规则写出
    if (src.domainSet && fmt !== 'loon') return { lines: list.map(it => (it.type === 'DOMAIN-SUFFIX' ? '.' : '') + it.value), dropped: 0, same: true };
    if (src.domainSet) same = false;
    for (const it of list) {
      const x = surgeDialectExpr(spec, it);
      if (!x) { dropped++; same = false; continue; }
      if (nrAll && /^(IP-CIDR6?|GEOIP|IP-ASN),/.test(x.expr) && !hasNr(x)) { x.opts.push('no-resolve'); x.same = false; same = false; }
      same = same && x.same;
      out.push(x.same && it.raw ? it.raw : [x.expr].concat(x.opts).join(','));
    }
    return { lines: out, dropped, same };
  }
  if (fmt === 'quantumult-x') {
    for (const it of list) {
      const x = quantumultXPairs(it);
      if (!x) { dropped++; continue; }
      x.pairs.forEach(p => out.push(quantumultXLine(p, opt.policy)));
    }
    return { lines: out, dropped, same: false };
  }
  const kind = fmt.startsWith('stash-') ? fmt.slice(6) : null;
  if (PROVIDER_KINDS.includes(kind)) {
    const seen = new Set();
    for (const it of list) {
      const c = providerBucket(it, stashRow);
      if (!c) { dropped++; continue; }
      if (c.kind === kind && !seen.has(c.v)) { seen.add(c.v); out.push(c.v); }
    }
    return { lines: out, dropped, same: false };
  }
  throw new Error('未知的规则集格式 ' + fmt);
}

/**
 * 读回检查：规则集文件（convertRuleset 的结果或规则段）中的一行能否按格式 fmt 读回，返回问题说明，可以读回时为 null。
 * Surge 写法的格式按 surgeDialectRuleOk 检查（domainSet 表示原样分发的 DOMAIN-SET，每行一个域名）；Quantumult X 按 parseQuantumultXRule；
 * Stash 的 domain、ipcidr 类别为域名与网段，classical 再转换一次结果不变。
 */
export function rulesetRowError(fmt, line, domainSet = false) {
  const s = String(line);
  if (CONTROL_CHAR.test(s)) return '含有控制字符';
  if (fmt === 'loon-no-resolve') fmt = 'loon';
  if (SURGE_DIALECT[fmt]) {
    if (domainSet) return /^\.?[^\s,.][^\s,]*$/.test(s) ? null : '不是域名';
    const r = parseRule(s, false);
    return r && surgeDialectRuleOk(SURGE_DIALECT[fmt], r) ? null : '规则类型或写法不受支持';
  }
  if (fmt === 'quantumult-x') return parseQuantumultXRule(s) ? null : '规则类型或写法不受支持';
  const kind = fmt.startsWith('stash-') ? fmt.slice(6) : null;
  if (kind === 'domain') return /^(\+\.)?[^\s,+][^\s,]*$/.test(s) ? null : '不是域名';
  if (kind === 'ipcidr' || kind === 'ipcidr-no-resolve') return /^[0-9A-Fa-f.:]+\/\d{1,3}$/.test(s) ? null : '不是网段';
  if (kind === 'classical') { const r = parseRule(s, false); return r && stashRow(r) === s ? null : '规则类型或写法不受支持'; }
  return '未知的规则集格式 ' + fmt;
}

/**
 * Stash 能否直接使用原 Surge 规则集（classical 文本）：每一行转换后的写法都与原文相同，且条目不多。
 * Stash 文档建议条目较多时使用 domain / ipcidr 分类（classical 逐条匹配、占用内存多），这时由 Aether 分类后提供。
 */
export function stashSame(src, resolve) {
  if (src.domainSet) return false;
  const { list, nested, missing } = rulesetItems(src, resolve);
  if (nested || missing || list.length > 1000) return false;
  return list.every(it => it.raw && stashRow(it) === it.raw.replace(/\s*,\s*/g, ','));
}
