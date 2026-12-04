/** 发布前自检：策略组引用、节点数量变化、被规则引用的空策略组，以及各客户端模块各自的回读检查。 */
import { computeClosure, groupMembers } from '../surge/model.js';
import { builtinName } from '../surge/parse.js';
import { titleOf } from '../targets/registry.js';
import { REASON } from '../targets/reason.js';

/**
 * 发布前自检。outputs 为各客户端的生成结果，checks 为各客户端模块的 check(生成结果)（返回问题列表），两者的键都是注册表 id；
 * prev 为上一版的计数（可空）。返回 {ok, reasons[]}。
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
  // 4) 各客户端的回读检查
  for (const [id, out] of Object.entries(outputs)) {
    for (const r of checks[id](out)) reasons.push(titleOf(id) + ' 配置' + r);
  }
  return { ok: reasons.length === 0, reasons };
}
