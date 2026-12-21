/**
 * Surge 托管配置（供其他 Surge 设备订阅，含 iPhone）。节点、策略组与规则沿用本机写法（原样输出的行也经过 lineSafe，
 * 与名称的写法一致），去掉 iOS 不支持或与本机绑定的内容，以及引用了不导出策略的部分。
 * 订阅写入的节点用到分级特性（见 features.js）时写成新旧两行，[Host] 中别名后带 server: 的条目（host-alias-server）同样写成两行，
 * 各标上版本区间，发布前渲染成 REQUIREMENT 写法（见 render），同一份配置在 Mac、iPhone、iPad 上各自生效，Surge 升级后自动用上新写法。
 */
import { builtinName, getParam, proxyNameForLine, proxyToLine } from '../surge/parse.js';
import { lineSafe, lines, q, qName } from '../util/text.js';
import { nodeToSurge } from '../nodes/produce/surge.js';
import { REASON } from './reason.js';
import { checkSurgeFormat, surgePolicyOk } from './readback.js';
import { titlesText, topFeature } from './features.js';
import { gate, renderEach } from './gates.js';
import {
  PROXY_DROP_FOR_IOS, exportNodes, groupPolicies, headerComment, hostSection, isLocalRuleset, isRulesetRule, isSubnetGroup, nodeSummary,
  passthroughSections, shortRule, wireguardSections,
} from './common.js';

const ID = 'surge';

const GENERAL_ALLOW = new Set(['dns-server', 'encrypted-dns-server', 'encrypted-dns-follow-outbound-mode', 'encrypted-dns-skip-cert-verification',
  'hijack-dns', 'ipv6', 'ipv6-vif', 'skip-proxy', 'exclude-simple-hostnames', 'always-real-ip', 'always-raw-tcp-hosts', 'always-raw-tcp-keywords',
  'force-http-engine-hosts', 'internet-test-url', 'proxy-test-url', 'proxy-test-udp', 'test-timeout', 'udp-policy-not-supported-behaviour',
  'udp-priority', 'block-quic', 'show-error-page', 'show-error-page-for-reject', 'use-local-host-item-for-proxy', 'allow-dns-svcb',
  'tun-excluded-routes', 'tun-included-routes', 'geoip-maxmind-url', 'disable-geoip-db-auto-update', 'icmp-forwarding',
  'allow-wifi-access', 'allow-hotspot-access', 'wifi-access-http-port', 'wifi-access-socks5-port', 'wifi-assist', 'all-hybrid',
  'include-all-networks', 'include-local-networks', 'include-apns', 'include-cellular-services', 'include-device-communication',
  'compatibility-mode', 'auto-suspend', 'hide-vpn-icon']);

// 手册只标了 Mac 的版本要求（h2-connect：Mac 6.6.0+；trust-tunnel：Mac 6.4.4+），导出会让 iPhone 配置加载失败
const IOS_UNSUPPORTED_TYPES = new Set(['h2-connect', 'trust-tunnel']);
const GROUP_DROP_FOR_EXPORT = new Set(['policy-path', 'update-interval', 'policy-regex-filter', 'include-all-proxies', 'include-other-group',
  'external-policy-modifier', 'external-policy-name-prefix']);

/**
 * 生成 Surge 托管配置正文（带版本区间标记，不含首行的 #!MANAGED-CONFIG，应答时加上）。
 * 返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, features（用到的分级特性）}。
 */
export function buildSurge(model, opts = {}) {
  const { exported, outs, needGroups } = exportNodes(model, opts, ID, (p, override) => {
    if (IOS_UNSUPPORTED_TYPES.has(p.type)) return { skip: REASON.iosUnsupported(p.type) };
    const r = proxyLines(p, override);
    return { out: r, approx: r.approx };
  }, true);
  const okPolicy = n => !!builtinName(n) || exported.has(n) || needGroups.has(n);
  const nodeLines = [], used = new Set(), sum = nodeSummary(model, ID);
  for (const name of exported) {
    const r = outs.get(name);
    nodeLines.push(...r.lines);
    r.used.forEach(k => used.add(k));
    if (r.since) sum.add(r.since, name, r.used, (n, keys) => REASON.versionParams(n, r.since, titlesText(ID, keys, '或')));
  }
  sum.done();
  const groupLines = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    if (isSubnetGroup(g)) { groupLines.push(subnetGroupLine(model, g, okPolicy)); continue; }
    const mem = groupPolicies(model, g, n => okPolicy(n) ? n : null, ID, 'REJECT');
    const params = g.params.filter(([k, v]) => {
      if (GROUP_DROP_FOR_EXPORT.has(k)) return false;
      if (k === 'underlying-proxy' && !okPolicy(v)) { model.report.groups.push({ item: gname, target: ID, reason: REASON.upstream(v) }); return false; }
      return true;
    }).map(([k, v]) => k + '=' + q(v));
    groupLines.push(proxyNameForLine(gname) + ' = ' + [g.type].concat(mem.map(qName), params).join(', '));
  }
  const ruleLines = [], usedSets = new Set();
  const walk = r => { if (isRulesetRule(r)) usedSets.add(r.value); (r.subs || []).forEach(walk); };
  for (const r of model.rules) {
    const bad = ruleUsesMissing(r, okPolicy, model);
    if (bad) { model.report.rules.push({ item: shortRule(r), target: ID, reason: bad }); continue; }
    ruleLines.push(lineSafe(r.raw));
    walk(r);
  }
  // 按导出结果补 FINAL：原配置的 FINAL 指向不导出的策略而被跳过时也要补上
  if (!ruleLines.some(l => /^\s*FINAL\s*,/i.test(l))) ruleLines.push('FINAL,DIRECT');

  const out = ['#!FORBIDDEN-AUTO-UPGRADE smart-group', headerComment(), '', '[General]', ...generalLines(model)];
  out.push('', '[Proxy]', ...nodeLines, '', '[Proxy Group]', ...groupLines, '', '[Rule]', ...ruleLines);
  // 导出含私钥的节点时，带上它们引用的 WireGuard 段与密钥库条目
  if (opts.exportSecrets) {
    out.push(...wireguardSections(model, exported));
    const keys = new Set();
    for (const name of exported) {
      const p = model.proxies.get(name);
      if (p.type === 'ssh' && getParam(p, 'private-key')) keys.add(getParam(p, 'private-key'));
    }
    const ks = model.keystore.filter(kv => keys.has(kv.key));
    if (ks.length) { out.push('', '[Keystore]'); ks.forEach(kv => out.push(kv.key + ' = ' + kv.value)); }
  }
  for (const name of Object.keys(model.inlineRulesets)) {
    out.push('', '[Ruleset ' + name + ']');
    lines(model.inlineRulesets[name]).forEach(l => out.push(l));
  }
  out.push(...hostSection(model, ID, true, used));
  out.push(...passthroughSections(model, ID));
  out.push('');
  return { text: out.join('\n'), nodeCount: exported.size, groupCount: groupLines.length, ruleCount: ruleLines.length, rulesetCount: usedSets.size, features: Array.from(used) };
}

/**
 * 一个节点在托管配置中的行：返回 {lines, used（用到的分级特性）, since（新行开始生效的版本的写法，只有一行时为空）, approx（近似转换的说明）}。
 * 订阅写入的节点（有保存的节点对象 override）先按「分级特性都不支持」生成旧行，用到分级特性时再按「支持用到的特性」生成新行：
 * 新行自所用特性中最高的门槛起有效、旧行在此之前有效，节点名相同，策略组不受影响；旧版本上去掉这些参数照常连接，按 since 合并写进报告。
 * 节点对象中 Surge 无法对应、写入本机时已省略的参数（如无法识别的 TLS 指纹）写进近似转换。
 * 其余节点沿用本机写法，去掉只对本机有效的参数。
 */
function proxyLines(p, override) {
  const plain = { lines: [proxyToLine({ name: p.name, type: p.type, server: p.server, port: p.port, params: p.params.filter(([k]) => !PROXY_DROP_FOR_IOS.has(k)), positional: [] })], used: [], approx: [] };
  if (!override) return plain;
  const node = Object.assign({}, override, { name: p.name });
  const old = nodeToSurge(node);
  if (!old.out) return plain;
  if (!old.ignored.length) return Object.assign(plain, { approx: old.approx });
  const top = topFeature(ID, old.ignored), neu = nodeToSurge(node, { features: new Set(old.ignored) });
  return { lines: [gate(top.at, '', neu.out), gate('', top.at, old.out)], used: old.ignored, since: top.since, approx: old.approx };
}

/**
 * 发布前把版本区间渲染成 Surge 的 REQUIREMENT 写法（Core Version）。托管配置中带标记的行只有下限（新行）或只有上限（旧行，见 proxyLines 与 hostSection）：
 * 有下限的写在行首（#!REQUIREMENT CORE_VERSION>=…），只有上限的写在行尾（//!REQUIREMENT CORE_VERSION<…）。不满足条件的行被 Surge 当作注释；
 * 不认识 REQUIREMENT 的旧版本把行首形式整行当作注释、忽略行尾形式，因此新写法用行首形式，旧写法用行尾形式。
 */
export function render(text) {
  return renderEach(text, ({ from, to }, line) => from ? '#!REQUIREMENT CORE_VERSION>=' + from + ' ' + line : line + ' //!REQUIREMENT CORE_VERSION<' + to);
}

/** Surge 的策略组类型（含旧式 ssid 组）。 */
const GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance', 'smart', 'subnet', 'ssid']);

/**
 * 发布前检查，见 checkSurgeFormat。规则沿用本机配置的原文，rules.js 中没有 Surge 的规则能力表，不检查规则类型；
 * 规则集可以是 LAN、SYSTEM 与配置中的内联规则集，不引用 Aether 规则集地址。
 */
export const check = checkSurgeFormat({ builtins: [], policyOk: surgePolicyOk, upstream: 'underlying-proxy', groupTypes: GROUP_TYPES,
  ruleOk: null, rulesetFmts: [], localSets: true });

/** [General]：只保留 iPhone 也适用的项；旧写法 doh-server 在没有 encrypted-dns-server 时改写为后者。 */
function generalLines(model) {
  const gen = model.general;
  const hasEnc = gen.some(kv => kv.key === 'encrypted-dns-server');
  const out = [];
  for (const kv of gen) {
    if (kv.key === 'doh-server' && !hasEnc) out.push('encrypted-dns-server = ' + kv.value);
    else if (GENERAL_ALLOW.has(kv.key)) out.push(kv.key + ' = ' + kv.value);
  }
  return out;
}

/** subnet / ssid 组中引用策略的参数；条件（g.subnet，含旧式 ssid 组的 cellular）也都引用策略。 */
const SUBNET_POLICY_PARAMS = new Set(['default', 'underlying-proxy']);

/**
 * subnet / ssid 策略组：引用的策略（默认策略、前置代理与各条件的策略）都在导出范围内时原样输出；
 * 否则改写：去掉指向不导出策略的条件与前置代理，不可用的默认策略换成 REJECT，并写进报告；条件键按 proxyNameForLine 加引号。
 */
function subnetGroupLine(model, g, okPolicy) {
  if (g.params.every(([k, v]) => !SUBNET_POLICY_PARAMS.has(k) || okPolicy(v)) && g.subnet.every(([, v]) => okPolicy(v))) return lineSafe(g.raw);
  const rep = model.report;
  const parts = [g.type];
  for (const [k, v] of g.params) {
    if (k === 'default' && !okPolicy(v)) { rep.groups.push({ item: g.name, target: ID, reason: REASON.subnetDefault(v) }); parts.push('default=REJECT'); continue; }
    if (k === 'underlying-proxy' && !okPolicy(v)) { rep.groups.push({ item: g.name, target: ID, reason: REASON.upstream(v) }); continue; }
    parts.push(k + '=' + q(v));
  }
  for (const [k, v] of g.subnet) {
    if (!okPolicy(v)) { rep.groups.push({ item: g.name, target: ID, reason: REASON.subnetCondition(k) }); continue; }
    parts.push(proxyNameForLine(k) + '=' + qName(v));
  }
  return proxyNameForLine(g.name) + ' = ' + parts.join(', ');
}

/** 规则引用了不导出的策略或本地规则集时返回原因（逻辑规则检查其中的子规则），否则返回 null。 */
function ruleUsesMissing(r, okPolicy, model) {
  if (r.policy && !okPolicy(r.policy) && !/^DEVICE:/i.test(r.policy)) return REASON.policy(r.policy);
  if (isRulesetRule(r) && r.value && isLocalRuleset(model, r.value)) return REASON.localRuleset;
  if (r.subs) for (const s of r.subs) { const b = ruleUsesMissing(s, () => true, model); if (b) return b; }
  return null;
}
