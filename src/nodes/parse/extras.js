/**
 * 完整配置写法的订阅中，节点之外由 Aether 读取的内容：
 *   - 信息文字：Surge 写法 [Panel] 中订阅信息类面板的 content，按行拆开，与信息条目的名称一起识别流量与到期（见 subscriptions/traffic.js）；
 *   - 节点专用解析：作用于本订阅节点服务器域名的解析设置，规范化为 [{host, alias, ip, servers}]（后三项只含出现的）。
 *     host 为节点服务器域名，alias 为别名，ip 为固定地址，servers 为 DNS 服务器（写法同 Surge [Host] 的 server:，
 *     有 alias 时用来解析别名目标）。通配的条目按节点服务器域名展开为具体的域名，各客户端不必处理通配写法的差异；
 *     与节点服务器无关的条目和其余 DNS 设置不取。
 * 写进 Surge 配置的每一项都经过 DOMAIN、isIpText 或 SERVER 校验，不会带入逗号、引号或换行。
 */
import { dnsList, isIpText, parseHostValue, parseKV } from '../../surge/parse.js';
import { CONTROL_CHAR, namedParams, splitTop } from '../../util/text.js';

const DOMAIN = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
/** DNS 服务器：IPv4（可带端口）、IPv6（至少含一个冒号，带端口时加方括号）、system，或 https、quic、h3 加密 DNS 地址；不含控制字符。 */
const SERVER = /^(system|\d{1,3}(\.\d{1,3}){3}(:\d+)?|[0-9a-f]*:[0-9a-f:]*|\[[0-9a-f]*:[0-9a-f:]*\](:\d+)?|(https|quic|h3):\/\/[^\s,"]+)$/i;

/** 订阅信息类面板：面板名称或 title 含这些词，其余面板（如网速、天气）的文字不读。 */
const INFO_PANEL = /订阅|訂閱|流量|套餐|sub|traffic|info/i;

/** 订阅信息类 [Panel] 项的 content 文字行（content 中的 \n 为字面的反斜杠加 n）。 */
export function panelLines(text) {
  const out = [];
  for (const kv of parseKV(text || '')) {
    const { title = '', content = '' } = namedParams(splitTop(kv.value), true);
    if (!INFO_PANEL.test(kv.key + ' ' + title)) continue;
    out.push(...content.split(/\\n|\r?\n/).map(s => s.trim()).filter(Boolean));
  }
  return out;
}

/** 节点服务器域名（小写、去重，不含 IP）。 */
function serverDomains(nodes) {
  return [...new Set(nodes.map(n => String(n.server || '').toLowerCase()))].filter(h => DOMAIN.test(h) && !isIpText(h));
}

const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(x => String(x).trim()).filter(Boolean);
const servers = v => list(v).filter(s => SERVER.test(s) && !CONTROL_CHAR.test(s));

/** 规范化一项：没有可用的内容时为 null。 */
function entry(host, v) {
  if (v.ip && v.ip.length && v.ip.every(isIpText)) return { host, ip: v.ip };
  const e = { host };
  if (v.alias && DOMAIN.test(v.alias)) e.alias = v.alias.toLowerCase();
  const s = servers(v.servers);
  if (s.length) e.servers = s;
  return e.alias || e.servers ? e : null;
}

/** 通配匹配：* 为任意长度的字符串，? 为任一字符；双指针贪心，遇到不匹配时只退回最近的 *，不回溯，O(n·m)。 */
function wildcard(p, s) {
  let i = 0, j = 0, star = -1, from = 0;
  while (j < s.length) {
    if (i < p.length && (p[i] === '?' || p[i] === s[j])) { i++; j++; }
    else if (i < p.length && p[i] === '*') { star = i++; from = j; }
    else if (star >= 0) { i = star + 1; j = ++from; }
    else return false;
  }
  while (p[i] === '*') i++;
  return i === p.length;
}

/**
 * Surge 写法订阅：[Host] 中自上而下第一个匹配节点服务器域名的条目（键可含 * 与 ? 通配；以 RULE-SET:、ssid: 等为键的不取）。
 * 别名没有 server: 时依赖订阅的全局 DNS 解析，补上 [General] 的 encrypted-dns-server（没有时用 dns-server）。
 */
export function surgeHosts(sections, nodes) {
  const exact = new Map(), patterns = [];
  for (const { key, value } of parseKV(sections.Host || '')) {
    if (key.includes(':')) continue;
    const host = key.toLowerCase();
    if (/[*?]/.test(host)) patterns.push({ host, value });
    else if (!exact.has(host)) exact.set(host, { value, limit: patterns.length });
  }
  if (!exact.size && !patterns.length) return [];
  const out = [];
  let fallback;
  for (const host of serverDomains(nodes)) {
    let row = exact.get(host);
    // 只有排在精确项之前的通配项可能先命中。
    const limit = row ? row.limit : patterns.length;
    for (let i = 0; i < limit; i++) {
      if (wildcard(patterns[i].host, host)) { row = patterns[i]; break; }
    }
    if (!row) continue;
    if (!row.parsed) row.parsed = parseHostValue(row.value);
    const v = row.parsed;
    if (v.script) continue;
    if (v.alias && !v.servers) {
      if (!fallback) fallback = dnsList(parseKV(sections.General || ''), 'preferred').filter(s => s[0] !== '%');
      v.servers = fallback;
    }
    const e = entry(host, v);
    if (e) out.push(e);
  }
  return out;
}

/** mihomo 的域名通配：+.a.com 含 a.com 本身与各级子域，.a.com 只含各级子域，* 为一级。 */
function clashMatch(p, host) {
  if (p.startsWith('+.')) return host === p.slice(2) || host.endsWith(p.slice(1));
  if (p.startsWith('.')) return host.endsWith(p);
  const a = p.split('.'), b = host.split('.');
  return a.length === b.length && a.every((x, i) => x === '*' || x === b[i]);
}

/**
 * mihomo 的查找：精确的键优先，其次是匹配的通配键中最长的一个（wiki：config/dns/hosts，foo.example.com > *.example.com > .example.com）。
 * nameserver-policy 的键可以是逗号分隔的多个域名；geosite:、rule-set: 等集合键不取。
 */
function clashIndex(map) {
  if (!map) return null;
  const exact = new Map(), patterns = [];
  for (const [key, value] of Object.entries(map)) {
    for (const part of key.split(',')) {
      const p = part.trim().toLowerCase();
      if (!p || p.includes(':')) continue;
      if (!exact.has(p)) exact.set(p, value);
      if (/[*+]|^\./.test(p)) patterns.push({ p, value });
    }
  }
  patterns.sort((a, b) => b.p.length - a.p.length);
  return exact.size ? { exact, patterns } : null;
}

function clashLookup(index, host) {
  if (!index) return null;
  const { exact, patterns } = index;
  if (exact.has(host)) return exact.get(host);
  for (const { p, value } of patterns) if (clashMatch(p, host)) return value;
  return null;
}

/**
 * mihomo DNS 服务器 → Surge 写法：https 去掉 # 后的参数（#h3=true 改写为 h3://），udp:// 与 system:// 去掉协议；
 * tls、tcp、dhcp 等 Surge 不支持的写法不取。
 */
function surgeServer(s) {
  const [u, frag = ''] = String(s).trim().split('#');
  if (/^https:\/\//i.test(u) && /(^|&)h3=true/i.test(frag)) return u.replace(/^https:/i, 'h3:');
  if (/^(udp|system):\/\//i.test(u)) return u.replace(/^\w+:\/\//, '') || 'system';
  return u;
}

/**
 * Clash / mihomo 写法订阅。mihomo 解析节点服务器域名时（wiki：config/dns，proxy-server-nameserver 与 proxy-server-nameserver-policy）：
 * 先查 hosts，只用固定地址（别名沿 hosts 查到固定地址时才生效，查不到时别名不起作用）；
 * 配了 proxy-server-nameserver 时按 proxy-server-nameserver-policy 解析，没配时按 nameserver-policy 解析。
 * 这里只取其中按域名指定的部分：hosts 的固定地址与匹配节点服务器域名的 policy 条目。不按域名区分的 proxy-server-nameserver
 * 与 nameserver 属于订阅的全局 DNS，不取，与 Surge 写法订阅只在别名后补全局 DNS 一致（见 surgeHosts）。
 */
export function clashHosts(doc, nodes) {
  const dns = (doc && typeof doc.dns === 'object' && doc.dns) || {};
  const hosts = clashIndex(doc && typeof doc.hosts === 'object' && doc.hosts);
  const policy = clashIndex(list(dns['proxy-server-nameserver']).length ? dns['proxy-server-nameserver-policy'] : dns['nameserver-policy']);
  if (!hosts && !policy) return [];
  const out = [];
  for (const host of serverDomains(nodes)) {
    let v = clashLookup(hosts, host);
    for (let i = 0; i < 4 && typeof v === 'string' && !isIpText(v.trim()); i++) v = clashLookup(hosts, v.trim().toLowerCase());
    const e = entry(host, { ip: list(v) }) || entry(host, { servers: list(clashLookup(policy, host)).map(surgeServer) });
    if (e) out.push(e);
  }
  return out;
}
