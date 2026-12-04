/**
 * Loon 托管配置（.lcf）。依据 Loon 3.5.3 正式版。
 * Loon 先匹配本地 [Rule]、再匹配 [Remote Rule]，并且没有 DOMAIN-SET 与内联规则集。为了保持 Surge 的匹配顺序，
 * 第一个规则集之前的普通规则写在 [Rule]，之后的规则（规则集、连续的普通规则段）按原顺序写成 [Remote Rule]。
 */
import { getGP, pruneByUpstream } from '../surge/model.js';
import { getParam, kvGet, splitSections } from '../surge/parse.js';
import { bool } from '../util/text.js';
import { nodeToLoon } from '../nodes/produce/loon.js';
import { SURGE_DIALECT, convertRuleset, hasNr, surgeDialectExpr, surgeDialectLine } from './rules.js';
import { REASON } from './reason.js';
import {
  claimNames, convertNode, dnsServers, eachRule, encryptedDnsBy, exportNodes, fixName, groupPolicies, groupTiming, headerComment, hostEntries,
  ipv6On, isHttpUrl, isRulesetRule, isSubnetGroup, namer, policyMapper, reportGroup, reportRewrites, ruleSplitter, rulesetNames, rulesetRefs,
  shortRule, subnetDefault, subnetEntries, testTimeout, tunExcluded,
} from './common.js';

const ID = 'loon';
/** 内置策略：REJECT-TINYGIF 对应 REJECT-IMG，其他拒绝类策略按 REJECT 处理（见 builtinPolicy）。 */
const BUILTINS = { DIRECT: 'DIRECT', REJECT: 'REJECT', 'REJECT-DROP': 'REJECT-DROP', 'REJECT-TINYGIF': 'REJECT-IMG' };
/** Loon 的内置策略名，节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'REJECT-IMG', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-VIDEO']);

/** 生成 Loon 配置正文。返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, rs}。 */
export function buildLoon(model, opts = {}) {
  // 策略组成员、代理链、规则都以逗号分隔名称
  const names = namer(RESERVED, fixName(',="'), n => model.groups.has(n));
  const { exported, outs, needGroups } = exportNodes(model, opts, ID, (p, ov) => convertNode(p, ov, nodeToLoon));
  claimNames(names, model, exported, needGroups);
  const policy = policyMapper(model, BUILTINS, n => exported.has(n) || needGroups.has(n), names.of);
  const nodes = proxySections(model, exported, outs, names, policy);
  const groups = groupLines(model, needGroups, names, policy);
  const rules = ruleSections(model, policy);

  const out = [headerComment(), '', '[General]', ...generalLines(model)];
  out.push('', '[Proxy]', ...nodes.proxies);
  if (nodes.chains.length) out.push('', '[Proxy Chain]', ...nodes.chains);
  out.push('', '[Proxy Group]', ...groups, '', '[Rule]', ...rules.local, '', '[Remote Rule]', ...rules.remote);
  out.push(...hostLines(model));
  reportRewrites(model, ID);
  out.push('');
  return {
    text: out.join('\n'), nodeCount: exported.size, groupCount: groups.length, ruleCount: rules.local.length + rules.remote.length,
    rulesetCount: rules.used.size, rs: rules.refs.dump(),
  };
}

/**
 * [Proxy] 与 [Proxy Chain]。前置代理为没有对应项的内置策略（如 CELLULAR）时无法写成代理链，这些节点不导出（可成链）。
 * 有前置代理的节点：原名称留给代理链（前置在前），节点本身另起名「名称（直连）」，即不经前置直接连接的那一份；
 * 原名都已登记，另起的名称与已有名称重复时加序号。
 */
function proxySections(model, exported, outs, names, policy) {
  pruneByUpstream(exported, n => getParam(model.proxies.get(n), 'underlying-proxy'), up => policy(up) !== null,
    (n, up) => model.report.nodes.push({ item: n, target: ID, reason: REASON.upstream(up) }));
  const direct = new Map();
  const directName = n => { if (!direct.has(n)) direct.set(n, names.fresh(names.of(n) + '（直连）')); return direct.get(n); };
  const chainOf = n => {
    const up = getParam(model.proxies.get(n), 'underlying-proxy');
    if (!up) return null;
    const head = exported.has(up) && getParam(model.proxies.get(up), 'underlying-proxy') ? chainOf(up) : [policy(up)];
    return head.concat(directName(n));
  };
  const proxies = [], chains = [];
  for (const name of exported) {
    const chain = chainOf(name);
    if (chain) {
      proxies.push(directName(name) + ' = ' + outs.get(name));
      chains.push(names.of(name) + ' = ' + chain.join(',') + (/,udp=true/.test(outs.get(name)) ? ',udp=true' : ''));
    } else proxies.push(names.of(name) + ' = ' + outs.get(name));
  }
  return { proxies, chains };
}

/** [Proxy Group]：subnet / ssid 组写成 ssid 组；smart 组按 url-test 处理。 */
function groupLines(model, needGroups, names, policy) {
  const rep = model.report, out = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    const name = names.of(gname);
    if (isSubnetGroup(g)) {
      reportGroup(model, g, ID, 'ssid');
      const keyOf = c => c.cellular ? 'cellular' : c.ssid && !/"/.test(c.ssid) ? '"' + c.ssid + '"' : null;
      const parts = ['ssid', 'default=' + subnetDefault(model, g, policy, ID, 'REJECT')]
        .concat(subnetEntries(model, g, policy, ID, keyOf).map(([k, v]) => k + '=' + v));
      out.push(name + ' = ' + parts.join(','));
      continue;
    }
    const type = g.type === 'smart' ? 'url-test' : g.type;
    if (!['select', 'url-test', 'fallback', 'load-balance'].includes(type)) { rep.groups.push({ item: gname, target: ID, reason: REASON.groupType(g.type) }); continue; }
    reportGroup(model, g, ID, type);
    const parts = [type].concat(groupPolicies(model, g, policy, ID, 'REJECT'));
    if (type !== 'select') {
      const t = groupTiming(g);
      if (getGP(g, 'url')) parts.push('url=' + getGP(g, 'url'));
      parts.push('interval=' + t.interval);
      if (type === 'url-test') parts.push('tolerance=' + t.tolerance);
      const to = parseFloat(getGP(g, 'timeout'));
      if (to && type !== 'url-test') parts.push('max-timeout=' + Math.round(to * 1000));
      if (type === 'load-balance') parts.push('algorithm=' + (bool(getGP(g, 'persistent')) ? 'pcc' : 'random'));
    }
    if (getGP(g, 'icon-url')) parts.push('img-url=' + getGP(g, 'icon-url'));
    out.push(name + ' = ' + parts.join(','));
  }
  return out;
}

/**
 * [Rule] 与 [Remote Rule]：第一个规则集之前的写在 [Rule]，之后按原顺序写成 [Remote Rule]；连续的普通规则按策略分段。
 * 返回 {local, remote, used（引用的规则集）, refs}。
 */
function ruleSections(model, policy) {
  const rep = model.report;
  const refs = rulesetRefs(model);
  const used = new Set();
  const setName = rulesetNames(model);
  const split = ruleSplitter(fixName(','), (rows, tag, pol) => refs.segment('loon', rows) + ',policy=' + pol + ',tag=' + tag + ',enabled=true');
  const final = eachRule(model, ID, policy, (r, pol) => {
    if (isRulesetRule(r)) {
      const url = rulesetUrl(model, refs, r);
      if (!url) return;
      used.add(r.value);
      split.ruleset(tag => url + ',policy=' + pol + ',tag=' + tag(setName(r.value)) + ',enabled=true');
      return;
    }
    const x = surgeDialectExpr(SURGE_DIALECT.loon, r);
    if (!x) { rep.rules.push({ item: shortRule(r), target: ID, reason: REASON.unsupportedRule }); return; }
    split.rule(r, [surgeDialectLine(x, pol)], [[x.expr].concat(x.opts).join(',')], pol);
  });
  split.end();
  split.local.push('FINAL,' + (final || 'DIRECT'));
  return { local: split.local, remote: split.remote, used, refs };
}

/**
 * 规则集的远程规则地址：原文件可以直接使用时用原地址，否则由 Aether 转换后提供；DOMAIN-SET 内容不可用时无法转换，返回 null。
 * Loon 的远程规则没有 no-resolve 参数，引用处带 no-resolve 时由 Aether 给其中的 IP 规则逐条加上。
 */
function rulesetUrl(model, refs, r) {
  const rep = model.report;
  const ref = refs.sourceOf(r.value, r.type === 'DOMAIN-SET');
  const fmt = hasNr(r) ? 'loon-no-resolve' : 'loon';
  if (ref.src) {
    const conv = convertRuleset(fmt, ref.src, { resolve: refs.resolve });
    if (conv.dropped) rep.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetDropped(conv.dropped) });
    return conv.same && ref.url ? ref.url : refs.url(fmt, ref.id);
  }
  if (r.type === 'DOMAIN-SET') { rep.rules.push({ item: shortRule(r), target: ID, reason: REASON.rulesetMissing }); return null; }
  rep.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetUnchecked });
  return ref.url;
}

function generalLines(model) {
  const get = k => kvGet(model.general, k);
  const out = [];
  const dns = dnsServers(model);
  if (dns.length) out.push('dns-server = ' + dns.join(','));
  const enc = encryptedDnsBy(model, ID, { https: 'doh', quic: 'doq', h3: 'doh3' });
  // DoQ 地址须写明端口，未写时补上默认的 853
  const doq = (enc.doq || []).map(u => /:\d+(\/|$)/.test(u.replace(/^quic:\/\//i, '')) ? u : u.replace(/\/?$/, ':853'));
  if (enc.doh) out.push('doh-server = ' + enc.doh.join(','));
  if (doq.length) out.push('doq-server = ' + doq.join(','));
  if (enc.doh3) out.push('doh3-server = ' + enc.doh3.join(','));
  const tunEx = tunExcluded(model);
  if (tunEx) out.push('bypass-tun = ' + tunEx);
  if (get('tun-included-routes')) out.push('include-tun = ' + get('tun-included-routes'));
  if (get('skip-proxy')) out.push('skip-proxy = ' + get('skip-proxy'));
  out.push('ip-mode = ' + (ipv6On(model) ? 'dual' : 'v4-only'));
  if (get('ipv6-vif')) out.push('ipv6-vif = ' + get('ipv6-vif'));
  if (get('always-real-ip')) out.push('real-ip = ' + get('always-real-ip'));
  if (get('hijack-dns')) out.push('hijack-dns = ' + get('hijack-dns'));
  for (const k of ['proxy-test-url', 'internet-test-url']) if (isHttpUrl(get(k)) || /^https:/i.test(get(k) || '')) out.push(k + ' = ' + get(k));
  const timeout = testTimeout(model);
  if (timeout) out.push('test-timeout = ' + Math.max(1, Math.round(timeout)));
  if (get('udp-policy-not-supported-behaviour')) out.push('udp-fallback-mode = ' + get('udp-policy-not-supported-behaviour').toUpperCase());
  for (const k of ['allow-wifi-access', 'wifi-access-http-port', 'wifi-access-socks5-port']) if (get(k)) out.push(k + ' = ' + get(k));
  return out;
}

/** [Host]：每个域名只能映射一个地址。 */
function hostLines(model) {
  const proxyUse = bool(kvGet(model.general, 'use-local-host-item-for-proxy') || 'false');
  const out = [];
  for (const kv of hostEntries(model, ID, false)) {
    const v = kv.value.trim();
    const m = /^server\s*:\s*(.+)$/i.exec(v);
    const vals = (m ? m[1] : v).split(',').map(x => x.trim()).filter(Boolean);
    if (vals.length > 1) model.report.approx.push({ item: '[Host] ' + kv.key, target: ID, reason: '每个域名只能映射一个地址，只保留第一个' });
    out.push(kv.key + ' = ' + (m ? 'server:' : '') + vals[0] + (proxyUse && !m ? ',use-in-proxy=true' : ''));
  }
  return out.length ? ['', '[Host]'].concat(out) : [];
}

/** 发布前检查：[Rule] 有 FINAL。 */
export const check = out => /^FINAL,/m.test(splitSections(out.text)['Rule'] || '') ? [] : ['缺少 FINAL 规则'];
