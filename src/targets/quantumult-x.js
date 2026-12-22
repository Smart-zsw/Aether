/**
 * Quantumult X。它无法在配置中指定自动更新地址：主配置由用户下载，节点与规则作为远程资源（server_remote、filter_remote）随 Surge 自动更新。
 * 主配置包含 [general]、[dns]、[policy]、资源列表，以及第一个规则集之前的规则与 final（[filter_local]）；
 * 节点资源与其余规则的资源都由 Aether 提供。依据 Quantumult X 1.9.0。
 * Quantumult X 先匹配 [filter_local]、再按顺序匹配 [filter_remote]，因此第一个规则集之前的普通规则写在本地，之后的按原顺序写成远程资源。
 * 用到分级特性（见 features.js，如 Hysteria2）的节点、它们所在的资源、成员全是这类节点的策略组，以及显式引用它们的策略组与规则
 * 按版本区间写出（见 gates.js 的 policyGates），应答时按客户端的版本渲染；规则段按行标记，同一份规则段应答时按版本渲染（见 serve.js）。
 */
import { getGP } from '../surge/model.js';
import { kvGet } from '../surge/parse.js';
import { bool, compareVersion, splitTop, unq } from '../util/text.js';
import { hostPort } from '../util/uri.js';
import { encodeBase64 } from '../util/base64.js';
import { compileRegex } from '../nodes/ops/regex.js';
import { nodeToQuantumultX } from '../nodes/produce/quantumult-x.js';
import { parseQuantumultXLine } from '../nodes/parse/quantumult-x.js';
import { normalizeNode } from '../nodes/model.js';
import { convertRuleset, hasNr, parseQuantumultXRule, quantumultXLine, quantumultXPairs } from './rules.js';
import { TARGETS, fileOf } from './registry.js';
import { titlesText } from './features.js';
import { countsAt, gate, policyGates, spanOf } from './gates.js';
import {
  UNREADABLE, checkRuleset, controlCheck, eachLine, isRemoteUrl, issues, lineNo, nameTable, quantumultXRowPolicy, splitCheck,
} from './readback.js';
import { REASON } from './reason.js';
import {
  aetherUrl, claimNames, convertNode, dnsServers, eachRule, encryptedDnsBy, exportNodes, fixName, groupPolicies, groupTiming, headerComment,
  hostEntries, ipv6On, isRulesetRule, isSubnetGroup, namer, ownGates, policyMapper, reportGated, reportGroup, reportRewrites, ruleSplitter,
  rulesetNames, rulesetRefs, shortRule, subnetDefault, subnetEntries, testTimeout, tunExcluded,
} from './common.js';

const ID = 'quantumult-x';
const NODES = 'quantumult-x-nodes';
/** 用到分级特性的节点（Hysteria2 节点）所在的资源：早于门槛的版本遇到其中一行就把整份资源判为无效。 */
const NODES_HY2 = 'quantumult-x-nodes-hysteria2';
/** 内置策略的对应关系：Surge 的 DIRECT、REJECT 对应 direct、reject，其他拒绝类策略按 reject 处理（见 builtinPolicy）。 */
const BUILTINS = { DIRECT: 'direct', REJECT: 'reject' };
/** Quantumult X 的内置策略名，节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(['direct', 'proxy', 'reject', 'reject-200', 'reject-img', 'reject-dict', 'reject-array']);
const RES = ', update-interval=86400, opt-parser=false, enabled=true';
/** 参数与策略组成员都以逗号分隔，且没有引号写法。 */
const fix = fixName(',=');

/**
 * 生成主配置与两份节点资源（带版本区间标记）。返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, rs, extra, entries, features}，
 * extra 以附属文件的 id 为键给出节点资源的内容：用到分级特性的节点（Hysteria2 节点）单独一份，这份资源在主配置中的引用标上覆盖其中各行的区间；
 * 计数按最新版本计，entries 为各计数对应的带标记的行（按版本计数见 gates.js 的 countsAt），features 为用到的分级特性。
 */
export function buildQuantumultX(model, opts = {}) {
  const names = namer(RESERVED, fix, n => model.groups.has(n));
  const { exported, outs, needs, needGroups } = exportNodes(model, opts, ID, (p, override, alias) => {
    if (p.params.some(([k]) => k === 'underlying-proxy')) return { skip: '不支持前置代理（链式代理）' };
    return convertNode(p, override, nodeToQuantumultX, alias);
  });
  claimNames(names, model, exported, needGroups);
  const policy = policyMapper(model, BUILTINS, n => exported.has(n) || needGroups.has(n), names.of);
  const own = ownGates(ID, exported, needs, names);
  const nodeGate = n => own.has(n) ? own.get(n).at : '';
  const features = reportGated(model, ID, exported, names, own, nodeGate);
  const groups = groupLines(model, exported, needGroups, names, policy, own, nodeGate);
  const rules = ruleSections(model, policy, groups.gates);
  reportRewrites(model, ID);

  const out = [headerComment('第一个规则集之前的规则与 final 在本配置中；节点与其余规则为远程资源，会自动更新；策略组有变化或 Quantumult X 升级后需要重新下载本配置。'), ''];
  out.push('[general]', ...generalLines(model), '');
  out.push('[dns]', ...dnsLines(model), '');
  out.push('[policy]', ...groups.lines, '');
  const rows = Array.from(exported, n => ({ at: nodeGate(names.of(n)), line: outs.get(n) + ', tag=' + names.of(n) }));
  const gated = rows.filter(r => r.at).map(r => gate(r.at, '', r.line));
  const rest = rows.filter(r => !r.at).map(r => r.line);
  out.push('[server_remote]', aetherUrl(fileOf(NODES)) + ', tag=Aether 节点' + RES);
  if (gated.length) { const r = spanOf(gated); out.push(gate(r.from, r.to, aetherUrl(fileOf(NODES_HY2)) + ', tag=Aether 节点 Hysteria2' + RES)); }
  out.push('');
  out.push('[filter_remote]', ...rules.remote, '');
  out.push('[rewrite_remote]', '', '[server_local]', '', '[filter_local]', ...rules.local, '', '[rewrite_local]', '', '[mitm]', '');
  const join = l => l.length ? l.join('\n') + '\n' : '';
  const entries = { nodeCount: rest.concat(gated), groupCount: groups.lines, ruleCount: rules.local.concat(rules.remote) };
  return Object.assign({
    text: out.join('\n'), rulesetCount: rules.used.size, rs: rules.refs.dump(),
    extra: { [NODES]: join(rest), [NODES_HY2]: join(gated) }, entries, features,
  }, countsAt(entries, Infinity));
}

/**
 * 只按名称从全部节点中筛选的策略组能否写成 server-tag-regex（成员随节点资源更新，不必重新下载主配置）：
 * 正则作用于节点资源中的全部节点，因此导出的节点里不能有外部策略组的节点，改名也不能改变正则的匹配结果。
 * 能写时返回正则匹配到的节点（输出名称），否则返回 null。
 */
function tagRegexMatches(model, g, exported, names) {
  const re = getGP(g, 'policy-regex-filter');
  if (g.members.length || !re || !bool(getGP(g, 'include-all-proxies')) || getGP(g, 'include-other-group') || getGP(g, 'policy-path') || /,/.test(re)) return null;
  let rx;
  try { rx = compileRegex(re, ''); } catch (e) { return null; }
  const matched = [];
  for (const n of exported) {
    if (model.proxies.get(n).external) return null;
    const to = names.of(n);
    if (to !== n && rx.test(n) !== rx.test(to)) return null;
    if (rx.test(to)) matched.push(to);
  }
  return matched;
}

/**
 * [policy]：subnet / ssid 组写成 ssid 组；按名称筛选全部节点的组写成 server-tag-regex（见 tagRegexMatches），它只匹配到分级节点时
 * 在较低版本中没有节点，写进导出报告。own 与 nodeGate(名称) 为分级节点自身的特性与门槛（见 ownGates）；策略组的门槛与各版本区间的写法
 * 见 policyGates，ssid 组的成员为蜂窝网络策略、默认策略与各 SSID 条件的策略：在低于门槛的区间，普通组去掉带门槛的成员，
 * ssid 组中引用它们的条件与默认策略写 reject。返回 {lines（每个策略组的行，不分级的组一行）, gates（policyGates 的结果）}。
 */
function groupLines(model, exported, needGroups, names, policy, own, nodeGate) {
  const rep = model.report, specs = [], members = new Map();
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    const name = names.of(gname);
    const icon = getGP(g, 'icon-url') ? ', img-url=' + getGP(g, 'icon-url') : '';
    if (isSubnetGroup(g)) {
      reportGroup(model, g, ID, 'ssid');
      const def = subnetDefault(model, g, policy, ID, 'reject');
      const keyOf = c => c.cellular ? 'cellular' : c.ssid && !/[,:=]/.test(c.ssid) && c.ssid === c.ssid.trim() ? c.ssid : null;
      const entries = subnetEntries(model, g, policy, ID, keyOf);
      const cell = entries.filter(([k]) => k === 'cellular').map(([, v]) => v).pop() || def;
      const ssids = entries.filter(([k]) => k !== 'cellular');
      const refs = [cell, def].concat(ssids.map(([, v]) => v));
      members.set(name, refs);
      specs.push({ refs, line: kept => {
        const to = v => kept.includes(v) ? v : 'reject';
        return 'ssid = ' + [name, to(cell), to(def)].concat(ssids.map(([k, v]) => k + ':' + to(v))).join(', ') + icon;
      } });
      continue;
    }
    const type = ({ select: 'static', 'url-test': 'url-latency-benchmark', smart: 'url-latency-benchmark', fallback: 'available',
      'load-balance': bool(getGP(g, 'persistent')) ? 'dest-hash' : 'round-robin' })[g.type];
    if (!type) { rep.groups.push({ item: gname, target: ID, reason: REASON.groupType(g.type) }); continue; }
    reportGroup(model, g, ID, type);
    const t = groupTiming(g);
    const extra = type === 'url-latency-benchmark' ? ', check-interval=' + t.interval + ', tolerance=' + t.tolerance : '';
    const matched = tagRegexMatches(model, g, exported, names);
    if (matched) {
      if (matched.length && matched.every(nodeGate)) {
        const mine = matched.map(n => own.get(n)), low = mine.slice().sort((a, b) => compareVersion(a.at, b.at))[0];
        const what = titlesText(ID, new Set(mine.flatMap(x => x.keys)), '或');
        rep.approx.push({ item: gname, target: ID, reason: REASON.versionRegexGroup(low.since, what) });
      }
      specs.push({ refs: [], line: () => type + ' = ' + name + ', server-tag-regex=' + getGP(g, 'policy-regex-filter') + extra + icon });
      continue;
    }
    const refs = groupPolicies(model, g, policy, ID, 'reject');
    members.set(name, refs);
    specs.push({ refs, line: kept => type + ' = ' + [name].concat(kept).join(', ') + extra + icon });
  }
  const gates = policyGates({ nodeGate, groups: members });
  return { lines: specs.flatMap(s => gates.gatedGroup(s.refs, s.line)), gates };
}

/**
 * [filter_local] 与 [filter_remote]：第一个规则集之前的写在本地，之后按原顺序写成远程资源；规则集都由 Aether 转换（每行带策略）。
 * 以带门槛的节点或策略组为策略的规则只在门槛起的区间写出（gates 见 policyGates）：本地规则与规则段里的行逐行标记，规则集整行标记；
 * 规则段不按门槛切分，段名与标识的取法与不分级时相同，段的资源行标上覆盖段内各行的区间（见 spanOf）。
 * final 在低于门槛的区间写 direct。返回 {local, remote, used（引用的规则集）, refs}。
 */
function ruleSections(model, policy, gates) {
  const rep = model.report;
  const refs = rulesetRefs(model);
  const used = new Set();
  const setName = rulesetNames(model);
  const split = ruleSplitter(fix, (rows, tag) => { const r = spanOf(rows); return gate(r.from, r.to, refs.segment(ID, rows) + ', tag=' + tag + RES); });
  let noResolve = 0;
  const final = eachRule(model, ID, policy, (r, pol) => {
    if (hasNr(r)) noResolve++;
    if (isRulesetRule(r)) {
      const line = rulesetLine(model, refs, r, pol);
      if (!line) return;
      used.add(r.value);
      // 不带 fallback 时 gatedPolicy 只给出一行
      split.ruleset(tag => gates.gatedPolicy(pol, line(tag(setName(r.value))))[0]);
      return;
    }
    const x = quantumultXPairs(r);
    if (!x) { rep.rules.push({ item: shortRule(r), target: ID, reason: REASON.unsupportedRule }); return; }
    if (x.partial) rep.approx.push({ item: shortRule(r), target: ID, reason: REASON.orPartial });
    const rows = x.pairs.flatMap(p => gates.gatedPolicy(pol, quantumultXLine(p, pol)));
    split.rule(r, rows, rows);
  });
  split.end();
  split.local.push(...gates.gatedPolicy(final || 'direct', 'final, ' + (final || 'direct'), 'final, direct'));
  if (noResolve) rep.other.push({ item: 'no-resolve', target: ID, reason: '不支持 no-resolve，' + noResolve + ' 条规则引用处的 no-resolve 已去掉' });
  rep.other.push({ item: '分流匹配优化', target: ID, reason: '默认按规则类型的精确度匹配；需要与 Surge 的顺序一致时，在设置中关闭「分流匹配优化」' });
  return { local: split.local, remote: split.remote, used, refs };
}

/** 规则集的远程资源行：返回 (标签) → 资源行；内容不可用时无法转换，返回 null。LAN 使用内置的 FILTER_LAN。 */
function rulesetLine(model, refs, r, pol) {
  if (r.value === 'LAN') return tag => 'FILTER_LAN, tag=' + tag + ', force-policy=' + pol + ', enabled=true';
  const ref = refs.sourceOf(r.value, r.type === 'DOMAIN-SET');
  if (!ref.src) { model.report.rules.push({ item: shortRule(r), target: ID, reason: REASON.rulesetMissing }); return null; }
  const conv = convertRuleset(ID, ref.src, { resolve: refs.resolve, policy: pol });
  if (conv.dropped) model.report.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetDropped(conv.dropped) });
  const url = refs.url(ID, ref.id, encodeBase64(pol, true));
  return tag => url + ', tag=' + tag + ', force-policy=' + pol + RES;
}

function generalLines(model) {
  const get = k => kvGet(model.general, k);
  const out = [];
  if (get('proxy-test-url')) out.push('server_check_url = ' + get('proxy-test-url'));
  if (get('internet-test-url')) out.push('network_check_url = ' + get('internet-test-url'));
  const timeout = testTimeout(model);
  if (timeout) out.push('server_check_timeout = ' + Math.min(5000, Math.round(timeout * 1000)));
  const ex = tunExcluded(model);
  if (ex) out.push('excluded_routes = ' + ex);
  const real = splitTop(get('always-real-ip') || '').map(unq).filter(h => h && h[0] !== '-');
  if (real.length) out.push('dns_exclusion_list = ' + real.join(', '));
  out.push('fallback_udp_policy = ' + (/^direct$/i.test(get('udp-policy-not-supported-behaviour') || '') ? 'direct' : 'reject'));
  return out;
}

function dnsLines(model) {
  const out = [];
  const plain = dnsServers(model);
  const enc = encryptedDnsBy(model, ID, { https: 'doh', h3: 'doh3', quic: 'doq' });
  // DoH3 写成 https 地址并开启 prefer-doh3
  if (enc.doh3) out.push('prefer-doh3');
  if (plain.length && !plain.some(x => /^system$/i.test(x))) out.push('no-system');
  if (!ipv6On(model)) out.push('no-ipv6');
  for (const s of plain) if (!/^system$/i.test(s)) out.push('server = ' + s);
  const doh = (enc.doh || []).concat((enc.doh3 || []).map(u => u.replace(/^h3:/i, 'https:')));
  if (doh.length) out.push('doh-server = ' + doh.join(', '));
  if (enc.doq) out.push('doq-server = ' + enc.doq.join(', '));
  return out.concat(hostDnsLines(model));
}

/**
 * [Host] 条目（sample.conf 的 [dns]）：DNS 映射写成 server / doh-server / doq-server，地址映射写成 address，域名映射写成 alias。
 * 别名不能指定 DNS 服务器，别名后的 server: 转为给别名目标指定（/别名目标/），写进报告。
 */
function hostDnsLines(model) {
  const rep = model.report, out = [];
  const dnsFor = (key, servers) => {
    for (const s of servers) {
      if (/^https:\/\//i.test(s)) out.push('doh-server = /' + key + '/' + s);
      else if (/^quic:\/\//i.test(s)) out.push('doq-server = /' + key + '/' + s);
      else if (/^(system|[\d.]+(:\d+)?|\[[0-9a-f:]+\](:\d+)?)$/i.test(s)) out.push('server = /' + key + '/' + s);
      else rep.other.push({ item: '[Host] ' + key, target: ID, reason: '不支持这种 DNS 服务器写法' });
    }
  };
  for (const kv of hostEntries(model, ID, false)) {
    const key = kv.key, v = kv.parsed, item = '[Host] ' + key;
    if (v.ip) {
      for (const x of v.ip) {
        if (/^127\./.test(x)) rep.other.push({ item, target: ID, reason: '不允许映射到 127.0.0.1，请改用 reject 规则' });
        else out.push('address = /' + key + '/' + hostPort(x));
      }
    } else if (v.alias) {
      out.push('alias = /' + key + '/' + v.alias);
      if (v.servers) { rep.approx.push({ item, target: ID, reason: '别名不能指定 DNS 服务器，转为给别名目标指定' }); dnsFor(v.alias, v.servers); }
    } else if (v.servers) dnsFor(key, v.servers);
    else rep.other.push({ item, target: ID, reason: '不支持这种映射写法' });
  }
  return out;
}

const GROUP_TYPES = new Set(['static', 'available', 'round-robin', 'dest-hash', 'url-latency-benchmark', 'ssid']);
const fields = ln => ln.split(',').map(x => x.trim());
const kvOf = f => Object.fromEntries(f.map(x => [x.slice(0, x.indexOf('=')).trim(), x.slice(x.indexOf('=') + 1).trim()]));

/** 节点行的回读：能按 Quantumult X 写法解析为节点时返回标签（tag，写在行尾），否则返回 null。 */
function nodeTag(ln) {
  const i = ln.lastIndexOf(', tag=');
  try { if (i < 0) return null; normalizeNode(parseQuantumultXLine(ln)); } catch (e) { return null; }
  return ln.slice(i + 6).trim();
}

/** 节点资源的问题前缀（id 为附属文件的 id）。 */
const resourceTitle = id => '节点资源「' + fileOf(id).split('/').pop() + '」';

/** 节点资源的回读：每一行都须能读回（见 nodeTag），标签登记到名称表。行号按资源自身计。返回节点数。 */
function readNodes(text, names, bad, title) {
  let n = 0;
  eachLine(text, (sec, ln, no) => {
    const tag = nodeTag(ln);
    if (tag === null) { bad.add(title + UNREADABLE, lineNo(no)); return; }
    n++;
    names.define(tag);
  });
  return n;
}

/**
 * 发布前检查 check(生成结果)：逐行检查为主配置与节点资源中的控制字符（见 controlCheck）；跨行检查为 [server_remote] 列出的节点资源与
 * [server_local] 逐行读回，节点数与生成时一致；[policy] 各组的成员为已定义的节点、策略组或内置策略
 * （server-tag-regex 的组按名称匹配，不检查成员）；[filter_local] 的规则与 [filter_remote] 中由 Aether 提供的规则按 parseQuantumultXRule 读回，
 * 这些规则的策略与 force-policy 须已定义；规则资源的地址见 checkRuleset；有 final。
 */
export const check = splitCheck(out => controlCheck(out, resourceTitle), checkRefs);

function checkRefs(out) {
  const bad = issues();
  const names = nameTable(RESERVED);
  const resources = new Map(TARGETS.filter(t => t.aux === ID).map(t => [aetherUrl(t.file), t]));
  let nodes = 0, groups = 0, final = false;
  eachLine(out.text, (sec, ln, no) => {
    const unreadable = () => bad.add(UNREADABLE, lineNo(no));
    const f = fields(ln);
    if (sec === 'server_remote') {
      const t = resources.get(f[0]);
      if (t) nodes += readNodes((out.extra || {})[t.id] || '', names, bad, resourceTitle(t.id));
      else if (!isRemoteUrl(f[0])) bad.add('有无效的资源地址', lineNo(no));
    } else if (sec === 'server_local') {
      const tag = nodeTag(ln);
      if (tag === null) { unreadable(); return; }
      nodes++;
      names.define(tag);
    } else if (sec === 'policy') {
      const e = ln.indexOf('=');
      const type = e > 0 ? ln.slice(0, e).trim() : '';
      const g = fields(ln.slice(e + 1));
      if (!GROUP_TYPES.has(type) || !g[0]) { unreadable(); return; }
      groups++;
      names.define(g[0]);
      if (g.some(x => /^server-tag-regex\s*=/.test(x))) return;
      const members = g.slice(1).filter(x => !x.includes('='));
      if (type === 'ssid') {
        // 蜂窝网络策略、默认策略，之后为「SSID:策略」（SSID 中没有冒号）
        if (members.length < 2) { unreadable(); return; }
        members.forEach((x, k) => names.ref(k < 2 ? x : x.slice(x.indexOf(':') + 1)));
        return;
      }
      if (!members.length || members.some(x => !x)) { unreadable(); return; }
      members.forEach(names.ref);
    } else if (sec === 'filter_local') {
      if (f[0] === 'final') {
        if (f.length !== 2 || !f[1]) { unreadable(); return; }
        final = true;
        names.ref(f[1]);
        return;
      }
      const r = parseQuantumultXRule(ln);
      if (!r) { bad.add('使用了不支持的规则', lineNo(no) + '（' + f[0] + '）'); return; }
      names.ref(r.policy);
    } else if (sec === 'filter_remote') {
      if (f.slice(1).some(x => x.indexOf('=') <= 0)) { unreadable(); return; }
      const kv = kvOf(f.slice(1));
      if (kv['force-policy']) names.ref(kv['force-policy']);
      if (f[0] !== 'FILTER_LAN') checkRuleset(f[0], [ID], out.rs, bad, no, row => names.ref(quantumultXRowPolicy(row)));
    }
  });
  names.report(bad);
  const reasons = bad.list();
  if (nodes !== out.nodeCount) reasons.push('回读校验失败：节点数不一致');
  if (groups !== out.groupCount) reasons.push('回读校验失败：策略组数不一致');
  if (!final) reasons.push('缺少 final 规则');
  return reasons;
}
