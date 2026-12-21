import { hasOwn, isComment, lineSafe, lines, q, quote, splitTop, unq } from '../util/text.js';

// ───────────────────────────── Surge 配置解析 ─────────────────────────────

/** Surge 的内置策略名。 */
const SURGE_BUILTINS = {
  DIRECT: 'DIRECT', REJECT: 'REJECT', 'REJECT-DROP': 'REJECT-DROP', 'REJECT-NO-DROP': 'REJECT-NO-DROP',
  'REJECT-TINYGIF': 'REJECT-TINYGIF', CELLULAR: 'CELLULAR', 'CELLULAR-ONLY': 'CELLULAR-ONLY', HYBRID: 'HYBRID', 'NO-HYBRID': 'NO-HYBRID',
};
/** 内置策略的别名节点（如 MyDirect = direct）：节点类型 → 对应的内置策略名。 */
export const ALIAS_TYPES = { direct: 'DIRECT', reject: 'REJECT', 'reject-drop': 'REJECT-DROP', 'reject-no-drop': 'REJECT-NO-DROP', 'reject-tinygif': 'REJECT-TINYGIF' };
export function builtinName(name) {
  const u = String(name).toUpperCase();
  return hasOwn(SURGE_BUILTINS, u) ? u : null;
}

/** 把整段配置文本切成 {段名: 文本}。 */
export function splitSections(text) {
  const out = {};
  let cur = null, buf = [];
  const flush = () => { if (cur !== null) { out[cur] = (out[cur] ? out[cur] + '\n' : '') + buf.join('\n'); } buf = []; };
  for (const ln of lines(text)) {
    const m = /^\s*\[([^\]]+)\]\s*$/.exec(ln);
    if (m) { flush(); cur = m[1].trim(); continue; }
    if (cur !== null) buf.push(ln);
  }
  flush();
  return out;
}

/** [General] 一类 key = value 的段。返回有序数组。 */
export function parseKV(text) {
  const out = [];
  for (const ln of lines(text)) {
    if (isComment(ln)) continue;
    const i = ln.indexOf('=');
    if (i < 0) continue;
    out.push({ key: ln.slice(0, i).trim(), value: ln.slice(i + 1).trim(), raw: ln });
  }
  return out;
}
export function kvGet(kvs, key) { for (let i = kvs.length - 1; i >= 0; i--) if (kvs[i].key === key) return kvs[i].value; return undefined; }

/** [General] 的 DNS 列表：plain 为普通 DNS，encrypted 为加密 DNS，preferred 优先加密、未配置时用普通 DNS。 */
export function dnsList(general, kind) {
  let value;
  if (kind !== 'plain') value = kvGet(general, 'encrypted-dns-server') || kvGet(general, 'doh-server');
  if (!value && kind !== 'encrypted') value = kvGet(general, 'dns-server');
  return splitTop(value || '').map(unq).filter(Boolean);
}

/**
 * [Host] 条目的值 → {alias, ip, servers, script}，只含出现的项（手册：dns/local-dns-mapping.md）：
 * 「1.2.3.4, 5.6.7.8」为固定地址；「bar.com」为别名；「server:A, B」指定 DNS 服务器（多个以逗号分隔），
 * 也可以跟在别名后（「bar.com, server:A」），这时用这些服务器解析别名目标；「script:」为脚本解析。都不是时为空对象。
 */
export function parseHostValue(value) {
  const toks = splitTop(String(value)).map(unq).filter(Boolean);
  const at = toks.findIndex(t => /^server\s*:/i.test(t));
  const head = at < 0 ? toks : toks.slice(0, at);
  const out = {};
  if (at >= 0) out.servers = [toks[at].replace(/^server\s*:\s*/i, '')].concat(toks.slice(at + 1)).filter(Boolean);
  if (head.length && /^script\s*:/i.test(head[0])) out.script = true;
  else if (head.length && head.every(isIpText)) out.ip = head;
  else if (head.length === 1 && /^[A-Za-z0-9_.-]+$/.test(head[0])) out.alias = head[0];
  return out;
}

/** 写回 [Host] 条目的值：parseHostValue 的逆过程（不含脚本解析）。 */
export function hostValueText(v) {
  const servers = v.servers && v.servers.length ? 'server:' + v.servers.join(', ') : '';
  const head = v.ip ? v.ip.join(', ') : v.alias || '';
  return head && servers ? head + ', ' + servers : head || servers;
}

/** IPv4 或 IPv6 地址的写法（不校验各段取值）。 */
export const isIpText = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || (/^[0-9a-f:]+$/i.test(s) && s.includes(':'));

const NO_ADDRESS_TYPES = { direct: 1, reject: 1, 'reject-drop': 1, 'reject-no-drop': 1, 'reject-tinygif': 1, wireguard: 1, tailscale: 1, external: 1 };
const POSITIONAL_AUTH_TYPES = { http: 1, https: 1, socks5: 1, 'socks5-tls': 1, ssh: 1 };

/**
 * 切出「名称 = 内容」里的名称与内容。名称可以用双引号包裹（其中可含 = 并以 \" \\ 转义），
 * 与 proxyNameForLine 的写法互逆。
 */
function splitNameLine(line) {
  const s = String(line);
  const lead = s.length - s.trimStart().length;
  if (s[lead] === '"') {
    for (let j = lead + 1; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '"') {
        const rest = s.slice(j + 1);
        const e = rest.indexOf('=');
        if (e < 0 || rest.slice(0, e).trim()) return null;
        return { name: unq(s.slice(lead, j + 1)), body: rest.slice(e + 1) };
      }
    }
    return null;
  }
  const i = s.indexOf('=');
  return i < 0 ? null : { name: unq(s.slice(0, i)), body: s.slice(i + 1) };
}

/** 解析一行 [Proxy] 定义。 */
export function parseProxyLine(line) {
  const nl = splitNameLine(line);
  if (!nl) return null;
  const name = nl.name;
  const toks = splitTop(nl.body);
  if (!toks.length || !toks[0]) return null;
  const type = toks[0].toLowerCase();
  const p = { name, type, server: null, port: null, params: [], positional: [], raw: line.trim() };
  let k = 1;
  if (!NO_ADDRESS_TYPES[type]) {
    p.server = unq(toks[1] || '');
    p.port = parseInt(unq(toks[2] || ''), 10);
    k = 3;
  }
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (!t) continue;
    const e = t.indexOf('=');
    if (e > 0 && /^[A-Za-z][A-Za-z0-9_-]*$/.test(t.slice(0, e).trim())) p.params.push([t.slice(0, e).trim().toLowerCase(), unq(t.slice(e + 1))]);
    else p.positional.push(unq(t));
  }
  if (POSITIONAL_AUTH_TYPES[type] && p.positional.length >= 2) {
    if (getParam(p, 'username') === undefined) p.params.push(['username', p.positional[0]]);
    if (getParam(p, 'password') === undefined) p.params.push(['password', p.positional[1]]);
  }
  return p;
}
export function getParam(p, k) { for (let i = p.params.length - 1; i >= 0; i--) if (p.params[i][0] === k) return p.params[i][1]; return undefined; }
export function setParam(p, k, v) {
  for (const kv of p.params) if (kv[0] === k) { kv[1] = v; return; }
  p.params.push([k, v]);
}

/** 把 parseProxyLine 形式的对象（{name, type, server, port, params}）写回 Surge 的一行。 */
export function proxyToLine(p) {
  const parts = [p.type];
  if (!NO_ADDRESS_TYPES[p.type]) { parts.push(q(p.server)); parts.push(String(p.port)); }
  for (const [k, v] of p.params) parts.push(k + '=' + q(v));
  return proxyNameForLine(p.name) + ' = ' + parts.join(', ');
}
/**
 * 名称在行首（以及 subnet 组条件键）的写法：先经过 lineSafe；含 = , " 、首尾空白，或会被当成注释（与读取时的 isComment 一致）时加引号，
 * 否则整行会被误读。
 */
export function proxyNameForLine(n) {
  n = lineSafe(n);
  return /[=,"]/.test(n) || n !== n.trim() || isComment(n) ? quote(n) : n;
}

/** 策略组参数名。subnet / ssid 组中不在其中的键都是条件（包括旧式 ssid 组的 cellular）。 */
const GROUP_PARAM_KEYS = new Set(['policy-path', 'update-interval', 'policy-regex-filter', 'include-all-proxies', 'include-other-group',
  'external-policy-modifier', 'external-policy-name-prefix', 'interval', 'tolerance', 'timeout', 'evaluate-before-use', 'persistent',
  'policy-priority', 'hidden', 'no-alert', 'icon-url', 'category', 'underlying-proxy', 'url', 'max-timeout', 'default']);

/**
 * 解析一行 [Proxy Group]。「键 = 值」的键可以用双引号包裹（写法同 splitNameLine，如 subnet 组的 "SSID:My Home" = DIRECT），
 * 整段都是引号字符串时为成员。subnet / ssid 组中参数名以外的键都是条件，存入 g.subnet（键已去掉引号）；
 * 其他策略组中，参数名与不带引号的小写键为参数，其余为成员。
 */
export function parseGroupLine(line) {
  const nl = splitNameLine(line);
  if (!nl) return null;
  const name = nl.name;
  const toks = splitTop(nl.body);
  const type = (toks[0] || '').toLowerCase().trim();
  const subnet = type === 'subnet' || type === 'ssid';
  const g = { name, type, members: [], params: [], subnet: [], raw: line.trim() };
  for (let k = 1; k < toks.length; k++) {
    const t = toks[k];
    if (!t) continue;
    const kv = t.includes('=') ? splitNameLine(t) : null;
    if (kv && kv.name) {
      const quoted = t[0] === '"', lk = kv.name.toLowerCase(), v = unq(kv.body);
      if (subnet) {
        if (GROUP_PARAM_KEYS.has(lk)) g.params.push([lk, v]);
        else g.subnet.push([kv.name, v]);
        continue;
      }
      if (GROUP_PARAM_KEYS.has(lk) || (!quoted && /^[a-z][a-z0-9-]*$/.test(kv.name))) { g.params.push([lk, v]); continue; }
    }
    g.members.push(unq(t));
  }
  return g;
}

export const LOGICAL = { AND: 1, OR: 1, NOT: 1 };
/** 解析规则。withPolicy=false 用于规则集文件中的行。 */
export function parseRule(line, withPolicy) {
  if (withPolicy === undefined) withPolicy = true;
  const toks = splitTop(line.trim());
  const type = (toks[0] || '').trim().toUpperCase();
  if (!type) return null;
  const r = { type, value: null, policy: null, opts: [], subs: null, raw: line.trim() };
  if (type === 'FINAL') {
    r.policy = unq(toks[1] || '');
    r.opts = toks.slice(2).map(unq).filter(Boolean);
    return r;
  }
  r.value = unq(toks[1] || '');
  let k = 2;
  if (withPolicy) { r.policy = unq(toks[2] || ''); k = 3; }
  r.opts = toks.slice(k).map(unq).filter(Boolean);
  if (LOGICAL[type]) {
    r.subs = parseLogicalBody(toks[1] || '');
    r.value = null;
  }
  return r;
}

function parseLogicalBody(body) {
  let s = body.trim();
  if (s[0] === '(' && s[s.length - 1] === ')') s = s.slice(1, -1).trim();
  const items = splitTop(s);
  return items.filter(Boolean).map(it => {
    let t = it.trim();
    if (t[0] === '(' && t[t.length - 1] === ')') t = t.slice(1, -1);
    return parseRule(t, false);
  });
}

/** 规则集文件 → 规则数组（不带策略）。 */
export function parseRulesetText(text) {
  const out = [];
  for (const ln of lines(text)) {
    if (isComment(ln)) continue;
    const r = parseRule(ln, false);
    if (r) out.push(r);
  }
  return out;
}

/** DOMAIN-SET 文件 → 规则数组。 */
export function parseDomainSetText(text) {
  const out = [];
  for (const ln of lines(text)) {
    if (isComment(ln)) continue;
    const d = ln.trim().split(/\s+/)[0];
    if (!d) continue;
    if (d[0] === '.') out.push({ type: 'DOMAIN-SUFFIX', value: d.slice(1), opts: [], subs: null });
    else out.push({ type: 'DOMAIN', value: d, opts: [], subs: null });
  }
  return out;
}

/** Surge 内置规则集 LAN（手册：rules/ruleset.md）。 */
export const LAN_RULESET = [
  'DOMAIN-SUFFIX,local', 'IP-CIDR,10.0.0.0/8', 'IP-CIDR,172.16.0.0/12', 'IP-CIDR,192.168.0.0/16', 'IP-CIDR,100.64.0.0/10',
  'IP-CIDR,127.0.0.0/8', 'IP-CIDR,169.254.0.0/16', 'IP-CIDR,224.0.0.0/4', 'IP-CIDR6,::1/128', 'IP-CIDR6,fc00::/7', 'IP-CIDR6,fe80::/10',
].join('\n');
