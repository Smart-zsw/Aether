/**
 * 各客户端共用的导出工具：名称改写、节点导出与策略映射、分级节点的门槛与报告、策略组成员与报告、规则遍历与切分、规则集引用登记，
 * [General] 的常用取值，以及 [Host]、重写与脚本等段的通用处理。报告文案见 reason.js。
 */
import { getGP, groupMembers, computeClosure, pruneByUpstream } from '../surge/model.js';
import { ALIAS_TYPES, LAN_RULESET, builtinName, dnsList, getParam, kvGet, parseKV } from '../surge/parse.js';
import { bool, compareVersion, hasOwn, hash, isComment, lineSafe, lines, listFew, maskUrl, splitTop, unq, wildcard } from '../util/text.js';
import { parseUri } from '../util/uri.js';
import { VERSION } from '../version.js';
import { hexToBase64 } from '../util/base64.js';
import { isTlsType } from '../nodes/model.js';
import { surgeProxyToNode } from '../nodes/parse/surge.js';
import { REASON } from './reason.js';
import { gateOf, titlesText, topFeature, versionText } from './features.js';
import { gate } from './gates.js';

/**
 * 发布内容里指向 Aether 自身的地址写成 {{AETHER}}<路径>{{/AETHER}}：应答时 AETHER 替换为订阅地址的公共部分
 * （https://域名:端口/aether/令牌/），AETHER_END 替换为该次应答的 client 查询参数（可为空），两者都是整段替换。
 */
export const AETHER = '{{AETHER}}', AETHER_END = '{{/AETHER}}';

/** 订阅地址公共部分之后的路径 → 正文中的 Aether 地址。 */
export const aetherUrl = path => AETHER + path + AETHER_END;

/** 配置首行注释；note 为客户端需要的补充说明。 */
export function headerComment(note) {
  return '# 由 Aether ' + VERSION + ' 根据 Surge for Mac 配置自动生成，请勿手动修改。' + (note || '');
}

const FULLWIDTH = { ',': '，', '=': '＝', '"': '＂' };

/** 名称修正：把 chars 中列出的字符（英文逗号、等号、双引号）换成全角，并去掉首尾空白。 */
export const fixName = chars => s => String(s).replace(/[,="]/g, c => chars.includes(c) ? FULLWIDTH[c] : c).trim();

/**
 * 重名加序号：返回 unique(名称)，名称已用过时依次加「 2」「 3」…，并登记结果。
 * ignoreCase 表示比较时不区分大小写；taken 为预先占用的名称。
 */
export function uniqueNamer({ ignoreCase = false, taken = [] } = {}) {
  const key = s => ignoreCase ? s.toLowerCase() : s;
  const used = new Set(Array.from(taken, key));
  return base => {
    let n = base;
    for (let i = 2; used.has(key(n)); i++) n = base + ' ' + i;
    used.add(key(n));
    return n;
  };
}

/**
 * 名称改写：名称先经过 lineSafe，再由 fix(name) 修正客户端无法表示的字符；与内置策略名（不区分大小写）相同时，策略组加「 组」、节点加「 节点」
 * （如 Proxy → Proxy 组）；与已用的名称（不区分大小写）重复时加序号。isGroup(原名) 判断是否为策略组。
 * of(原名) 给出输出名，同一原名始终得到同一结果；fresh(名称) 生成一个不对应任何原名的新名称（前置代理副本等），
 * 应在原名都登记过之后调用（见 claimNames），以免占用原名。
 */
export function namer(reserved, fix = s => s, isGroup = () => false) {
  const builtin = new Set(Array.from(reserved, x => x.toLowerCase()));
  const unique = uniqueNamer({ ignoreCase: true, taken: builtin });
  const out = new Map();
  return {
    of(name) {
      if (!out.has(name)) {
        const fixed = fix(lineSafe(name));
        out.set(name, unique(builtin.has(fixed.toLowerCase()) ? fixed + (isGroup(name) ? ' 组' : ' 节点') : fixed));
      }
      return out.get(name);
    },
    fresh: name => unique(fix(lineSafe(name))),
  };
}

/** 按节点、策略组的顺序登记全部原名；各客户端在写出任何名称之前调用。 */
export function claimNames(names, model, exported, needGroups) {
  for (const n of exported) names.of(n);
  for (const g of model.groupOrder) if (needGroups.has(g)) names.of(g);
}

/** 内置策略的别名节点（如 MyDirect = direct）对应的 Surge 内置策略名，不是别名时为 null。 */
export function aliasOf(model, name) {
  const p = model.proxies.get(name);
  return p && hasOwn(ALIAS_TYPES, p.type) ? ALIAS_TYPES[p.type] : null;
}

/**
 * Surge 内置策略 b 在客户端中的写法。builtins 为客户端支持的内置策略（Surge 中的名称 → 客户端写法）；
 * 其中没有的拒绝类策略（如 REJECT-TINYGIF）按 REJECT 处理，其他没有对应项的（如 CELLULAR）为 null。
 */
export function builtinPolicy(builtins, b) {
  if (hasOwn(builtins, b)) return builtins[b];
  return b.startsWith('REJECT') && hasOwn(builtins, 'REJECT') ? builtins.REJECT : null;
}

/**
 * 策略映射：Surge 中的策略名 → 客户端中的写法，不可用时为 null。
 * 内置策略与内置策略的别名节点按 builtinPolicy(builtins, …) 映射；其余策略 ok(名称) 时用 rename 改写后的名称。
 */
export function policyMapper(model, builtins, ok, rename) {
  return n => {
    if (!n) return null;
    const b = builtinName(n) || aliasOf(model, n);
    if (b) return builtinPolicy(builtins, b);
    return ok(n) ? rename(n) : null;
  };
}

/** 节点参数中只对本机有效的项（绑定网络接口），导出时去掉。 */
export const PROXY_DROP_FOR_IOS = new Set(['interface', 'allow-other-interface', 'dns-follow-interface']);

/** 含私钥或登录密码的节点类型（WireGuard、SSH），开启「导出含私钥的节点」后才导出。 */
const SECRET_TYPES = new Set(['wireguard', 'ssh']);

/**
 * 配置 [Keystore] 中名为 name 的 WireGuard 私钥条目（name = type=wireguard-private-key, base64=<私钥>）中的私钥，
 * 写成标准 Base64：条目中的私钥可以是标准 Base64，也可以是 64 位十六进制（Surge 回写时用十六进制）。
 * 没有这个条目时为 null，条目不是带 base64 的 wireguard-private-key 时为 false。
 */
function keystoreWireguardKey(model, name) {
  const v = kvGet(model.keystore, name);
  if (v === undefined) return null;
  const P = {};
  for (const part of splitTop(v)) { const i = part.indexOf('='); if (i > 0) P[part.slice(0, i).trim()] = unq(part.slice(i + 1)); }
  if (P.type !== 'wireguard-private-key' || !P.base64) return false;
  return /^[0-9a-fA-F]{64}$/.test(P.base64) ? hexToBase64(P.base64) : P.base64;
}

/**
 * WireGuard 节点引用的 [WireGuard] 段：{name, kvs}，没有时为 null。段用 private-key-keystore-name 引用私钥时另有 key：
 * 配置 [Keystore] 中该条目的私钥（见 keystoreWireguardKey），条目不在配置中（私钥保存在设备钥匙串）时为 null，
 * 条目在配置中但不是带 base64 的 wireguard-private-key 时为 false。
 */
function wireguardSection(model, p) {
  const sec = p.type === 'wireguard' && getParam(p, 'section-name');
  if (!sec || !hasOwn(model.wireguard, sec)) return null;
  const kvs = model.wireguard[sec], ks = kvGet(kvs, 'private-key-keystore-name');
  return ks === undefined ? { name: sec, kvs } : { name: sec, kvs, key: keystoreWireguardKey(model, ks) };
}

/**
 * 所有客户端都不导出的节点：external 仅 macOS 可用，Tailscale 与本机设备绑定，WireGuard 段引用的私钥保存在设备钥匙串中
 * （配置 [Keystore] 中没有这个条目，其他设备上没有这把私钥），含私钥的类型未开启导出。返回原因或 null。
 */
function platformSkip(model, p, opts) {
  if (p.type === 'external') return REASON.macOnly('external');
  if (p.type === 'tailscale') return REASON.deviceBound('Tailscale');
  const wg = wireguardSection(model, p);
  if (wg && wg.key === null) return REASON.wireguardKeychain;
  if (wg && wg.key === false) return REASON.wireguardKeystoreInvalid;
  if (SECRET_TYPES.has(p.type) && !opts.exportSecrets) return REASON.secret;
  return null;
}

/** [WireGuard] 段中只作用于本机的参数：peer-passthrough-ports 作用于本机这些端口与对端之间的流量，导出时去掉。 */
const WIREGUARD_LOCAL = new Set(['peer-passthrough-ports']);

/**
 * 导出的 WireGuard 节点引用的 [WireGuard] 段的行，多个节点引用同一段时只写一次。去掉只作用于本机的参数与 drop 中的参数；
 * 私钥在配置 [Keystore] 中的，private-key-keystore-name 换成 private-key 直接写入私钥，导出的配置不依赖密钥库。
 */
export function wireguardSections(model, exported, drop = []) {
  const out = [], done = new Set();
  for (const name of exported) {
    const wg = wireguardSection(model, model.proxies.get(name));
    if (!wg || done.has(wg.name)) continue;
    done.add(wg.name);
    out.push('', '[WireGuard ' + wg.name + ']');
    for (const kv of wg.kvs) {
      if (WIREGUARD_LOCAL.has(kv.key) || drop.includes(kv.key)) continue;
      out.push(kv.key === 'private-key-keystore-name' ? 'private-key = ' + wg.key : kv.key + ' = ' + kv.value);
    }
  }
  return out;
}

/**
 * 节点改用别名作为地址（alias 见 exportNodes）。SNI 与 WebSocket、HTTP 传输的 Host 未写明时取自服务器地址，这里写明原地址，握手内容不变。
 * 带 TLS 的 SOCKS5 没有 SNI 字段，保持原地址。
 */
function nodeViaAlias(node, alias) {
  const tls = node.tls || isTlsType(node.type);
  if (node.type === 'socks5' && tls) return node;
  const n = Object.assign({}, node, { server: alias });
  const sni = n.type === 'vmess' || n.type === 'vless' ? 'servername' : 'sni';
  if (tls && !n[sni]) n[sni] = node.server;
  if (n.network === 'ws' || n.network === 'http') {
    const key = n.network + '-opts', headers = (n[key] || {}).headers || {};
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'host')) {
      n[key] = Object.assign({}, n[key], { headers: Object.assign({}, headers, { Host: n.network === 'ws' ? node.server : [node.server] }) });
    }
  }
  return n;
}

/**
 * 一个 Surge 节点 → 节点模型 → 客户端节点。订阅写入的节点直接使用保存的节点对象（override），避免经 Surge 写法转换造成的信息损失。
 * toClient(节点模型) 与本函数都返回 {out, approx, needs（用到的分级特性的键，可省略）} 或 {skip}。
 * alias 不为空时节点改用它作为地址（见 exportNodes）。
 */
export function convertNode(p, override, toClient, alias) {
  let node = override, approx = [];
  if (!node) {
    const r = surgeProxyToNode(p);
    if (r.skip) return { skip: r.skip };
    node = r.node; approx = r.approx;
  }
  const x = toClient(alias ? nodeViaAlias(node, alias) : node);
  return x.skip ? x : { out: x.out, approx: approx.concat(x.approx || []), needs: x.needs };
}

/** 节点服务器域名在 [Host] 中的别名（自上而下第一个匹配的条目），没有或条目不导出（见 hostEntries）时为空。 */
function serverAlias(model, server) {
  const host = String(server || '').toLowerCase();
  const kv = model.host.find(e => !e.key.includes(':') && wildcard(e.key.toLowerCase(), host));
  return kv && kv.parsed.alias && !(kv.parsed.servers || []).some(isPrivateDns) ? kv.parsed.alias : '';
}

/**
 * 按客户端能力导出节点：遍历需要导出的节点，先去掉所有客户端都不导出的（见 platformSkip）；内置策略的别名节点
 * 除非 keepAliases 都不作为节点导出（由策略映射处理）；其余交给 convert(p, override, alias)，它返回 {out, approx, needs} 或 {skip}。
 * alias 为服务器域名在 [Host] 中的别名（没有时为空）：解析节点域名时不跟随别名、或不能为别名指定 DNS 服务器的客户端，用它作为节点地址。
 * 再剔除前置代理（underlying-proxy）不在导出范围内的节点，前置可以成链。
 * 返回 {exported: Set（按 proxyOrder 的顺序）, outs: Map(名称 → out), needs: Map(名称 → 用到的分级特性，只含用到的), needGroups}。
 * target 为报告中的客户端 id。
 */
export function exportNodes(model, opts, target, convert, keepAliases = false) {
  const rep = model.report;
  const { needGroups, needNodes } = computeClosure(model);
  const exported = new Set(), outs = new Map(), needs = new Map();
  for (const name of model.proxyOrder) {
    if (!needNodes.has(name)) continue;
    const p = model.proxies.get(name);
    const override = opts.nodeOverrides && opts.nodeOverrides.get(name);
    if (!override && !keepAliases && aliasOf(model, name)) continue;
    const skip = platformSkip(model, p, opts);
    const r = skip ? { skip } : convert(p, override, serverAlias(model, p.server));
    if (r.skip) { rep.nodes.push({ item: name, target, reason: r.skip }); continue; }
    if (r.approx && r.approx.length) rep.approx.push({ item: name, target, reason: r.approx.join('；') });
    exported.add(name); outs.set(name, r.out);
    if (r.needs && r.needs.length) needs.set(name, r.needs);
  }
  const ok = n => !!builtinName(n) || !!aliasOf(model, n) || exported.has(n) || needGroups.has(n);
  pruneByUpstream(exported, name => getParam(model.proxies.get(name), 'underlying-proxy'), ok,
    (name, up) => rep.nodes.push({ item: name, target, reason: REASON.upstream(up) }));
  return { exported, outs, needs, needGroups };
}

/**
 * 同类说明的节点在报告中合为一条（target 为客户端 id）。add(分组键, 节点名, 特性 key 列表, reason) 登记一个节点，
 * reason(节点数, 组内全部特性 key 的集合) 给出这一组的说明，取这一组第一次登记时的；done() 为每组写一条近似转换，
 * 项目列出前三个节点名，更多时加「等」（见 listFew）。
 */
export function nodeSummary(model, target) {
  const groups = new Map();
  return {
    add(key, name, keys, reason) {
      if (!groups.has(key)) groups.set(key, { names: [], keys: new Set(), reason });
      const g = groups.get(key);
      g.names.push(name);
      keys.forEach(k => g.keys.add(k));
    },
    done() {
      for (const g of groups.values()) model.report.approx.push({ item: listFew(g.names, ' 等'), target, reason: g.reason(g.names.length, g.keys) });
    },
  };
}

/**
 * 分级节点自身的门槛（target 为客户端 id）：needs 为节点名 → 用到的分级特性（见 exportNodes），只计门槛高于 floor 的特性
 * （floor 为空时全部计入），没有这样的特性的节点不分级。返回 Map(输出名 → {key, at, since, keys})：key、at、since 为其中门槛最高的
 * 特性（见 topFeature），keys 为计入的特性。
 */
export function ownGates(target, exported, needs, names, floor = '') {
  const own = new Map();
  for (const [src, keys] of needs) {
    if (!exported.has(src)) continue;
    const high = floor ? keys.filter(k => compareVersion(gateOf(target, k), floor) > 0) : keys;
    if (high.length) own.set(names.of(src), Object.assign(topFeature(target, high), { keys: high }));
  }
  return own;
}

/**
 * 有门槛的节点按门槛与原因合并写进报告（见 nodeSummary）：门槛来自节点自身特性的（own，见 ownGates）说明特性与起始版本，
 * 来自前置代理的说明前置代理需要的版本。at(输出名) 为节点的门槛（见 gates.js 的 policyGates）。返回用到的分级特性（键的列表）。
 */
export function reportGated(model, target, exported, names, own, at) {
  const features = new Set(), sum = nodeSummary(model, target);
  for (const src of exported) {
    const name = names.of(src), v = at(name);
    if (!v) continue;
    const mine = own.get(name);
    if (mine) mine.keys.forEach(k => features.add(k));
    if (mine && mine.at === v) sum.add('node ' + v, src, mine.keys, (n, keys) => REASON.versionNode(n, mine.since, titlesText(target, keys, '或')));
    else sum.add('upstream ' + v, src, [], n => REASON.versionUpstream(n, versionText(target, v)));
  }
  sum.done();
  return Array.from(features);
}

// ───────────────────────────── 策略组 ─────────────────────────────

/** 按网络选择策略的策略组：subnet，以及 Surge 旧式的 ssid。 */
export const isSubnetGroup = g => g.type === 'subnet' || g.type === 'ssid';

/** 测速间隔与容差（url-test）：interval、tolerance，未设置时为 600 秒与 100 毫秒。 */
export function groupTiming(g) {
  return { interval: parseInt(getGP(g, 'interval') || '600', 10), tolerance: parseInt(getGP(g, 'tolerance') || '100', 10) };
}

/**
 * 策略组层面的报告：Smart 组按 type（客户端中的类型）处理；客户端不支持时（caps.upstream、caps.hidden 为 false），
 * 策略组的前置代理与隐藏写进报告。
 */
export function reportGroup(model, g, target, type, caps = {}) {
  const rep = model.report;
  if (g.type === 'smart') rep.approx.push({ item: g.name, target, reason: REASON.groupAs('smart', type) });
  if (!caps.upstream && getGP(g, 'underlying-proxy')) rep.groups.push({ item: g.name, target, reason: REASON.groupUpstream });
  if (!caps.hidden && bool(getGP(g, 'hidden'))) rep.approx.push({ item: g.name, target, reason: REASON.hidden });
}

/** subnet / ssid 策略组的默认策略在客户端中的写法；不可用时为 rejectName，设置了默认策略的写进报告。 */
export function subnetDefault(model, g, policy, target, rejectName) {
  const def = getGP(g, 'default');
  const v = def ? policy(def) : null;
  if (v) return v;
  if (def) model.report.groups.push({ item: g.name, target, reason: REASON.subnetDefault(def) });
  return rejectName;
}

/**
 * 策略组成员在客户端中的写法：按 Surge 展开的成员（见 groupMembers）逐个映射，去掉不可用的并去重。
 * subnet / ssid 组按普通策略组写出时，默认策略排在首位（见 subnetDefault）。没有可用成员时只留 rejectName，并写进报告。
 */
export function groupPolicies(model, g, policy, target, rejectName) {
  const out = [];
  const add = x => { if (x && !out.includes(x)) out.push(x); };
  let def;
  if (isSubnetGroup(g)) {
    def = getGP(g, 'default');
    add(subnetDefault(model, g, policy, target, rejectName));
  }
  for (const m of groupMembers(model, g)) if (m !== def) add(policy(m));
  if (!out.length) {
    out.push(rejectName);
    model.report.groups.push({ item: g.name, target, reason: REASON.empty });
  }
  return out;
}

/**
 * subnet 条件（键已去掉引号）→ {ssid: 名称}、{cellular: true}、{raw: 原写法}（BSSID、ROUTER 等其他带前缀的条件）或 null（无法识别）。
 * legacy 表示 Surge 旧式 ssid 组：cellular 表示蜂窝网络，其他不带上述前缀的键都是 SSID 名称（可含冒号）。
 */
function subnetCondition(k, legacy) {
  const m = /^SSID:(.+)$/i.exec(k);
  if (m) return { ssid: m[1] };
  if (/^TYPE:CELLULAR$/i.test(k) || (legacy && /^cellular$/i.test(k))) return { cellular: true };
  if (/^(BSSID|ROUTER|TYPE|MCCMNC):/i.test(k)) return { raw: k };
  if (legacy && k) return { ssid: k };
  return null;
}

/**
 * subnet / ssid 组的条件在客户端中的写法：keyOf(条件，见 subnetCondition) 给出客户端的条件写法，不支持时为 null。
 * 条件无法转换或策略不可用的写进报告。返回 [[条件写法, 客户端中的策略]]。
 */
export function subnetEntries(model, g, policy, target, keyOf) {
  const out = [];
  for (const [k, v] of g.subnet) {
    const c = subnetCondition(k, g.type === 'ssid'), to = policy(v);
    const key = c && keyOf(c);
    if (key && to) out.push([key, to]);
    else model.report.groups.push({ item: g.name, target, reason: REASON.subnetCondition(k) });
  }
  return out;
}

/** 测速地址是否为 http（部分客户端只接受 http）。 */
export const isHttpUrl = u => /^http:\/\//i.test(String(u || ''));

/** DNS 可以是裸地址、带端口的地址或加密 DNS URL。裸 IPv6 的末段不是端口。 */
function isPrivateDns(server) {
  const uri = parseUri(server);
  const host = uri ? uri.host : server.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1').replace(/^(\d+(?:\.\d+){3}):\d+$/, '$1');
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) ||
    /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host) || host === '::1' || host.toLowerCase() === 'localhost';
}

// ───────────────────────────── 规则 ─────────────────────────────

/** 规则在报告中的写法：地址经过遮盖，过长时截断。 */
export function shortRule(r) {
  const s = r.raw || (r.type + (r.value ? ',' + r.value : ''));
  return s.replace(/https?:\/\/[^,\s"]+/g, m => maskUrl(m)).slice(0, 160);
}

/** 是否为引用规则集的规则（RULE-SET 或 DOMAIN-SET）。 */
export const isRulesetRule = r => r.type === 'RULE-SET' || r.type === 'DOMAIN-SET';

/** 规则集是否为本地文件（不是远程地址、内联规则集、LAN 或 SYSTEM）。 */
export function isLocalRuleset(model, v) {
  return v !== 'LAN' && v !== 'SYSTEM' && !/^https?:\/\//i.test(v) && !hasOwn(model.inlineRulesets, v);
}

/**
 * 遍历 [Rule]（Surge 以外的客户端）：Ponte 设备策略、策略映射不到的规则、SYSTEM 与本地规则集写进报告并跳过，
 * 其余规则以 each(规则, 客户端中的策略) 处理。遇到 FINAL 时结束，返回 FINAL 的策略；没有可用的 FINAL 时返回 null。
 */
export function eachRule(model, target, policy, each) {
  const rep = model.report;
  const skip = (r, reason) => rep.rules.push({ item: shortRule(r), target, reason });
  for (const r of model.rules) {
    if (r.policy && /^DEVICE:/i.test(r.policy)) { skip(r, REASON.ponte); continue; }
    const pol = policy(r.policy);
    if (!pol) { skip(r, REASON.policy(r.policy)); continue; }
    if (r.type === 'FINAL') return pol;
    if (isRulesetRule(r)) {
      if (r.value === 'SYSTEM') { skip(r, REASON.system); continue; }
      if (isLocalRuleset(model, r.value)) { skip(r, REASON.localRuleset); continue; }
    }
    each(r, pol);
  }
  return null;
}

/**
 * 本地与远程规则的切分（Loon、Quantumult X 都先匹配本地规则、再按顺序匹配远程规则）：第一个规则集之前的普通规则写在本地，
 * 之后的规则集与连续的普通规则段按原顺序写成远程资源。资源标签先经 fix 修正字符，再对重复的加序号。
 * segLine(规则段的行, 标签, 分段键) 生成规则段的远程资源行；分段键不同的相邻规则分在不同的段。
 */
export function ruleSplitter(fix, segLine) {
  const local = [], remote = [];
  const unique = uniqueNamer();
  let seg = null;
  const tag = t => unique(fix(t));
  const flush = () => {
    if (!seg) return;
    remote.push(segLine(seg.lines, tag(segmentName(seg.rules)), seg.key));
    seg = null;
  };
  return {
    local, remote,
    /** 普通规则：本地写 localLines，规则段里写 segLines。 */
    rule(r, localLines, segLines, key) {
      if (!remote.length && !seg) { local.push(...localLines); return; }
      if (seg && seg.key !== key) flush();
      if (!seg) seg = { key, lines: [], rules: [] };
      seg.lines.push(...segLines);
      seg.rules.push(r);
    },
    /** 规则集：结束当前的规则段，line(标签修正与去重函数) 生成远程资源行。 */
    ruleset(line) { flush(); remote.push(line(tag)); },
    end: flush,
  };
}

/**
 * 规则集标识（规则集地址 rules/<格式>/<标识> 中的一段）的前缀：远程规则集 r、远程 DOMAIN-SET d（其后为地址的哈希，与缓存键一致）、
 * 内联规则集 i、规则段 s（其后为内容的哈希）；LAN 的标识固定为 lan。
 */
const RULESET_ID = { remote: 'r', domainSet: 'd', inline: 'i', segment: 's', lan: 'lan' };

/** 规则集标识 → {kind: 'lan' | 'segment' | 'inline' | 'remote'}，remote 另有 domainSet 与地址的哈希 hash；无法识别时为 null。 */
export function parseRulesetId(id) {
  if (id === RULESET_ID.lan) return { kind: 'lan' };
  const p = id[0];
  if (p === RULESET_ID.segment) return { kind: 'segment' };
  if (p === RULESET_ID.inline) return { kind: 'inline' };
  if (p === RULESET_ID.remote || p === RULESET_ID.domainSet) return { kind: 'remote', domainSet: p === RULESET_ID.domainSet, hash: id.slice(1) };
  return null;
}

/**
 * 规则集引用登记。sourceOf(规则集值, 是否 DOMAIN-SET) 返回 {id, url, src}，本地文件返回 null：
 * id 为 Aether 规则集地址里的标识（见 RULESET_ID）；url 为远程规则集的原地址，LAN 与内联规则集没有；
 * src 为 {text, domainSet}，远程规则集的内容不可用时为 null。
 * url(格式, id, 附加段) 生成由 Aether 转换后提供的地址，并记下允许访问的 id；dump() 给出发布时需要保存的内容。
 */
export function rulesetRefs(model) {
  const allow = new Set(), inline = {}, segs = {};
  const resolve = url => { const x = model.rulesets[url]; return x && x.text != null ? x.text : null; };
  return {
    resolve,
    sourceOf(value, domainSet) {
      if (value === 'LAN') return { id: RULESET_ID.lan, src: { text: LAN_RULESET, domainSet: false } };
      if (hasOwn(model.inlineRulesets, value)) {
        const id = RULESET_ID.inline + hash(value);
        inline[id] = model.inlineRulesets[value];
        return { id, src: { text: inline[id], domainSet: false } };
      }
      if (!/^https?:\/\//i.test(value)) return null;
      const text = resolve(value);
      return { id: (domainSet ? RULESET_ID.domainSet : RULESET_ID.remote) + hash(value), url: value, src: text == null ? null : { text, domainSet } };
    },
    url(fmt, id, extra) {
      allow.add(id);
      return aetherUrl('rules/' + fmt + '/' + id + (extra ? '/' + extra : '') + '.list');
    },
    /** 一段已转换好的规则（[Rule] 中连续的普通规则）作为规则集文件提供，返回其地址。 */
    segment(fmt, rows) {
      const text = rows.join('\n') + '\n';
      const id = RULESET_ID.segment + hash(fmt + '\n' + text);
      segs[id] = text;
      allow.add(id);
      return aetherUrl('rules/' + fmt + '/' + id + '.list');
    },
    dump() { return { allow: Array.from(allow), inline: Object.fromEntries(Object.entries(inline).filter(([id]) => allow.has(id))), segs }; },
  };
}

/** 名称中的英文逗号换成全角：规则与资源行都以逗号分隔各字段。 */
const fixComma = fixName(',');

/**
 * 规则集在各客户端中的显示名称（Loon、Quantumult X 的资源标签，Stash、Clash 的规则集名称）。
 * 远程规则集取文件名（不含扩展名）；不同地址的文件名相同时，这些规则集都带上所在目录（如 non_ip/netflix 与 ip/netflix）。
 * 内联规则集用 Surge 中的名称。名称中的逗号换成全角，重复的加序号。
 */
export function rulesetNames(model) {
  const values = new Set();
  const walk = r => { if (isRulesetRule(r) && r.value) values.add(r.value); (r.subs || []).forEach(walk); };
  model.rules.forEach(walk);
  const parts = v => {
    const path = String(v).replace(/[?#].*$/, '').replace(/^https?:\/\/[^/]+/i, '').split('/').filter(Boolean);
    return path.map(s => { try { return decodeURIComponent(s); } catch (e) { return s; } });
  };
  const file = v => { const p = parts(v); return (p[p.length - 1] || 'rules').replace(/\.[A-Za-z0-9]+$/, ''); };
  const isUrl = v => /^https?:\/\//i.test(v);
  const count = {};
  for (const v of values) if (isUrl(v)) count[file(v)] = (count[file(v)] || 0) + 1;
  const out = new Map(), unique = uniqueNamer();
  for (const v of values) {
    let n = v;
    if (isUrl(v)) {
      n = file(v);
      const p = parts(v);
      if (count[n] > 1 && p.length > 1) n = p[p.length - 2] + '/' + n;
    }
    out.set(v, unique(fixComma(n)));
  }
  return v => out.get(v) || fixComma(v);
}

/** 一段普通规则（[Rule] 中连续的规则）的显示名称：单条写「类型 值」，多条写「第一条 等 N 条」。 */
function segmentName(rules) {
  const desc = r => r.subs ? r.type + ' 组合规则' : (r.type + ' ' + String(r.value == null ? '' : r.value)).trim();
  const first = fixComma(desc(rules[0]));
  return rules.length > 1 ? first + ' 等 ' + rules.length + ' 条' : first;
}

// ───────────────────────────── [General] 的常用取值 ─────────────────────────────

/** 未设置 proxy-test-url 时使用的测速地址。 */
const DEFAULT_TEST_URL = 'http://www.gstatic.com/generate_204';

/** 节点测速地址：proxy-test-url，未设置时为 DEFAULT_TEST_URL。 */
export const testUrl = model => kvGet(model.general, 'proxy-test-url') || DEFAULT_TEST_URL;

/** 测速超时（秒）：test-timeout，未设置或无效时为 null。 */
export function testTimeout(model) {
  const v = parseFloat(kvGet(model.general, 'test-timeout'));
  return v > 0 ? v : null;
}

/** 是否开启 IPv6（ipv6，未设置时为关闭）。 */
export const ipv6On = model => bool(kvGet(model.general, 'ipv6') || 'false');

export const dnsServers = model => dnsList(model.general, 'plain');
export const encryptedDns = model => dnsList(model.general, 'encrypted');

/**
 * 加密 DNS 按协议分类：schemes 为 {协议: 分类名}（如 {https: 'doh', quic: 'doq'}），协议不在其中的写进报告。
 * 返回 {分类名: [地址]}，地址保持原样。
 */
export function encryptedDnsBy(model, target, schemes) {
  const out = {};
  for (const u of encryptedDns(model)) {
    const scheme = (/^([a-z0-9]+):\/\//i.exec(u) || [])[1];
    const kind = scheme && schemes[scheme.toLowerCase()];
    if (kind) (out[kind] = out[kind] || []).push(u);
    else model.report.other.push({ item: '[General] encrypted-dns-server ' + u.split('://')[0], target, reason: REASON.encryptedDns });
  }
  return out;
}

/** 不经过 VPN 的路由：tun-excluded-routes，旧写法 bypass-tun。 */
export const tunExcluded = model => kvGet(model.general, 'tun-excluded-routes') || kvGet(model.general, 'bypass-tun');

// ───────────────────────────── [Host]、重写与脚本 ─────────────────────────────

/**
 * [Host] 条目：去掉 DNS 服务器指向局域网的条目（server: 单独使用或跟在别名后）与以规则集为键的条目
 * （setKeys 表示客户端支持以规则集为键，这时只去掉引用本地文件的），写进报告。返回保留的条目。
 */
export function hostEntries(model, target, setKeys) {
  const rep = model.report, out = [];
  for (const kv of model.host) {
    const item = '[Host] ' + kv.key;
    if ((kv.parsed.servers || []).some(isPrivateDns)) { rep.other.push({ item, target, reason: '指向局域网 DNS 服务器' }); continue; }
    if (/^(RULE-SET|DOMAIN-SET):/i.test(kv.key)) {
      if (!setKeys) { rep.other.push({ item, target, reason: '不支持以规则集为键' }); continue; }
      if (!/^(RULE-SET|DOMAIN-SET):https?:\/\//i.test(kv.key)) { rep.other.push({ item, target, reason: REASON.localRuleset }); continue; }
    }
    out.push(kv);
  }
  return out;
}

/**
 * Surge 写法的 [Host] 段。别名后用 server: 指定 DNS 服务器的条目，Surge 按版本写成新旧两行；Surfboard 与 Shadowrocket 没有这种写法，
 * 拆成别名与「别名目标 = server:」两行，节点地址已直接写成别名（见 exportNodes）。它们的说明只有单个服务器的写法，取第一个。
 */
export function hostSection(model, target, setKeys, used) {
  const out = [];
  const since = target === 'surge' && gateOf(target, 'host-alias-server');
  for (const kv of hostEntries(model, target, setKeys)) {
    const { alias, servers } = kv.parsed;
    const raw = kv.raw.trim();
    if (!alias || !servers) { out.push(raw); continue; }
    const bare = kv.key + ' = ' + alias;
    if (since) {
      used.add('host-alias-server');
      out.push(gate(since, '', raw), gate('', since, bare));
    } else {
      const own = alias + ' = server:' + servers[0];
      out.push(bare);
      if (!out.includes(own)) out.push(own);
      if (servers.length > 1) model.report.approx.push({ item: '[Host] ' + kv.key, target, reason: REASON.hostFirstServer });
    }
  }
  return out.length ? ['', '[Host]'].concat(out) : [];
}

const REWRITE_SECTIONS = ['URL Rewrite', 'Header Rewrite', 'Body Rewrite', 'Map Local', 'Script'];
const hasContent = (model, sec) => lines(model.sections[sec]).some(l => !isComment(l));

/**
 * 与 Surge 写法相同的重写、脚本、[SSID Setting] 与 [MITM] 段（MITM 不带证书）；
 * 本地脚本与本地数据文件无法导出，写进报告。
 */
export function passthroughSections(model, target) {
  const rep = model.report, out = [];
  for (const sec of REWRITE_SECTIONS.concat('SSID Setting')) {
    if (!hasContent(model, sec)) continue;
    out.push('', '[' + sec + ']');
    for (const ln of lines(model.sections[sec])) {
      if (sec === 'Script' && !isComment(ln)) {
        const sp = /script-path\s*=\s*("?)([^,"]+)\1/.exec(ln);
        if (sp && !/^https?:\/\//i.test(sp[2])) { rep.other.push({ item: '[Script] ' + ln.split('=')[0].trim(), target, reason: '脚本为本地文件' }); continue; }
      }
      if (sec === 'Map Local' && !isComment(ln)) {
        const dm = /data\s*=\s*("?)([^,"]+)\1/.exec(ln);
        if (dm && !/^https?:\/\//i.test(dm[2]) && !/data-type\s*=\s*(text|base64)/i.test(ln)) { rep.other.push({ item: '[Map Local] 规则', target, reason: '数据为本地文件' }); continue; }
      }
      out.push(ln);
    }
  }
  const mitm = parseKV(model.sections['MITM'] || '').filter(kv => !/^ca-(p12|passphrase)$/i.test(kv.key));
  if (mitm.length) {
    out.push('', '[MITM]');
    mitm.forEach(kv => out.push(kv.key + ' = ' + kv.value));
  }
  return out;
}

/** 重写、脚本与 MITM 写法与 Surge 不同的客户端：配置中有这些内容时写进报告。 */
export function reportRewrites(model, target) {
  if (REWRITE_SECTIONS.concat('MITM').some(s => model.sections[s] && model.sections[s].trim())) {
    model.report.other.push({ item: '重写、脚本与 MITM', target, reason: '不支持或写法与 Surge 不同，未导出' });
  }
}
