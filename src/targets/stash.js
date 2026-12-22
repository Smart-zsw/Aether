/**
 * Stash 托管配置（Clash 格式）。与 Clash 配置的差别按 Stash 文档处理：测速地址与超时写在每个节点上，
 * 规则集以远程 rule-providers 引用（原文件能直接使用时引用原地址，否则由 Aether 分类转换后提供），
 * subnet / ssid 组写成 ssid-policy，并转换 Clash 配置不转换的 USER-AGENT、URL-REGEX、PROCESS-NAME 等规则。依据 Stash 5.0 正式版。
 */
import { getGP } from '../surge/model.js';
import { nodeToStash } from '../nodes/produce/stash.js';
import { PROVIDER_KINDS, convertRuleset, stashExpr, stashSame } from './rules.js';
import { REASON } from './reason.js';
import {
  claimNames, convertNode, exportNodes, fixName, headerComment, ipv6On, isSubnetGroup, namer, policyMapper, reportRewrites, rulesetRefs,
  shortRule, subnetEntries, testTimeout, testUrl,
} from './common.js';
import {
  CLASH_BUILTINS, clashCheck, clashDns, clashGroups, clashNestedRuleset, clashProviderNames, clashProxies, clashRules, clashRulesetProviders,
  clashViaCopier, clashYaml,
} from './clash-format.js';

const ID = 'stash';

/** Stash 的内置策略名，节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'REJECT-NO-DROP', 'REJECT-TINYGIF', 'GLOBAL']);

/** 生成 Stash 配置正文（不含首行的 #SUBSCRIBED，应答时加上）。返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, rs}。 */
export function buildStash(model, opts = {}) {
  const rep = model.report;
  const names = namer(RESERVED, fixName(','), n => model.groups.has(n));
  const { exported, outs, needGroups } = exportNodes(model, opts, ID, (p, ov, alias) => convertNode(p, ov, nodeToStash, alias));
  claimNames(names, model, exported, needGroups);
  const policy = policyMapper(model, CLASH_BUILTINS, n => exported.has(n) || needGroups.has(n), names.of);

  const url = testUrl(model);
  const timeout = Math.max(1, Math.round(testTimeout(model) || 5));
  const proxies = clashProxies(model, exported, outs, names, policy, ID)
    .map(o => Object.assign(o, { 'benchmark-url': url, 'benchmark-timeout': timeout }));

  const groups = clashGroups(model, {
    target: ID, policy, names, needGroups, via: clashViaCopier(proxies, names),
    extra(g, o) {
      // 默认策略已排在成员首位（见 groupPolicies），也作为 ssid-policy 的 default
      if (isSubnetGroup(g)) {
        const entries = subnetEntries(model, g, policy, ID, c => c.ssid || (c.cellular && 'cellular'));
        o['ssid-policy'] = Object.assign({ default: o.proxies[0] }, Object.fromEntries(entries));
      }
      const gu = getGP(g, 'url');
      if (o.type !== 'select' && gu && gu !== url) rep.approx.push({ item: g.name, target: ID, reason: '测速地址按节点设置，策略组单独的测速地址未使用' });
    },
  });

  // 规则集：原文件可以直接使用时引用原地址，否则由 Aether 按 Stash 的分类转换后提供
  const refs = rulesetRefs(model);
  const providers = {};
  const nameOf = clashProviderNames(model);
  const providersOf = clashRulesetProviders(r => {
    const domainSet = r.type === 'DOMAIN-SET';
    const ref = refs.sourceOf(r.value, domainSet);
    if (!ref) return null;
    if (ref.url && (!ref.src ? !domainSet : stashSame(ref.src, refs.resolve))) {
      if (!ref.src) rep.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetUnchecked });
      const name = nameOf(r.value, ['classical'])('classical');
      providers[name] = { behavior: 'classical', format: 'text', url: ref.url, interval: 86400 };
      return [{ name, kind: 'classical' }];
    }
    if (!ref.src) return null;
    let dropped = 0;
    const kinds = PROVIDER_KINDS.filter(kind => {
      const conv = convertRuleset('stash-' + kind, ref.src, { resolve: refs.resolve });
      dropped = conv.dropped;
      return conv.lines.length > 0;
    });
    if (dropped) rep.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetDropped(dropped) });
    const pname = nameOf(r.value, kinds);
    return kinds.map(kind => {
      providers[pname(kind)] = { behavior: kind.startsWith('ipcidr') ? 'ipcidr' : kind, format: 'text', url: refs.url('stash-' + kind, ref.id), interval: 86400 };
      return { name: pname(kind), kind };
    });
  });
  const ctx = { minCore: () => {}, rulesetExpr: clashNestedRuleset(providersOf, false) };
  const rules = clashRules(model, ID, policy, stashExpr, ctx, providersOf).map(r => r.line);

  const ipv6 = ipv6On(model);
  const d = clashDns(model, ipv6, ID);
  for (const k of ['enable', 'enhanced-mode', 'use-hosts', 'ipv6']) delete d.dns[k];
  reportRewrites(model, ID);
  const doc = {
    head: [['mode', 'rule'], ['log-level', 'warning']].concat(ipv6 ? [] : [['ipv6', false]]),
    dns: d.dns, hosts: d.hosts, proxies, groups, providers, rules,
  };
  const text = clashYaml(doc, { header: [headerComment()], inlineProviders: false });
  return { text, nodeCount: proxies.length, groupCount: groups.length, ruleCount: rules.length, rulesetCount: providersOf.used.size, rs: refs.dump() };
}

/** 发布前检查，见 clashCheck。 */
export const check = clashCheck(RESERVED);
