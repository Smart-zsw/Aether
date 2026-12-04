/**
 * Clash 格式（Clash 与 Stash 共用）：节点对象列表、策略组、rule-providers 的名称与缓存、规则、dns 与 hosts、YAML 输出，以及发布前检查。
 * 两者的差别由调用方以参数传入：规则写法（expr）、策略组的附加字段（extra）、provider 的生成方式与保留名。
 */
import { getGP, pruneByUpstream } from '../surge/model.js';
import { LOGICAL, kvGet } from '../surge/parse.js';
import { bool, lines, toAsciiDomain } from '../util/text.js';
import { checkYaml, j } from '../util/yaml.js';
import { hasNr } from './rules.js';
import { REASON } from './reason.js';
import {
  dnsServers, eachRule, encryptedDns, groupPolicies, groupTiming, hostEntries, isRulesetRule, reportGroup, rulesetNames, shortRule,
  uniqueNamer,
} from './common.js';

/** 内置策略：DIRECT、REJECT、REJECT-DROP，其他拒绝类策略按 REJECT 处理（见 builtinPolicy）。 */
export const CLASH_BUILTINS = { DIRECT: 'DIRECT', REJECT: 'REJECT', 'REJECT-DROP': 'REJECT-DROP' };

/**
 * 节点对象列表：先把前置代理（dialer-proxy）映射不到的节点从 exported 中去掉（可成链，直到没有变化），
 * 策略组与规则因此不会引用被去掉的节点；其余节点改用输出名称，dialer-proxy 换成前置代理的输出写法。
 */
export function clashProxies(model, exported, outs, names, policy, target) {
  pruneByUpstream(exported, n => outs.get(n)['dialer-proxy'], d => policy(d) !== null,
    (n, d) => model.report.nodes.push({ item: n, target, reason: REASON.upstream(d) }));
  return Array.from(exported, n => {
    const o = Object.assign({}, outs.get(n), { name: names.of(n) });
    if (o['dialer-proxy']) o['dialer-proxy'] = policy(o['dialer-proxy']);
    return o;
  });
}

/**
 * 策略组设置了前置代理时，组内每个节点复制一份经前置代理连接的副本，名为「节点名（经 前置名）」，两者都用输出名称；
 * 同一节点与前置的组合只复制一次，副本追加在 proxies 末尾。返回 (成员输出名列表, 前置输出名) → 替换后的成员列表。
 */
export function clashViaCopier(proxies, names) {
  const byName = new Map(proxies.map(o => [o.name, o])), made = new Map();
  return (members, via) => members.map(m => {
    const base = byName.get(m);
    if (!base) return m;
    const key = m + '\n' + via;
    if (!made.has(key)) {
      const name = names.fresh(m + '（经 ' + via + '）');
      proxies.push(Object.assign(JSON.parse(JSON.stringify(base)), { name, 'dialer-proxy': via }));
      made.set(key, name);
    }
    return made.get(key);
  });
}

const GROUP_TYPES = { select: 'select', 'url-test': 'url-test', fallback: 'fallback', 'load-balance': 'load-balance', smart: 'url-test' };

/**
 * 策略组。smart 组只保留节点，按 url-test 处理；subnet / ssid 组按 select 处理，默认策略排在首位；成员见 groupPolicies。
 * ctx：{target, policy, names, needGroups, via（见 clashViaCopier）, extra(g, o)}。extra 补充客户端特有的字段
 * （Clash 的测速地址与超时、Stash 的 ssid-policy），在测速间隔等通用字段之前调用。
 */
export function clashGroups(model, ctx) {
  const { target, policy, names, needGroups, via, extra } = ctx;
  const rep = model.report, groups = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    const type = GROUP_TYPES[g.type] || 'select';
    reportGroup(model, g, target, type, { upstream: true, hidden: true });
    const members = g.type === 'smart' ? n => model.proxies.has(n) ? policy(n) : null : policy;
    const o = { name: names.of(gname), type, proxies: groupPolicies(model, g, members, target, 'REJECT') };
    extra(g, o);
    if (type !== 'select') {
      const t = groupTiming(g);
      o.interval = t.interval;
      if (type === 'url-test') o.tolerance = t.tolerance;
      if (type === 'load-balance') o.strategy = bool(getGP(g, 'persistent')) ? 'consistent-hashing' : 'round-robin';
      o.lazy = true;
    }
    if (bool(getGP(g, 'hidden'))) o.hidden = true;
    if (getGP(g, 'icon-url')) o.icon = getGP(g, 'icon-url');
    const up = getGP(g, 'underlying-proxy');
    if (up) {
      const v = policy(up);
      if (v) o.proxies = via(o.proxies, v);
      else rep.groups.push({ item: gname, target, reason: REASON.upstream(up) });
    }
    groups.push(o);
  }
  return groups;
}

/**
 * rule-providers 的名称：用规则集的显示名称；一个规则集按类别拆成多个 provider 时加上类别后缀
 * （-domain、-classical、-ipcidr、-ipcidr-no-resolve）。每个最终名称都单独登记，与已用的名称重复时加序号。
 * 返回 (规则集值, 类别列表) → (类别 → 名称)。
 */
export function clashProviderNames(model) {
  const setName = rulesetNames(model), unique = uniqueNamer();
  return (value, kinds) => {
    const base = setName(value), out = {};
    for (const kind of kinds) out[kind] = unique(kinds.length > 1 ? base + '-' + kind : base);
    return kind => out[kind];
  };
}

/**
 * 规则集引用 → rule-providers 列表 [{name, kind}]（kind 为类别，见 PROVIDER_KINDS）。
 * make(规则) 生成并登记 provider，返回列表，没有可用内容时返回空列表或 null；同一规则集（类型与地址相同）只生成一次，
 * 引用处是否带 no-resolve 由规则行决定（见 providerRule）。返回的函数另有 used：成功引用的规则集（Surge 中的值）。
 */
export function clashRulesetProviders(make) {
  const cache = {}, used = new Set();
  const of = r => {
    const key = r.type + '|' + r.value;
    if (cache[key] === undefined) {
      const list = make(r);
      cache[key] = list && list.length ? list : null;
      if (cache[key]) used.add(r.value);
    }
    return cache[key];
  };
  of.used = used;
  return of;
}

/**
 * 引用一个 provider 的规则（不含策略与 no-resolve）与是否带 no-resolve：ipcidr-no-resolve 类别总是带上；
 * 引用处带 no-resolve 时，除 domain 以外的类别都带上（规则集里的 IP 规则不解析域名）。
 */
function providerRule(r, x) {
  return { expr: 'RULE-SET,' + x.name, nr: x.kind === 'ipcidr-no-resolve' || (hasNr(r) && x.kind !== 'domain') };
}

/** 逻辑规则里嵌套的规则集：拆成多个 provider 时用 OR 合并。nrInline 表示 no-resolve 写在嵌套的引用里。 */
export function clashNestedRuleset(providersOf, nrInline) {
  return r => {
    const list = providersOf(r);
    if (!list) return null;
    const parts = list.map(x => { const p = providerRule(r, x); return p.expr + (nrInline && p.nr ? ',no-resolve' : ''); });
    return parts.length === 1 ? parts[0] : 'OR,(' + parts.map(p => '(' + p + ')').join(',') + ')';
  };
}

/**
 * rules：规则集引用按 providersOf 拆成的 provider 逐个写出；其余规则由 expr(规则, ctx) 转换，no-resolve 放在策略之后，
 * OR 中有子规则被舍弃（ctx.partial）时写进报告。末尾为 MATCH（FINAL 的策略，没有时为 DIRECT）。
 */
export function clashRules(model, target, policy, expr, ctx, providersOf) {
  const rep = model.report, rules = [];
  const skip = (r, reason) => rep.rules.push({ item: shortRule(r), target, reason });
  const final = eachRule(model, target, policy, (r, pol) => {
    if (isRulesetRule(r)) {
      const list = providersOf(r);
      if (!list) return skip(r, REASON.rulesetMissing);
      for (const x of list) { const p = providerRule(r, x); rules.push(p.expr + ',' + pol + (p.nr ? ',no-resolve' : '')); }
      return;
    }
    ctx.partial = false;
    const e = expr(r, ctx);
    if (e === null) return skip(r, REASON.unsupportedRule);
    if (ctx.partial) rep.approx.push({ item: shortRule(r), target, reason: REASON.orPartial });
    if (LOGICAL[r.type]) rules.push(e + ',' + pol);
    else { const m = /^(.*?)(,no-resolve)?$/.exec(e); rules.push(m[1] + ',' + pol + (m[2] || '')); }
  });
  rules.push('MATCH,' + (final || 'DIRECT'));
  return rules;
}

const splitList = v => String(v).split(',').map(x => x.trim()).filter(Boolean);
const h3 = u => /^h3:\/\//i.test(u) ? u.replace(/^h3:/i, 'https:') + '#h3=true' : u;

/**
 * dns 与 hosts：加密 DNS 优先；[Host] 中保留的条目（见 hostEntries）里，DNS 映射写成 nameserver-policy，地址映射写成 hosts。
 */
export function clashDns(model, ipv6, target) {
  const plain = dnsServers(model).filter(x => x.toLowerCase() !== 'system');
  const enc = encryptedDns(model).map(h3);
  const ipOnly = plain.filter(x => /^[\d.]+$|^[0-9a-f:]+$/i.test(x.replace(/^tcp:\/\//, '').replace(/:\d+$/, '')) && !/^tcp:/.test(x));
  const nameserver = enc.length ? enc : (plain.length ? plain : ['223.5.5.5', '119.29.29.29']);
  const filter = ['*.lan', '*.local', '*.localdomain', '+.msftconnecttest.com', '+.msftncsi.com', 'time.*.com', 'ntp.*.com', '+.pool.ntp.org', 'localhost.ptlogin2.qq.com'];
  for (const h of splitList(kvGet(model.general, 'always-real-ip') || '')) {
    if (h[0] === '-') continue;
    const v = h.startsWith('*.') ? '+.' + h.slice(2) : h;
    if (!filter.includes(v)) filter.push(v);
  }
  const policy = {}, hosts = {};
  for (const kv of hostEntries(model, target, false)) {
    let key = kv.key;
    if (key.startsWith('*.')) key = '+.' + key.slice(2);
    key = toAsciiDomain(key);
    const v = kv.value.trim();
    let m;
    if ((m = /^server\s*:\s*(.+)$/i.exec(v))) {
      const servers = splitList(m[1]).filter(x => !/^(system|syslib|force-syslib)$/i.test(x)).map(h3);
      if (servers.length) policy[key] = servers.length === 1 ? servers[0] : servers;
      continue;
    }
    if (/^script:/i.test(v)) continue;
    const parts = splitList(v);
    if (parts.length && parts.every(x => /^[\d.]+$|^[0-9a-f:]+$/i.test(x))) hosts[key] = parts.length === 1 ? parts[0] : parts;
    else if (parts.length === 1 && /^[A-Za-z0-9.-]+$/.test(parts[0])) hosts[key] = toAsciiDomain(parts[0]);
  }
  const dns = {
    enable: true, ipv6, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16', 'fake-ip-filter': filter, 'use-hosts': true,
    'default-nameserver': ipOnly.length ? ipOnly : ['223.5.5.5', '119.29.29.29'], nameserver: nameserver, 'proxy-server-nameserver': nameserver,
  };
  if (Object.keys(policy).length) dns['nameserver-policy'] = policy;
  return { dns, hosts };
}

/**
 * Clash 格式配置 → YAML 文本。doc：{head: [[键, 值]], profile?, sniffer?, dns, hosts, proxies, groups, providers, rules}，
 * profile、sniffer 没有时不写。opts.header 为开头的注释行；opts.inlineProviders 表示 rule-providers 为 inline 写法
 * （{behavior, payload}，payload 逐行写出），否则每个 provider 写成一行对象（{behavior, format, url, interval}）。
 */
export function clashYaml(doc, opts) {
  const out = opts.header.slice();
  for (const [k, v] of doc.head) out.push(k + ': ' + j(v));
  if (doc.profile) out.push('profile: ' + j(doc.profile));
  if (doc.sniffer) out.push('sniffer: ' + j(doc.sniffer));
  out.push('dns: ' + j(doc.dns));
  if (Object.keys(doc.hosts).length) out.push('hosts: ' + j(doc.hosts));
  out.push('proxies:');
  if (!doc.proxies.length) out.push('  []');
  for (const p of doc.proxies) out.push('  - ' + j(p));
  out.push('proxy-groups:');
  if (!doc.groups.length) out.push('  []');
  for (const g of doc.groups) out.push('  - ' + j(g));
  const pk = Object.keys(doc.providers);
  if (pk.length) {
    out.push('rule-providers:');
    for (const k of pk) {
      const p = doc.providers[k];
      if (!opts.inlineProviders) { out.push('  ' + j(k) + ': ' + j(p)); continue; }
      out.push('  ' + j(k) + ':', '    type: inline', '    behavior: ' + p.behavior, '    payload:');
      for (const x of p.payload) out.push('      - ' + j(x));
    }
  }
  out.push('rules:');
  for (const r of doc.rules) out.push('  - ' + j(r));
  out.push('');
  return out.join('\n');
}

/**
 * 引用检查：策略组成员、ssid-policy、节点的 dialer-proxy 与规则的策略须为已定义的节点、策略组或保留名（reserved），
 * 规则引用的规则集须已定义。按生成时的写法逐行读取，返回未定义的名称。
 */
function undefinedRefs(text, reserved) {
  const defined = new Set(reserved), providers = new Set(), refs = [], rules = [];
  let sec = '';
  for (const ln of lines(text)) {
    const top = /^([a-z-]+):/.exec(ln);
    if (top) { sec = top[1]; continue; }
    let m;
    if ((sec === 'proxies' || sec === 'proxy-groups') && (m = /^ {2}- (\{.*\})$/.exec(ln))) {
      const o = JSON.parse(m[1]);
      defined.add(o.name);
      if (o['dialer-proxy']) refs.push(o['dialer-proxy']);
      refs.push(...(o.proxies || []), ...Object.values(o['ssid-policy'] || {}));
    } else if (sec === 'rule-providers' && (m = /^ {2}("(?:[^"\\]|\\.)*"):/.exec(ln))) providers.add(JSON.parse(m[1]));
    else if (sec === 'rules' && (m = /^ {2}- (".*")$/.exec(ln))) rules.push(JSON.parse(m[1]));
  }
  const missing = new Set(refs.filter(n => !defined.has(n)));
  for (const r of rules) {
    const f = r.replace(/,no-resolve$/, '').split(',');
    if (!defined.has(f[f.length - 1])) missing.add(f[f.length - 1]);
    const sets = f[0] === 'RULE-SET' ? [f[1]] : Array.from(r.matchAll(/\(RULE-SET,([^,()]+)(?:,no-resolve)?\)/g), x => x[1]);
    for (const n of sets) if (!providers.has(n)) missing.add(n);
  }
  return Array.from(missing);
}

/** 发布前检查：YAML 格式、引用的名称都有定义（reserved 为保留名），以及有 MATCH 规则。返回发现的问题。 */
export function clashCheck(out, reserved) {
  const reasons = [];
  const ye = checkYaml(out.text);
  if (ye.length) reasons.push('第 ' + ye.slice(0, 3).join('、') + ' 行格式校验失败');
  else {
    const undef = undefinedRefs(out.text, reserved);
    if (undef.length) reasons.push('引用了未定义的名称（如「' + undef.slice(0, 3).join('」「') + '」）');
  }
  if (!/^\s+- "MATCH,/m.test(out.text)) reasons.push('缺少 MATCH 规则');
  return reasons;
}
