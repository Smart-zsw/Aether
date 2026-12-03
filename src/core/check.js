import { buildModel, computeClosure, groupMembers } from '../surge/model.js';
import { builtinName, parseGroupLine, parseProxyLine, splitSections } from '../surge/parse.js';
import { toMihomo } from '../targets/mihomo.js';
import { toSurge } from '../targets/surge.js';
import { isComment, lines } from '../util/text.js';
import { checkYaml } from '../util/yaml.js';
import { produceUriList } from '../nodes/produce/uri.js';

// ───────────────────────────── 自检 ─────────────────────────────

/**
 * 发布前自检。返回 {ok, reasons[]}。
 * prev = 上一版的计数（可空）。
 */
export function selfCheck(model, surgeOut, mihomoOut, prev) {
  const reasons = [];
  // 1) 每个被导出分组的成员都能找到定义
  const { needGroups } = computeClosure(model);
  const missing = [];
  for (const gname of needGroups) {
    const g = model.groups.get(gname);
    for (const m of groupMembers(model, g)) {
      if (builtinName(m) || model.groups.has(m) || model.proxies.has(m)) continue;
      if (!missing.includes(m)) missing.push(m);
    }
  }
  if (missing.length) reasons.push(missing.length + ' 个策略组成员缺少定义（如「' + missing.slice(0, 3).join('」「') + '」）');
  // 2) 节点数骤降
  if (prev && prev.nodes && surgeOut.nodeCount < prev.nodes / 2) reasons.push('节点数由 ' + prev.nodes + ' 降至 ' + surgeOut.nodeCount + '，降幅超过 50%');
  if (surgeOut.nodeCount === 0 && model.proxies.size > 0) reasons.push('无可导出的节点');
  // 3) 被规则引用的分组不能是空的
  const empty = model.report.groups.filter(x => /REJECT/.test(x.reason)).map(x => x.name);
  const ruled = new Set();
  const walk = r => { if (r.policy) ruled.add(r.policy); (r.subs || []).forEach(walk); };
  model.rules.forEach(walk);
  const emptyRuled = Array.from(new Set(empty.filter(n => ruled.has(n))));
  if (emptyRuled.length) reasons.push('以下被规则引用的策略组无可用成员：' + emptyRuled.join('、'));
  // 4) 回读检查
  const ye = checkYaml(mihomoOut.text);
  if (ye.length) reasons.push('mihomo 配置第 ' + ye.slice(0, 3).join('、') + ' 行格式校验失败');
  const back = splitSections(surgeOut.text);
  const backNodes = lines(back['Proxy']).filter(l => !isComment(l)).map(parseProxyLine).filter(Boolean);
  if (backNodes.length !== surgeOut.nodeCount) reasons.push('Surge 配置回读校验失败：节点数不一致');
  const backGroups = lines(back['Proxy Group']).filter(l => !isComment(l)).map(parseGroupLine).filter(Boolean);
  if (backGroups.length !== surgeOut.groupCount) reasons.push('Surge 配置回读校验失败：策略组数不一致');
  if (!/^FINAL,/m.test(back['Rule'] || '')) reasons.push('Surge 配置缺少 FINAL 规则');
  if (!/^\s+- "MATCH,/m.test(mihomoOut.text)) reasons.push('mihomo 配置缺少 MATCH 规则');
  return { ok: reasons.length === 0, reasons };
}

/** 一次完整生成（纯函数，便于测试）。 */
export function generate(input, opts) {
  opts = opts || {};
  const model = buildModel(input);
  const surge = toSurge(model, opts);
  const mihomo = toMihomo(model, opts);
  const v2ray = produceUriList(mihomo.allNodes);
  for (const x of v2ray.skipped) model.report.nodes.push({ name: x.name, target: 'V2Ray', reason: x.reason });
  const check = selfCheck(model, surge, mihomo, opts.prev);
  return { model, surge, mihomo, v2ray: { text: v2ray.text, nodeCount: mihomo.allNodes.length - v2ray.skipped.length }, check, report: model.report };
}
