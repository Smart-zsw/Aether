/**
 * Surge 写法引擎：Surfboard（Android）与 Shadowrocket 都读取 Surge 格式的配置，差别在于支持的协议、参数、策略组类型与规则类型，
 * 由各自的能力表 C 描述（见 surfboard.js、shadowrocket.js）。转换不了的内容写进导出报告。
 *
 * 能力表的字段：id；params（各协议可用的参数，参数名与 Surge 相同，null 表示不限）、common（各协议通用的参数）、
 * supported（可写入配置的协议，null 表示不限）、ssCiphers；positionalAuth（http / socks5 的用户名与密码写成位置参数）；
 * rewrite(type, params)（参数写法与 Surge 不同时改写，返回 {type, params, approx} 或 {skip}）；upstreamParam（前置代理的参数名，
 * 默认 underlying-proxy）；udpOn（需写明 udp-relay=true 的协议）；tuicV5Only；builtins（支持的内置策略：Surge 中的名称 → 客户端写法）、
 * reserved（客户端的全部内置策略名，不能用作名称）；groupTypes、groupParams、groupCommon；hiddenAsNumber（hidden 写 1 / 0）、
 * persistentLoadBalance（persistent 的 load-balance 保留原类型）；httpTestUrl（测速地址须为 http）；rulesetOpts（规则集引用处保留的参数）、
 * hostSetKeys（[Host] 支持以规则集为键）；
 * wireguardSections（带上 [WireGuard] 段）、passthrough（原样带上重写、脚本、[SSID Setting] 与 [MITM]）；
 * general(model)（[General] 的行）。
 * 规则写法见 rules.js 的 SURGE_DIALECT，规则集格式名与 id 相同。
 */
import { getGP } from '../surge/model.js';
import { builtinName, getParam, proxyNameForLine, proxyToLine } from '../surge/parse.js';
import { bool, q, qName } from '../util/text.js';
import { SURGE_DIALECT, convertRuleset, surgeDialectExpr, surgeDialectLine, surgeDialectRuleOk } from './rules.js';
import { checkSurgeFormat } from './readback.js';
import { REASON } from './reason.js';
import {
  PROXY_DROP_FOR_IOS, aliasOf, builtinPolicy, claimNames, eachRule, exportNodes, groupPolicies, headerComment, hostSection, isHttpUrl,
  isRulesetRule, namer, passthroughSections, policyMapper, reportGroup, reportRewrites, rulesetRefs, shortRule, subnetDefault, subnetEntries,
  wireguardSections,
} from './common.js';

/** 节点参数被去掉时不必提示的项（客户端以默认行为处理，不影响连通）。 */
const QUIET = new Set(['tfo', 'test-url', 'test-timeout', 'interface', 'allow-other-interface', 'dns-follow-interface', 'ip-version', 'ecn',
  'hybrid', 'tos', 'no-error-alert', 'udp-port']);

const allowed = (list, k) => list.some(x => typeof x === 'string' ? x === k : x.test(k));

const TLS_TYPES = new Set(['https', 'socks5-tls', 'h2-connect', 'trojan', 'hysteria2', 'tuic', 'tuic-v5', 'anytls']);

/** 节点改用别名作为地址（见 common.js 的 exportNodes）；SNI 与 WebSocket Host 未写明时取自服务器地址，这里写明原地址。 */
function viaAlias(p, alias) {
  const params = p.params.slice(), on = k => bool(getParam(p, k) || '');
  if ((TLS_TYPES.has(p.type) || on('tls')) && getParam(p, 'sni') === undefined) params.push(['sni', p.server]);
  const headers = getParam(p, 'ws-headers');
  if (on('ws') && !/(^|\|)\s*host\s*:/i.test(headers || '')) params.push(['ws-headers', (headers ? headers + '|' : '') + 'Host:' + p.server]);
  return Object.assign({}, p, { server: alias, params });
}

/**
 * 一个 Surge 节点（parseProxyLine 的结果，不经节点模型）按能力表 C 改写协议与参数，返回 {out, approx} 或 {skip}。
 * out 为 {type, server, port, params, positional}，其中前置代理仍是 Surge 中的名称，写出时由 proxyLine 换成输出写法。
 */
function dialectProxy(C, model, p) {
  const type = p.type === 'tuic' && C.tuicV5Only ? (getParam(p, 'token') ? null : 'tuic-v5') : p.type;
  if (p.type === 'tuic' && !type) return { skip: '只支持 TUIC v5' };
  if ((C.supported && !C.supported.has(type)) || (C.params && !C.params[type])) return { skip: REASON.unsupportedNode(p.type) };
  if (getParam(p, 'client-cert')) return { skip: REASON.clientCert };
  const up = getParam(p, 'underlying-proxy');
  const upBuiltin = up && (builtinName(up) || aliasOf(model, up));
  if (upBuiltin && builtinPolicy(C.builtins, upBuiltin) === null) return { skip: REASON.upstream(up) };
  const approx = [];
  let params = p.params.filter(([k]) => !PROXY_DROP_FOR_IOS.has(k));
  // Surfboard 与 Shadowrocket 都没有 REALITY 的 ML-DSA-65 签名验证，去掉后不校验签名，照常连接
  if (getParam(p, 'reality-mldsa65-verify')) { params = params.filter(([k]) => k !== 'reality-mldsa65-verify'); approx.push(REASON.mldsa65); }
  if (C.params) {
    if (getParam(p, 'shadow-tls-password')) return { skip: '不支持 Shadow TLS' };
    if (type === 'ss' && !C.ssCiphers.has(String(getParam(p, 'encrypt-method') || '').toLowerCase())) return { skip: REASON.cipher(getParam(p, 'encrypt-method')) };
    const keep = C.params[type].concat(C.common);
    params = params.filter(([k]) => {
      if (allowed(keep, k)) return true;
      if (!QUIET.has(k)) approx.push(REASON.noEquivalent(k));
      return false;
    });
    if (type === 'vmess') params = params.filter(([k, v]) => k !== 'encrypt-method' || /^(aes-128-gcm|chacha20-ietf-poly1305)$/i.test(v));
    if (type === 'snell' && parseInt(getParam(p, 'version') || '1', 10) > 4) approx.push('Snell v' + getParam(p, 'version') + ' 按 v4 连接');
  }
  let outType = type;
  if (C.rewrite) {
    const r = C.rewrite(type, params);
    if (r.skip) return r;
    outType = r.type; params = r.params; approx.push(...r.approx);
  }
  if (C.udpOn.has(type) && !params.some(([k]) => k === 'udp-relay')) params.push(['udp-relay', 'true']);
  const positional = !!C.positionalAuth && /^(http|https|socks5|socks5-tls)$/.test(type);
  return { out: { type: outType, server: p.server, port: p.port, params, positional }, approx };
}

/** 节点行：name 为输出名称，前置代理经 policy 换成输出写法，参数名为 C.upstreamParam。 */
function proxyLine(C, x, name, policy) {
  const params = x.params.map(([k, v]) => k === 'underlying-proxy' ? [C.upstreamParam || k, policy(v)] : [k, v]);
  if (x.positional) {
    const P = Object.fromEntries(params);
    const parts = [x.type, q(x.server), String(x.port)];
    if (P.username !== undefined) parts.push(q(P.username), q(P.password || ''));
    for (const [k, v] of params) if (k !== 'username' && k !== 'password') parts.push(k + '=' + q(v));
    return proxyNameForLine(name) + ' = ' + parts.join(', ');
  }
  return proxyToLine({ name, type: x.type, server: x.server, port: x.port, params });
}

/** 按能力表 C 生成配置正文；托管配置首行或 update-url 在应答时加上。返回 {text, nodeCount, groupCount, ruleCount, rulesetCount, rs}。 */
export function buildSurgeDialect(C, model, opts = {}) {
  const ID = C.id;
  const rep = model.report;
  const names = namer(C.reserved, undefined, n => model.groups.has(n));
  const { exported, outs, needGroups } = exportNodes(model, opts, ID, (p, ov, alias) => dialectProxy(C, model, alias ? viaAlias(p, alias) : p));
  claimNames(names, model, exported, needGroups);
  const policy = policyMapper(model, C.builtins, n => exported.has(n) || needGroups.has(n), names.of);

  const groupLines = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    const persistent = g.type === 'load-balance' && C.persistentLoadBalance && bool(getGP(g, 'persistent'));
    const type = persistent ? 'load-balance' : C.groupTypes[g.type];
    if (!type) { rep.groups.push({ item: gname, target: ID, reason: REASON.groupType(g.type) }); continue; }
    reportGroup(model, g, ID, type, { hidden: true });
    // Smart 已由 reportGroup 报告；旧式 ssid 组写成 subnet 组，条件与默认策略不变
    if (g.type !== type && g.type !== 'smart' && !(g.type === 'ssid' && type === 'subnet')) rep.approx.push({ item: gname, target: ID, reason: REASON.groupAs(g.type, type) });
    const parts = [type];
    if (type === 'subnet') {
      parts.push('default = ' + qName(subnetDefault(model, g, policy, ID, 'REJECT')));
      // 条件键不加引号写出，含逗号、等号、引号或首尾空白的无法写出
      const keyOf = c => { const k = c.ssid ? 'SSID:' + c.ssid : c.cellular ? 'TYPE:CELLULAR' : c.raw; return /[,="]/.test(k) || k !== k.trim() ? null : k; };
      for (const [key, to] of subnetEntries(model, g, policy, ID, keyOf)) parts.push(key + ' = ' + qName(to));
    } else {
      parts.push(...groupPolicies(model, g, policy, ID, 'REJECT').map(qName));
      const keep = (C.groupParams[type] || []).concat(C.groupCommon);
      for (const [k, v] of g.params) {
        if (!keep.includes(k)) continue;
        if (k === 'url' && C.httpTestUrl && !isHttpUrl(v)) { rep.approx.push({ item: gname, target: ID, reason: REASON.httpTestUrl }); continue; }
        parts.push(k + '=' + (k === 'hidden' && C.hiddenAsNumber ? (bool(v) ? '1' : '0') : q(v)));
      }
    }
    groupLines.push(proxyNameForLine(names.of(gname)) + ' = ' + parts.join(', '));
  }

  const refs = rulesetRefs(model);
  const used = new Set();
  const spec = SURGE_DIALECT[ID];
  const ruleLines = [];
  const final = eachRule(model, ID, policy, (r, pol) => {
    pol = qName(pol);
    if (isRulesetRule(r)) { used.add(r.value); ruleLines.push(rulesetLine(C, model, refs, r, pol)); return; }
    const x = surgeDialectExpr(spec, r);
    if (!x) { rep.rules.push({ item: shortRule(r), target: ID, reason: REASON.unsupportedRule }); return; }
    ruleLines.push(surgeDialectLine(x, pol));
  });
  ruleLines.push('FINAL,' + (final ? qName(final) : 'DIRECT'));

  const out = [headerComment(), '', '[General]', ...C.general(model), '', '[Proxy]'];
  for (const name of exported) out.push(proxyLine(C, outs.get(name), names.of(name), policy));
  out.push('', '[Proxy Group]', ...groupLines, '', '[Rule]', ...ruleLines);
  if (opts.exportSecrets && C.wireguardSections) out.push(...wireguardSections(model, exported, ['client-id', 'prefer-ipv6']));
  out.push(...hostSection(model, ID, C.hostSetKeys));
  if (C.passthrough) out.push(...passthroughSections(model, ID));
  else reportRewrites(model, ID);
  out.push('');
  return { text: out.join('\n'), nodeCount: exported.size, groupCount: groupLines.length, ruleCount: ruleLines.length, rulesetCount: used.size, rs: refs.dump() };
}

/**
 * 按能力表 C 的发布前检查 check(生成结果)（见 checkSurgeFormat）：策略组类型为 C.groupTypes 中的写法，规则按 SURGE_DIALECT 的能力检查，
 * 规则集地址为 http(s) 原地址或本客户端格式的 Aether 规则集地址。
 */
export function checkSurgeDialect(C) {
  const groupTypes = new Set(Object.values(C.groupTypes).concat(C.persistentLoadBalance ? ['load-balance'] : []));
  return checkSurgeFormat({ builtins: C.reserved, upstream: C.upstreamParam || 'underlying-proxy', groupTypes,
    ruleOk: r => surgeDialectRuleOk(SURGE_DIALECT[C.id], r), rulesetFmts: [C.id], localSets: false });
}

/** RULE-SET / DOMAIN-SET：客户端能直接读取原文件时分发原地址，否则由 Aether 转换后提供。 */
function rulesetLine(C, model, refs, r, pol) {
  const ref = refs.sourceOf(r.value, r.type === 'DOMAIN-SET');
  const opts = r.opts.filter(o => C.rulesetOpts.has(String(o).split('=')[0].trim().toLowerCase()));
  let url = ref.url;
  if (ref.src) {
    const conv = convertRuleset(C.id, ref.src, { resolve: refs.resolve });
    if (conv.dropped) model.report.rulesets.push({ item: shortRule(r), target: C.id, reason: REASON.rulesetDropped(conv.dropped) });
    if (!conv.same || !url) url = refs.url(C.id, ref.id);
  } else {
    model.report.rulesets.push({ item: shortRule(r), target: C.id, reason: REASON.rulesetUnchecked });
  }
  // Aether 提供的转换结果都是规则集格式；只有原样分发的 DOMAIN-SET 保留原类型
  const type = r.type === 'DOMAIN-SET' && url === ref.url ? 'DOMAIN-SET' : 'RULE-SET';
  return [type, url, pol].concat(opts).join(',');
}
