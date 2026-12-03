/**
 * 节点处理规则：按顺序对节点列表执行筛选、重命名、旗帜、排序、去重、快捷设置与脚本。
 *
 * 规则格式：{type, args, disabled}。applyOperators 返回 {nodes, steps, origins}：
 * steps 逐条记录规则执行结果（筛掉的节点及其输入序号 removedIdx、改名前后、错误），供管理页预览；
 * origins 为结果中每个节点在输入里的序号（脚本新建的节点为 -1）。
 * 任何一条规则出错都不会中断后续规则：该条规则不生效，并在 steps 中记录原因。
 */
import { normalizeNode, nodeIdentity, NodeError } from '../model.js';
import { detectRegion as detectByName, detectNodeRegion as detectRegion, regionByCode, removeFlags, REGION } from './regions.js';
import { compileRegex } from './regex.js';
import { dedupeFormat } from './dedupe-format.js';

export { compileRegex };

/**
 * 节点来源（Symbol 键，不会写入保存的节点）：{id, name, tag}，由流水线在执行各订阅的规则之前附上，
 * 供「添加机场标识」等规则使用。各规则以展开复制保留它，脚本规则把它对应回原节点。
 */
export const SOURCE = Symbol('aether.source');
export const DEFAULT_SOURCE_TEMPLATE = '{tag} | {name}';

import { DEFAULT_INFO_KEYWORDS, DEFAULT_INFO_ARGS } from './info-keywords.js';

export { DEFAULT_INFO_KEYWORDS, DEFAULT_INFO_ARGS };
const BAD_SERVER = /^(127\.|0\.0\.0\.0$|localhost$|::1?$|1\.1\.1\.1$|8\.8\.8\.8$|example\.(com|org|net)$)/i;
/** 名称本身是网址：末段为常见的网站后缀（节点常用的「HK.IEPL」「JP.NTT」之类不算）。 */
const WEBSITE = /^[\w-]+(\.[\w-]+)*\.(com|net|org|pw|cc|me|io|co|xyz|top|club|cloud|vip|link|app|dev|site|online|info|icu|fun|shop|store|live|pro|ink|one|cn|xin|work|ltd|tech|space|life|world|best|plus|run|biz|moe|tv|ws|fit|win|art)$/i;


/**
 * 找出信息条目，返回它们在 nodes 中的序号集合。a = {keywords, website, sameServer, badServer}，缺省时使用默认值：
 * keywords 名称包含任一关键词；website 名称本身是网址（如「🏠 INFI.pw」）；badServer 服务器地址明显无效；
 * sameServer 与已认定的信息条目指向同一服务器、且名称中识别不出地区的条目（机场常用同一节点承载多条提示）。
 */
export function infoIndexes(nodes, a = {}) {
  const words = [].concat(a.keywords || DEFAULT_INFO_KEYWORDS).map(k => String(k).trim().toLowerCase()).filter(Boolean);
  const on = k => a[k] !== false;
  const out = new Set();
  nodes.forEach((n, i) => {
    const name = String(n.name || '');
    const lower = name.toLowerCase();
    if (words.some(w => lower.includes(w)) || (on('website') && WEBSITE.test(removeFlags(name).replace(/^[^\w]+/u, ''))) || (on('badServer') && BAD_SERVER.test(String(n.server)))) out.add(i);
  });
  if (on('sameServer') && out.size) {
    const ids = new Set([...out].map(i => nodeIdentity(nodes[i])));
    nodes.forEach((n, i) => { if (!out.has(i) && ids.has(nodeIdentity(n)) && !detectRegion(n)) out.add(i); });
  }
  return out;
}

const keepOrDrop = (mode, hit) => (mode === 'drop' ? !hit : hit);

/** 各规则的实现：(nodes, args, ctx) → nodes。 */
const OPERATORS = {
  /** 正则筛选：{patterns: [正则], mode: 'keep' | 'drop'}，任一正则命中名称即视为命中。 */
  'filter.regex': (nodes, a) => {
    const res = [].concat(a.patterns || []).filter(Boolean).map(p => compileRegex(p));
    if (!res.length) return nodes;
    return nodes.filter(n => keepOrDrop(a.mode, res.some(r => r.test(n.name))));
  },
  /** 地区筛选：{regions: ['HK', 'US', …], mode}。 */
  'filter.region': (nodes, a) => {
    const set = new Set([].concat(a.regions || []).map(s => String(s).toUpperCase()));
    return nodes.filter(n => { const r = detectRegion(n); return keepOrDrop(a.mode, !!r && set.has(r.code)); });
  },
  /** 协议筛选：{types: ['vless', …], mode}。 */
  'filter.type': (nodes, a) => {
    const set = new Set([].concat(a.types || []).map(s => String(s).toLowerCase()));
    return nodes.filter(n => keepOrDrop(a.mode, set.has(n.type)));
  },
  /** 筛选信息条目：{keywords, website, sameServer, badServer}，见 infoIndexes。 */
  'filter.useless': (nodes, a) => { const drop = infoIndexes(nodes, a); return nodes.filter((n, i) => !drop.has(i)); },
  /**
   * 条件筛选：{conditions: [{field, op, value}], match: 'all' | 'any', mode}。
   * op：eq、ne、contains、regex、in（value 为逗号分隔列表）、exists。
   */
  'filter.condition': (nodes, a) => {
    const conds = [].concat(a.conditions || []);
    // 没有条件时不筛选（与没有正则的正则筛选一致），避免空条件把节点全部删掉
    if (!conds.length) return nodes;
    const test = (n, c) => {
      const v = c.field === 'region' ? (detectRegion(n) || {}).code : n[c.field];
      const s = v == null ? '' : String(v);
      switch (c.op) {
        case 'eq': return s === String(c.value);
        case 'ne': return s !== String(c.value);
        case 'contains': return s.toLowerCase().includes(String(c.value).toLowerCase());
        case 'regex': return compileRegex(c.value).test(s);
        case 'in': return String(c.value).split(',').map(x => x.trim()).includes(s);
        case 'exists': return v !== undefined && v !== null && v !== '';
        default: throw new Error('未知的条件运算 ' + c.op);
      }
    };
    return nodes.filter(n => keepOrDrop(a.mode, a.match === 'any' ? conds.some(c => test(n, c)) : conds.every(c => test(n, c))));
  },
  /** 正则重命名：{rules: [{pattern, replace}]}，replace 支持 $1 等分组引用。 */
  'rename.regex': (nodes, a) => {
    const rules = [].concat(a.rules || []).filter(r => r && r.pattern).map(r => [compileRegex(r.pattern, 'gi'), String(r.replace == null ? '' : r.replace)]);
    return nodes.map(n => { let name = n.name; for (const [re, to] of rules) name = name.replace(re, to); return { ...n, name: name.replace(/\s+/g, ' ').trim() }; });
  },
  /** 删除名称中的指定内容：{patterns: [正则]}。 */
  'rename.delete': (nodes, a) => {
    const res = [].concat(a.patterns || []).filter(Boolean).map(p => compileRegex(p, 'gi'));
    return nodes.map(n => ({ ...n, name: res.reduce((s, r) => s.replace(r, ''), n.name).replace(/\s+/g, ' ').trim() }));
  },
  /** 旗帜：{mode: 'add' | 'remove', twFlag: '🇨🇳' | '🇹🇼'}。add 会先移除已有旗帜，再按识别出的地区添加；台湾默认 🇨🇳。 */
  'rename.flag': (nodes, a) => nodes.map(n => {
    const bare = removeFlags(n.name);
    if (a.mode === 'remove') return { ...n, name: bare };
    const r = detectRegion(n);
    if (!r) return { ...n, name: bare };
    const flag = r.code === 'TW' && a.twFlag ? a.twFlag : r.flag;
    return { ...n, name: flag + ' ' + bare, [REGION]: r.code };
  }),
  /**
   * 添加机场标识：{template}，可用 {tag}（节点所属订阅的机场标识）与 {name}（当前名称）。
   * 订阅设为不加标识，或节点不来自订阅时，名称保持不变。
   */
  'rename.source': (nodes, a) => nodes.map(n => {
    const tag = n[SOURCE] && n[SOURCE].tag;
    if (!tag) return n;
    const name = String(a.template || DEFAULT_SOURCE_TEMPLATE).replace(/\{(tag|name)\}/g, (m, k) => (k === 'tag' ? tag : n.name));
    return { ...n, name: name.replace(/\s+/g, ' ').trim() };
  }),
  /** 模板重命名：{template}，可用 {name} {flag} {region} {code} {type} {tag} {index} {index2}。 */
  'rename.template': (nodes, a) => nodes.map((n, i) => {
    const r = detectRegion(n) || {};
    const vars = { name: removeFlags(n.name), flag: r.flag || '', region: r.label || '', code: r.code || '', type: n.type, tag: (n[SOURCE] && n[SOURCE].tag) || '', index: String(i + 1), index2: String(i + 1).padStart(2, '0') };
    return { ...n, name: String(a.template || '{name}').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\s+/g, ' ').trim() };
  }),
  /** 按名称排序：{order: 'asc' | 'desc'}，按自然顺序（数字按数值比较）。 */
  'sort.name': (nodes, a) => {
    const out = nodes.slice().sort((x, y) => naturalCompare(x.name, y.name));
    return a.order === 'desc' ? out.reverse() : out;
  },
  /** 按正则优先级排序：{patterns: [正则]}，先命中前面正则的节点排在前面，其余保持原顺序排在最后。 */
  'sort.regex': (nodes, a) => {
    const res = [].concat(a.patterns || []).filter(Boolean).map(p => compileRegex(p));
    const rank = n => { const i = res.findIndex(r => r.test(n.name)); return i < 0 ? res.length : i; };
    return nodes.map((n, i) => [rank(n), i, n]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map(x => x[2]);
  },
  /** 按地区排序：{regions: ['HK', 'JP', …]}，未列出的地区与无法识别的节点保持原顺序排在最后。 */
  'sort.region': (nodes, a) => {
    const order = [].concat(a.regions || []).map(s => String(s).toUpperCase());
    const rank = n => { const r = detectRegion(n); const i = r ? order.indexOf(r.code) : -1; return i < 0 ? order.length : i; };
    return nodes.map((n, i) => [rank(n), i, n]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map(x => x[2]);
  },
  /** 去重：{by: 'name' | 'server', action: 'rename' | 'drop', format: ' {n}'}。 */
  'dedupe': (nodes, a) => dedupe(nodes, a),
  /** 快捷设置：{udp, tfo, 'skip-cert-verify'}，取值 'on' | 'off' | 'keep'。 */
  'set.quick': (nodes, a) => nodes.map(n => {
    const o = { ...n };
    for (const k of ['udp', 'tfo', 'skip-cert-verify']) {
      if (a[k] === 'on') o[k] = true;
      else if (a[k] === 'off') delete o[k];
    }
    return o;
  }),
  /**
   * 脚本：{code}。代码作为函数体执行，参数为 (nodes, ctx)，须返回节点数组。
   * ctx 提供 detectRegion、regionByCode、removeFlags，以及只读的 target。
   * 脚本是受信任的代码（只能在本机管理页添加或修改）。Surge 的脚本接口名以同名参数遮蔽，避免脚本误用，但这并不构成隔离。
   * 节点以副本传入；脚本原样返回或修改的副本对应回原节点，追踪标记、来源与旗帜规则记下的地区得以保留。
   */
  'script': (nodes, a, ctx) => {
    let fn;
    try { fn = new Function('nodes', 'ctx', ...SCRIPT_SHADOWED, '"use strict";\n' + String(a.code || 'return nodes;')); }
    catch (e) { throw new Error('脚本语法错误：' + e.message); }
    const copies = JSON.parse(JSON.stringify(nodes));
    const origin = new Map(copies.map((c, i) => [c, nodes[i]]));
    const out = fn(copies, Object.freeze({ detectRegion: detectByName, regionByCode, removeFlags, target: ctx.target || 'Surge' }));
    if (!Array.isArray(out)) throw new Error('脚本必须返回节点数组');
    const used = new Set();
    return out.map((n, i) => {
      let norm;
      // 传给脚本的副本归脚本所有，规范化时不必再拷贝；脚本新建的对象，或同一个副本第二次出现时，按普通输入拷贝
      const owned = origin.has(n) && !used.has(n);
      used.add(n);
      try { norm = normalizeNode(n, { owned }); }
      catch (e) { throw new Error('脚本返回的第 ' + (i + 1) + ' 个节点无效：' + (e instanceof NodeError ? e.message : e)); }
      const from = origin.get(n);
      return from ? Object.assign(norm, { [TRACK]: from[TRACK], [SOURCE]: from[SOURCE], [REGION]: from[REGION] }) : norm;
    });
  },
};

/** 脚本中以同名参数遮蔽的全局名：Surge 的脚本接口与常见的全局对象入口。 */
const SCRIPT_SHADOWED = ['$argument', '$persistentStore', '$httpClient', '$httpAPI', '$notification', '$done', '$request', '$response',
  '$surge', '$environment', '$utils', '$script', 'globalThis', 'self', 'window'];

/** 自然排序（数字按数值比较）；运行环境不提供 Intl 时退回逐段比较。 */
const COLLATOR = typeof Intl !== 'undefined' && Intl.Collator ? new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' }) : null;
export function naturalCompare(a, b) {
  if (COLLATOR) return COLLATOR.compare(a, b);
  const re = /(\d+)|(\D+)/g;
  const x = String(a).match(re) || [], y = String(b).match(re) || [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    const d = /^\d/.test(p) && /^\d/.test(q) ? Number(p) - Number(q) : p < q ? -1 : p > q ? 1 : 0;
    if (d) return d;
  }
  return x.length - y.length;
}

/** 去重实现，也用于流水线最后的兜底去重。 */
export function dedupe(nodes, a = {}) {
  const by = a.by === 'server' ? nodeIdentity : n => n.name;
  const fmt = dedupeFormat(a.format);
  const seen = new Map();
  const names = new Set();
  const out = [];
  for (const n of nodes) {
    const k = by(n);
    const count = (seen.get(k) || 0) + 1;
    seen.set(k, count);
    if (count === 1 && !(a.by !== 'server' && names.has(n.name))) { names.add(n.name); out.push(n); continue; }
    if (a.action === 'drop') continue;
    let i = Math.max(count, 2), name;
    do { name = n.name + fmt.replace('{n}', String(i++)); } while (names.has(name));
    names.add(name);
    out.push({ ...n, name });
  }
  return out;
}

/** 处理过程中附在节点上的追踪标记（Symbol 键，展开复制时随节点保留），用于对照每条规则前后的变化。 */
const TRACK = Symbol('aether.track');

/**
 * 按顺序执行规则。ctx = {target}。
 * 返回 {nodes, steps: [{index, type, before, after, removed: [名称], removedIdx: [序号], renamed: [[旧, 新]], error}], origins}。
 * 某一步的结果中有不带追踪标记的节点（脚本新建的节点）时无法逐个对照，该步的 removed / removedIdx / renamed 省略。
 */
export function applyOperators(nodes, ops, ctx = {}) {
  let cur = nodes.map((n, i) => ({ ...n, [TRACK]: i }));
  const steps = [];
  (ops || []).forEach((op, index) => {
    if (!op || op.disabled) return;
    const step = { index, type: op.type, before: cur.length };
    const fn = OPERATORS[op.type];
    try {
      if (!fn) throw new Error('未知的规则类型 ' + op.type);
      let next = fn(cur, op.args || {}, ctx);
      step.after = next.length;
      if (next.every(n => n[TRACK] !== undefined)) {
        const byId = new Map(cur.map(n => [n[TRACK], n.name]));
        const kept = new Set(next.map(n => n[TRACK]));
        const gone = cur.filter(n => !kept.has(n[TRACK]));
        step.removed = gone.map(n => n.name);
        step.removedIdx = gone.map(n => n[TRACK]);
        step.renamed = next.filter(n => byId.get(n[TRACK]) !== n.name).map(n => [byId.get(n[TRACK]), n.name]);
      } else {
        let id = cur.length + index * 100000;
        next = next.map(n => (n[TRACK] === undefined ? { ...n, [TRACK]: id++ } : n));
      }
      cur = next;
    } catch (e) {
      step.error = String(e.message || e);
      step.after = cur.length;
    }
    steps.push(step);
  });
  return {
    nodes: cur.map(n => { const o = { ...n }; delete o[TRACK]; return o; }),
    steps,
    origins: cur.map(n => (n[TRACK] < nodes.length ? n[TRACK] : -1)),
  };
}
