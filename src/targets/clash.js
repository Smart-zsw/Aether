/**
 * Clash 完整配置（mihomo 内核）。规则集按类别拆分后以 inline rule-providers 直接写入配置，客户端无需再下载。
 */
import { getGP } from '../surge/model.js';
import { kvGet } from '../surge/parse.js';
import { compareVersion } from '../util/text.js';
import { nodeToClash } from '../nodes/produce/clash.js';
import { PROVIDER_KINDS, clashExpr, providerBucket, rulesetItems } from './rules.js';
import { REASON } from './reason.js';
import {
  claimNames, convertNode, exportNodes, fixName, headerComment, ipv6On, isSubnetGroup, namer, policyMapper, reportRewrites, rulesetRefs,
  shortRule, testTimeout, testUrl,
} from './common.js';
import {
  CLASH_BUILTINS, clashCheck, clashDns, clashGroups, clashNestedRuleset, clashProviderNames, clashProxies, clashRules, clashRulesetProviders,
  clashViaCopier, clashYaml,
} from './clash-format.js';

const ID = 'clash';

/** mihomo 内核的内置策略名，节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'GLOBAL', 'COMPATIBLE', 'PASS', 'PASS-RULE']);

const BEHAVIOR = { domain: 'domain', classical: 'classical', 'ipcidr-no-resolve': 'ipcidr', ipcidr: 'ipcidr' };

/** 生成 Clash 配置。返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, minCore}。 */
export function buildClash(model, opts = {}) {
  const rep = model.report;
  let minCore = '1.19.1';
  const ctx = { minCore: v => { if (compareVersion(v, minCore) > 0) minCore = v; } };
  const names = namer(RESERVED, fixName(','), n => model.groups.has(n));
  const { exported, outs, needGroups } = exportNodes(model, opts, ID, (p, ov) => convertNode(p, ov, n => nodeToClash(n, ctx)));
  claimNames(names, model, exported, needGroups);
  const policy = policyMapper(model, CLASH_BUILTINS, n => exported.has(n) || needGroups.has(n), names.of);
  const proxies = clashProxies(model, exported, outs, names, policy, ID);

  const url = testUrl(model);
  const timeoutMs = Math.round((testTimeout(model) || 5) * 1000);
  const groups = clashGroups(model, {
    target: ID, policy, names, needGroups, via: clashViaCopier(proxies, names),
    extra(g, o) {
      if (isSubnetGroup(g)) rep.approx.push({ item: g.name, target: ID, reason: REASON.groupAs(g.type, 'select') });
      if (o.type === 'select') return;
      o.url = getGP(g, 'url') || url;
      o.timeout = timeoutMs;
      if (getGP(g, 'timeout')) rep.approx.push({ item: g.name, target: ID, reason: REASON.noEquivalent('策略组的 timeout 参数') });
    },
  });

  // 规则集：按类别拆成 inline rule-providers；规则集里的行不能再引用规则集（逻辑规则里嵌套的规则集无法表示，计入跳过的行）
  const refs = rulesetRefs(model);
  const providers = {};
  const nameOf = clashProviderNames(model);
  const rowCtx = { minCore: ctx.minCore, rulesetExpr: () => null };
  const providersOf = clashRulesetProviders(r => {
    const ref = refs.sourceOf(r.value, r.type === 'DOMAIN-SET');
    if (!ref || !ref.src) return null;
    const { list, missing } = rulesetItems(ref.src, refs.resolve);
    // Set 按加入顺序去重，大规则集也只需线性时间
    const buckets = Object.fromEntries(PROVIDER_KINDS.map(k => [k, new Set()]));
    let dropped = missing;
    for (const it of list) {
      const c = providerBucket(it, x => clashExpr(x, rowCtx));
      if (c) buckets[c.kind].add(c.v); else dropped++;
    }
    if (dropped) rep.rulesets.push({ item: shortRule(r), target: ID, reason: REASON.rulesetDropped(dropped) });
    const kinds = PROVIDER_KINDS.filter(k => buckets[k].size);
    const pname = nameOf(r.value, kinds);
    return kinds.map(kind => {
      providers[pname(kind)] = { behavior: BEHAVIOR[kind], payload: [...buckets[kind]] };
      return { name: pname(kind), kind };
    });
  });
  ctx.rulesetExpr = clashNestedRuleset(providersOf, true);
  const rules = clashRules(model, ID, policy, clashExpr, ctx, providersOf);
  // mihomo 遇到命中规则的策略不支持 UDP 时会跳过这条接着往下匹配（MATCH 也一样），全部跳过就走 DIRECT。
  // 末尾的 UDP 拒绝接住这类流量，对应 Surge 的 udp-policy-not-supported-behaviour（Mac 6.0 起默认 REJECT）；设为 DIRECT 时不加。
  if (!/^direct$/i.test(kvGet(model.general, 'udp-policy-not-supported-behaviour') || '')) rules.push('NETWORK,udp,REJECT');

  const ipv6 = ipv6On(model);
  const dns = clashDns(model, ipv6, ID);
  reportRewrites(model, ID);
  const doc = {
    head: [
      ['mixed-port', 7890], ['allow-lan', false], ['mode', 'rule'], ['log-level', 'warning'], ['ipv6', ipv6],
      ['unified-delay', true], ['tcp-concurrent', true], ['find-process-mode', 'off'], ['geodata-mode', false], ['geo-auto-update', true],
    ],
    profile: { 'store-selected': true },
    sniffer: { enable: true, 'parse-pure-ip': true, sniff: { HTTP: { ports: [80, '8080-8880'], 'override-destination': true }, TLS: { ports: [443, 8443] }, QUIC: { ports: [443, 8443] } } },
    dns: dns.dns, hosts: dns.hosts, proxies, groups, providers, rules,
  };
  const text = clashYaml(doc, { header: [headerComment(), '# 最低 mihomo 内核版本：' + minCore], inlineProviders: true });
  return { text, nodeCount: proxies.length, groupCount: groups.length, ruleCount: rules.length, rulesetCount: providersOf.used.size, minCore };
}

/** 发布前检查，见 clashCheck。 */
export const check = out => clashCheck(out, RESERVED);
