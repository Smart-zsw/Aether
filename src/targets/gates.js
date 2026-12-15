/**
 * 版本区间行：生成器可以给输出中的一行标上版本区间 [from, to)，表示只在客户端版本 ≥ from 且 < to 时有效，
 * from 为空表示不限下限，to 为空表示不限上限。标记是行首的「\0from,to\0」，正常配置中不会出现 \0，回读检查会报出残留的标记。
 * 版本为点分数字（如 1.19.9；Surge 为 Core Version，如 6013000），按 compareVersion 比较；版本门槛见 features.js。
 *
 * 一份带标记的正文覆盖所有版本：Surge 托管配置在发布前渲染成 REQUIREMENT 写法，由各台 Surge 自行判断（见 surge.js 的 render）；
 * 其他客户端在应答时按客户端的版本渲染（订阅地址的 client 参数或 User-Agent，见 serve.js）。按版本检查生成结果见 check.js。
 */
import { compareVersion } from '../util/text.js';

const MARK = '\u0000';
/** 行首的标记，分组为 from 与 to。 */
const RANGE_SRC = '\\u0000([^,\\u0000\\n]*),([^\\u0000\\n]*)\\u0000';
const RANGE = new RegExp('^' + RANGE_SRC);
/** 带标记的整行，分组为 from、to、去掉标记的行与换行。 */
const MARKED = new RegExp('^' + RANGE_SRC + '([^\\n]*)(\\n|$)', 'gm');

/** 标上版本区间 [from, to) 的行；两端都为空时不加标记。 */
export function gate(from, to, line) {
  return from || to ? MARK + (from || '') + ',' + (to || '') + MARK + line : line;
}

/** 自门槛 at 起写 line、在此之前写 fallback 的行（如 MATCH 与 final 在低版本中写直连）；at 为空时只有 line。 */
const withFallback = (at, line, fallback) => at ? [gate('', at, fallback), gate(at, '', line)] : [line];

/** 版本 v 是否达到门槛 t（t 为空时总是达到）；v 为 Infinity 时达到任何门槛，为 0 时达不到任何门槛。 */
const reached = (v, t) => !t || v === Infinity || (v !== 0 && compareVersion(v, t) >= 0);

/** 版本 v 是否在区间 [from, to) 内。 */
const within = (v, from, to) => reached(v, from) && !(to && reached(v, to));

/** 带标记的行：each(from, to, 行, 换行) 的返回值替换整行（含换行）。 */
const eachMarked = (text, each) => text.indexOf(MARK) < 0 ? text : text.replace(MARKED, (m, from, to, line, nl) => each(from, to, line, nl));

/** 按版本 version 渲染：去掉标记，只保留区间包含该版本的行。version 为 Infinity 时全部用最新写法，为 0 时全部用最旧写法。 */
export function renderFor(text, version) {
  return eachMarked(text, (from, to, line, nl) => within(version, from, to) ? line + nl : '');
}

/** 逐行改写带标记的行：each({from, to}, 行) 给出去掉标记后的写法（如 Surge 的 REQUIREMENT 写法）。 */
export const renderEach = (text, each) => eachMarked(text, (from, to, line, nl) => each({ from, to }, line) + nl);

/** 去掉标记、保留所有版本的行。 */
export const unmark = text => renderEach(text, (r, line) => line);

/**
 * 按版本计数：entries 为计数名 → 带标记的行列表（如 {nodeCount: 节点的行}），返回计数名 → 版本 v 下有效的行数。
 * 同一条目在不同区间的写法各占一行、区间互不重叠，任何版本下至多一行有效。
 */
export function countsAt(entries, v) {
  const valid = l => { const m = RANGE.exec(l); return !m || within(v, m[1], m[2]); };
  return Object.fromEntries(Object.entries(entries).map(([k, list]) => [k, list.filter(valid).length]));
}

const sortVersions = list => Array.from(new Set(list)).sort(compareVersion);

/** 最高的版本；list 为空时为 undefined。 */
export const maxVersion = list => sortVersions(list).pop();

/** 文本中出现过的全部门槛，从低到高。 */
export function thresholds(text) {
  const out = [];
  if (text.indexOf(MARK) >= 0) for (const m of text.matchAll(MARKED)) { if (m[1]) out.push(m[1]); if (m[2]) out.push(m[2]); }
  return sortVersions(out);
}

/**
 * 版本 version 达到的门槛（逗号分隔）：同一份正文按这些门槛渲染出的内容相同，用于区分应答的缓存。
 * gates 为正文中的门槛（见 thresholds），没有门槛时为空。
 */
export const renderKey = (gates, version) => (gates || []).filter(t => reached(version, t)).join(',');

/**
 * 按引用的名称生成各版本区间的行：minOf(名称) 为名称的门槛（不分级时为空）。名称的门槛把版本分成若干区间，
 * 每个区间只保留门槛不高于区间下限的名称，render(保留的名称) 给出这一区间的行，返回 null 表示这一区间不写；
 * 相邻区间的行相同时合并。没有分级的名称时只有一个区间，返回不带标记的行。
 */
export function gatedLines(names, minOf, render) {
  const bounds = [''].concat(sortVersions(names.map(minOf).filter(Boolean)));
  const slices = [];
  bounds.forEach((from, i) => {
    const line = render(names.filter(n => reached(from || 0, minOf(n))));
    const last = slices[slices.length - 1];
    if (last && last.line === line) last.to = bounds[i + 1] || '';
    else slices.push({ from, to: bounds[i + 1] || '', line });
  });
  return slices.filter(s => s.line != null).map(s => gate(s.from, s.to, s.line));
}

/**
 * 名称的门槛，节点与策略组一起推算。groups 为策略组名称 → 成员名称列表（只放需要推算的组），nodeOf(名称, at) 给出其他名称
 * （节点）自身的门槛，可以用 at 查它引用的名称（如前置代理）。成员全部带门槛的策略组在门槛最低的成员可用之前没有任何可用成员，
 * 按分级节点处理：门槛取成员门槛中最低的，引用它的策略组把它当作带门槛的成员，引用它的规则按节点的方式降级（见 policyGates）。
 * 有成员不带门槛（含内置策略）或没有成员的组不分级；循环引用时回到正在推算的名称按不分级计。返回 at(名称) → 门槛（不分级时为空）。
 */
function groupGates(groups, nodeOf) {
  const memo = new Map(), visiting = new Set();
  const at = name => {
    if (memo.has(name)) return memo.get(name);
    if (visiting.has(name)) return '';
    visiting.add(name);
    let v;
    if (groups.has(name)) {
      const ts = groups.get(name).map(at);
      v = ts.length && ts.every(Boolean) ? sortVersions(ts)[0] : '';
    } else v = nodeOf(name, at) || '';
    visiting.delete(name);
    memo.set(name, v);
    return v;
  };
  return at;
}

/**
 * 分级节点沿「节点 → 策略组 → 规则与兜底策略」的传播，各客户端共用；客户端只给出一行的写法与兜底的写法。
 * nodeGate(名称, at) 与 groups 见 groupGates。返回：
 *   at(名称)：节点或策略组的门槛（不分级时为空）；
 *   gatedGroup(成员, render)：引用这些成员的策略组的行，各版本区间去掉达不到门槛的成员，render(保留的成员) 给出一行；
 *     成员全部带门槛时，低于最低门槛的区间不写（见 gatedLines）；
 *   gatedPolicy(策略, line, fallback)：以该策略为策略的规则的行，自策略的门槛起写 line；fallback 为低于门槛时的写法
 *     （如 MATCH、final 写直连），为空时低于门槛的区间不写。
 * 结果都是行列表，不涉及分级的名称时为一行不带标记的行。
 */
export function policyGates({ nodeGate, groups }) {
  const at = groupGates(groups, nodeGate);
  return {
    at,
    gatedGroup: (refs, render) => refs.some(at) ? gatedLines(refs, at, kept => kept.length ? render(kept) : null) : [render(refs)],
    gatedPolicy: (pol, line, fallback) => fallback == null ? [gate(at(pol), '', line)] : withFallback(at(pol), line, fallback),
  };
}

/** 覆盖这些行的版本区间 {from, to}：其中任何一行有效的版本都在区间内；有不带下限（或上限）的行时这一端为空。 */
export function spanOf(list) {
  const rs = list.map(l => RANGE.exec(l) || ['', '', '']);
  const from = rs.some(r => !r[1]) ? '' : sortVersions(rs.map(r => r[1]))[0] || '';
  const to = rs.some(r => !r[2]) ? '' : sortVersions(rs.map(r => r[2])).pop() || '';
  return { from, to };
}
