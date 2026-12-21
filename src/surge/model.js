import { builtinName, getParam, parseGroupLine, parseHostValue, parseKV, parseProxyLine, parseRule, setParam, splitSections } from './parse.js';
import { bool, isComment, lines, splitTop, unq } from '../util/text.js';
import { compileRegex } from '../nodes/ops/regex.js';

// ───────────────────────────── 中间模型 ─────────────────────────────

/**
 * 由采集结果建模。
 * input = {
 *   sections: {段名: 文本},
 *   resolvedGroups: {组名: [{name, isGroup}]},     // 来自 /v1/policy_groups
 *   externalLists: {组名: {text} | {failed: true}}, // policy-path 列表内容；failed 表示采集时已在警告中说明取不到的原因
 *   rulesets: {URL: {text}},                       // 远程规则集内容；内联规则集取自 sections 的 [Ruleset …] 段
 * }
 */
export function buildModel(input) {
  const S = input.sections;
  const report = newReport();
  const general = parseKV(S['General'] || '');
  const proxies = new Map();
  const proxyOrder = [];
  for (const ln of lines(S['Proxy'])) {
    if (isComment(ln)) continue;
    const p = parseProxyLine(ln);
    if (!p) { report.warn.push('已跳过无法解析的节点定义'); continue; }
    if (p.name.toUpperCase() === 'DIRECT') continue;
    if (proxies.has(p.name)) continue;
    proxies.set(p.name, p); proxyOrder.push(p.name);
  }
  const groups = new Map();
  const groupOrder = [];
  for (const ln of lines(S['Proxy Group'])) {
    if (isComment(ln)) continue;
    const g = parseGroupLine(ln);
    if (!g) continue;
    groups.set(g.name, g); groupOrder.push(g.name);
  }
  // 外部策略组的节点
  for (const gname of groupOrder) {
    const g = groups.get(gname);
    const path = getGP(g, 'policy-path');
    if (!path) continue;
    const ext = (input.externalLists || {})[gname];
    if (!ext || ext.text == null) {
      if (!(ext && ext.failed)) report.warn.push('外部策略组「' + gname + '」的策略列表暂不可用');
      continue;
    }
    for (const p of parseExternalList(ext.text, g, proxies)) {
      if (!proxies.has(p.name)) { proxies.set(p.name, p); proxyOrder.push(p.name); }
    }
  }
  const rules = [];
  for (const ln of lines(S['Rule'])) {
    if (isComment(ln)) continue;
    const r = parseRule(ln, true);
    if (r) rules.push(r);
  }
  const keystore = parseKV(S['Keystore'] || '');
  const host = parseKV(S['Host'] || '');
  for (const kv of host) kv.parsed = parseHostValue(kv.value);
  const wireguard = {};
  const inlineRulesets = {};
  for (const name of Object.keys(S)) {
    let m = /^WireGuard\s+(.+)$/.exec(name);
    if (m) wireguard[m[1].trim()] = parseKV(S[name]);
    m = /^Ruleset\s+(.+)$/.exec(name);
    if (m) inlineRulesets[m[1].trim()] = S[name];
  }
  return {
    general, proxies, proxyOrder, groups, groupOrder, rules, keystore, host, wireguard, inlineRulesets,
    resolved: input.resolvedGroups || {}, rulesets: input.rulesets || {}, sections: S, report,
  };
}
export function getGP(g, k) { for (let i = g.params.length - 1; i >= 0; i--) if (g.params[i][0] === k) return g.params[i][1]; return undefined; }

/** policy-path 列表：只取 [Proxy] 段（若是完整配置），再按 筛选 → 前缀 → 修改 处理。 */
function parseExternalList(text, g, existing) {
  let body = String(text);
  if (/^\s*\[Proxy\]\s*$/m.test(body)) body = splitSections(body)['Proxy'] || '';
  const filter = getGP(g, 'policy-regex-filter');
  const prefix = getGP(g, 'external-policy-name-prefix') || '';
  const modifier = getGP(g, 'external-policy-modifier');
  const re = filter ? icuRegex(filter) : null;
  const mods = modifier ? splitTop(modifier).map(x => { const i = x.indexOf('='); return i > 0 ? [x.slice(0, i).trim().toLowerCase(), unq(x.slice(i + 1))] : null; }).filter(Boolean) : [];
  const out = [], seen = new Set();
  for (const ln of lines(body)) {
    if (isComment(ln)) continue;
    const p = parseProxyLine(ln);
    if (!p) continue;
    if (builtinName(p.name)) continue;
    if (re && !re.test(p.name)) continue;
    p.name = prefix + p.name;
    if (existing.has(p.name) || seen.has(p.name)) continue;
    for (const [k, v] of mods) setParam(p, k, v);
    p.external = g.name;
    seen.add(p.name);
    out.push(p);
  }
  return out;
}

/** Surge 的正则基于 ICU；常见写法与 JS 兼容，(?i) 前缀转为 i 标志，默认区分大小写。写法无效时返回 null。 */
function icuRegex(s) {
  try { return compileRegex(s, ''); } catch (e) { return null; }
}

function newReport() {
  return { nodes: [], groups: [], rules: [], rulesets: [], other: [], warn: [], approx: [] };
}

// ───────────────────────────── 可达性闭包 ─────────────────────────────

/** 计算需要导出的策略组与节点。 */
export function computeClosure(model) {
  const needGroups = new Set(), needNodes = new Set();
  const visitPolicy = name => {
    if (!name || builtinName(name)) return;
    if (model.groups.has(name)) {
      if (needGroups.has(name)) return;
      needGroups.add(name);
      const g = model.groups.get(name);
      for (const m of groupMembers(model, g)) visitPolicy(m);
      const up = getGP(g, 'underlying-proxy');
      if (up) visitPolicy(up);
      if (g.type === 'subnet' || g.type === 'ssid') {
        const d = getGP(g, 'default'); if (d) visitPolicy(d);
        for (const [, v] of g.subnet) visitPolicy(v);
      }
      return;
    }
    if (model.proxies.has(name)) {
      if (needNodes.has(name)) return;
      needNodes.add(name);
      const up = getParam(model.proxies.get(name), 'underlying-proxy');
      if (up) visitPolicy(up);
    }
  };
  for (const gname of model.groupOrder) {
    const g = model.groups.get(gname);
    if (!bool(getGP(g, 'hidden'))) visitPolicy(gname);
  }
  const walkRule = r => {
    if (r.policy) visitPolicy(r.policy);
    if (r.subs) r.subs.forEach(walkRule);
  };
  model.rules.forEach(walkRule);
  return { needGroups, needNodes };
}

/**
 * 剔除前置代理不可用的节点，直到不再变化（前置可以成链）。names 为导出集合（原地修改）；
 * upstreamOf(name) 返回前置代理名，isOk(name) 判断前置是否可用，onDrop(name, up) 记录原因。
 */
export function pruneByUpstream(names, upstreamOf, isOk, onDrop) {
  for (let changed = true; changed;) {
    changed = false;
    for (const name of names) {
      const up = upstreamOf(name);
      if (up && !isOk(up)) { names.delete(name); changed = true; onDrop(name, up); }
    }
  }
}

/** 策略组成员：优先用 Surge 解析好的结果（含外部节点、正则筛选与 include），没有时退回配置文本。 */
export function groupMembers(model, g) {
  const res = model.resolved[g.name];
  if (Array.isArray(res) && res.length) {
    const up = getGP(g, 'underlying-proxy');
    const out = [];
    for (const m of res) {
      let n = m.name;
      if (up) { const mm = /^(.*) \(via (.+)\)$/.exec(n); if (mm && mm[2] === up) n = mm[1]; }
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }
  if (g.type === 'subnet' || g.type === 'ssid') {
    const out = [];
    const d = getGP(g, 'default'); if (d) out.push(d);
    for (const [, v] of g.subnet) if (!out.includes(v)) out.push(v);
    return out;
  }
  return emulateMembers(model, g, new Set());
}

/**
 * 按手册的规则自行展开成员（Surge 没给出解析结果时的兜底）：
 * 显式成员 → include-other-group → include-all-proxies → policy-path；正则只作用于引入的成员；重名保留第一个。
 */
export function emulateMembers(model, g, seen) {
  if (seen.has(g.name)) return [];
  seen.add(g.name);
  const out = g.members.slice();
  const push = n => { if (!out.includes(n)) out.push(n); };
  const f = getGP(g, 'policy-regex-filter');
  const re = f ? icuRegex(f) : null;
  const pass = n => !re || re.test(n);
  const inc = getGP(g, 'include-other-group');
  if (inc) {
    for (const other of splitTop(inc).map(unq).filter(Boolean)) {
      const og = model.groups.get(other);
      if (!og) continue;
      const res = model.resolved[other];
      // seen 只记录当前展开路径（用于防止循环引用），每个子策略组各用一份，兄弟策略组之间互不影响
      const mem = Array.isArray(res) && res.length ? res.map(m => m.name) : emulateMembers(model, og, new Set(seen));
      mem.filter(pass).forEach(push);
    }
  }
  if (bool(getGP(g, 'include-all-proxies'))) {
    for (const n of model.proxyOrder) { const p = model.proxies.get(n); if (!p.external && pass(n)) push(n); }
  }
  if (getGP(g, 'policy-path')) {
    for (const n of model.proxyOrder) if (model.proxies.get(n).external === g.name) push(n);
  }
  return out;
}
