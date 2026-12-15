/** 发布前自检：策略组引用、节点数量变化、被规则引用的空策略组，以及各客户端模块各自逐个版本区间的回读检查。 */
import { computeClosure, groupMembers } from '../surge/model.js';
import { builtinName } from '../surge/parse.js';
import { titleOf } from '../targets/registry.js';
import { REASON } from '../targets/reason.js';
import { versionText } from '../targets/features.js';
import { countsAt, renderFor, thresholds, unmark } from '../targets/gates.js';
import { compareVersion } from '../util/text.js';

/** 生成结果中的每份文本（正文、附属文件 extra 与规则段 rs.segs）经 f 改写后的生成结果。 */
function mapTexts(out, f) {
  const each = o => o && Object.fromEntries(Object.entries(o).map(([k, t]) => [k, f(t)]));
  const rs = out.rs && Object.assign({}, out.rs, { segs: each(out.rs.segs) });
  return Object.assign({}, out, { text: f(out.text), extra: each(out.extra), rs });
}

/**
 * 发布前需要逐个检查的版本：0 与每个门槛。门槛把版本分成若干区间，同一区间内渲染结果相同：门槛下侧的区间由上一个门槛（或 0）代表，
 * Infinity 与最高的门槛在同一区间。没有门槛时只检查 Infinity。
 */
function versionsOf(out) {
  const texts = [out.text].concat(Object.values(out.extra || {}), Object.values((out.rs && out.rs.segs) || {}));
  const ts = Array.from(new Set(texts.flatMap(thresholds))).sort(compareVersion);
  return ts.length ? [0].concat(ts) : [Infinity];
}

/**
 * 生成结果在版本 v 下的样子：正文、附属文件与规则段按 v 渲染；out.entries 为计数名 → 带标记的行（见 countsAt），
 * 这些计数按版本 v 下有效的行重算。
 */
export function outputAt(out, v) {
  return Object.assign(mapTexts(out, t => renderFor(t, v)), out.entries ? countsAt(out.entries, v) : {});
}

/** 版本 v 所在区间的写法（vs 为 versionsOf 的结果），name(版本) 给出版本号的写法。 */
function rangeText(vs, v, name) {
  if (v === Infinity) return '';
  if (v === 0) return '低于 ' + name(vs[1]) + ' 的版本';
  const next = vs[vs.indexOf(v) + 1];
  return next ? name(v) + ' 至 ' + name(next) + ' 之前的版本' : name(v) + ' 起的版本';
}

/**
 * 发布前自检。outputs 为各客户端的生成结果（带版本区间标记），checks 为各客户端模块的 check(生成结果)（返回问题列表），两者的键都是注册表 id；
 * prev 为上一版的计数（可空）。返回 {ok, reasons[]}。
 * check 分为两部分时（带 lines 与 each，见 readback.js 的 splitCheck），与上下文无关的逐行检查 lines 对去掉标记的整份原文只做一次
 * （其中的行覆盖所有版本区间），跨行检查 each 逐个版本区间做；否则整个 check 逐个版本区间做。
 */
export function selfCheck(model, outputs, checks, prev) {
  const reasons = [];
  // 1) 每个被导出策略组的成员都能找到定义
  const { needGroups } = computeClosure(model);
  const missing = [];
  for (const gname of needGroups) {
    for (const m of groupMembers(model, model.groups.get(gname))) {
      if (builtinName(m) || model.groups.has(m) || model.proxies.has(m)) continue;
      if (!missing.includes(m)) missing.push(m);
    }
  }
  if (missing.length) reasons.push(missing.length + ' 个策略组成员缺少定义（如「' + missing.slice(0, 3).join('」「') + '」）');
  // 2) 节点数骤降（按 Surge 托管配置计）
  const surge = outputs.surge;
  const lastNodes = prev && prev.byTarget && prev.byTarget.surge ? prev.byTarget.surge.nodes : 0;
  if (lastNodes && surge.nodeCount < lastNodes / 2) reasons.push('节点数由 ' + lastNodes + ' 降至 ' + surge.nodeCount + '，降幅超过 50%');
  if (surge.nodeCount === 0 && model.proxies.size > 0) reasons.push('无可导出的节点');
  // 3) Surge 托管配置中被规则引用的策略组不能是空的；其他客户端的空策略组只写进导出报告
  const empty = model.report.groups.filter(x => x.target === 'surge' && x.reason === REASON.empty).map(x => x.item);
  const ruled = new Set();
  const walk = r => { if (r.policy) ruled.add(r.policy); (r.subs || []).forEach(walk); };
  model.rules.forEach(walk);
  const emptyRuled = Array.from(new Set(empty.filter(n => ruled.has(n))));
  if (emptyRuled.length) reasons.push('以下被规则引用的策略组无可用成员：' + emptyRuled.join('、'));
  // 4) 各客户端的回读检查：逐个版本区间检查（见 versionsOf 与 check 的两部分），任何一个区间不通过都不发布；
  //    只在部分区间出现的问题注明区间
  for (const [id, out] of Object.entries(outputs)) {
    const check = checks[id], vs = versionsOf(out), found = new Map();
    const add = (r, v) => { if (!found.has(r)) found.set(r, []); found.get(r).push(v); };
    if (check.lines) for (const r of check.lines(mapTexts(out, unmark))) vs.forEach(v => add(r, v));
    for (const v of vs) for (const r of (check.each || check)(outputAt(out, v))) add(r, v);
    for (const [r, at] of found) {
      const where = at.length < vs.length ? '（' + at.map(v => rangeText(vs, v, x => versionText(id, x))).join('、') + '）' : '';
      reasons.push(titleOf(id) + ' 配置' + r + where);
    }
  }
  return { ok: reasons.length === 0, reasons };
}
