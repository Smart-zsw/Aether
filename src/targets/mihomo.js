import { computeClosure, getGP, groupMembers, pruneByUpstream } from '../surge/model.js';
import { LAN_RULESET, LOGICAL, builtinName, kvGet, parseDomainSetText, parseRulesetText } from '../surge/parse.js';
import { isPrivateIp, shortRule } from './surge.js';
import { bool, hasOwn, lines, maskUrl, toAsciiDomain } from '../util/text.js';
import { emitYaml } from '../util/yaml.js';
import { VERSION } from '../version.js';
import { surgeProxyToNode } from '../nodes/parse/surge.js';
import { MIHOMO_RESERVED, base64Len, nodeToMihomo } from '../nodes/produce/mihomo.js';

// ───────────────────────────── 输出：mihomo 配置 ─────────────────────────────

export { MIHOMO_RESERVED, base64Len };

export function splitList(v) { return String(v).split(',').map(x => x.trim()).filter(Boolean); }

/**
 * Surge 节点（parseProxyLine 的结果）→ mihomo 条目：先转换为节点模型，再按 mihomo 的支持情况生成。
 * 返回 {obj, approx}、{alias}（内置拒绝策略）或 {skip: 原因}。
 */
export function proxyToMihomo(p, ctx) {
  const r = surgeProxyToNode(p);
  if (r.builtin === 'DIRECT') return { obj: { name: p.name, type: 'direct', udp: true } };
  if (r.builtin) return { alias: r.builtin };
  if (r.skip) return { skip: r.skip };
  const m = nodeToMihomo(r.node, ctx);
  if (m.skip) return { skip: m.skip, node: r.node };
  return { obj: m.obj, approx: r.approx.concat(m.approx), node: r.node };
}

/** Surge 规则 → mihomo 规则表达式（不含策略）。返回字符串或 null（不支持）。negated 表示处在 NOT 之下。 */
export function ruleExprToMihomo(r, ctx, negated = false) {
  const t = r.type;
  const nr = r.opts.some(o => String(o).toLowerCase() === 'no-resolve') ? ',no-resolve' : '';
  switch (t) {
    case 'DOMAIN': case 'DOMAIN-SUFFIX': case 'DOMAIN-KEYWORD':
      return t + ',' + toAsciiDomain(r.value);
    case 'DOMAIN-WILDCARD':
      ctx.minCore('1.19.12');
      return t + ',' + toAsciiDomain(r.value);
    case 'IP-CIDR': case 'IP-CIDR6': {
      let v = r.value;
      if (!/\//.test(v)) v += (v.includes(':') ? '/128' : '/32');
      return t + ',' + v + nr;
    }
    case 'GEOIP':
      if (String(r.value).toUpperCase() === 'UNKNOWN') return null;
      return 'GEOIP,' + r.value + nr;
    case 'IP-ASN':
      if (String(r.value).toUpperCase() === 'UNKNOWN') return null;
      return 'IP-ASN,' + String(r.value).replace(/^AS/i, '') + nr;
    case 'DEST-PORT': case 'DST-PORT': {
      const v = portExpr(r.value);
      return v ? 'DST-PORT,' + v : null;
    }
    case 'PROTOCOL': {
      const v = String(r.value).toUpperCase();
      if (v === 'TCP') return 'NETWORK,tcp';
      if (v === 'UDP') return 'NETWORK,udp';
      if (v === 'QUIC') return 'AND,((NETWORK,udp),(DST-PORT,443))';
      return null;
    }
    case 'AND': case 'OR': case 'NOT': {
      // OR 里去掉转换不了的子规则只会让匹配变窄；但处在 NOT 之下时会让匹配变宽，这时整条放弃
      const neg = t === 'NOT' ? !negated : negated;
      const parts = [];
      for (const s of r.subs || []) {
        const e = s.type === 'RULE-SET' || s.type === 'DOMAIN-SET' ? ctx.rulesetExpr(s, true) : ruleExprToMihomo(s, ctx, neg);
        if (e === null) { if (t === 'OR' && !neg) continue; return null; }
        parts.push('(' + e + ')');
      }
      if (!parts.length) return null;
      if (t === 'NOT' && parts.length !== 1) return null;
      return t + ',(' + parts.join(',') + ')';
    }
    default:
      return null;
  }
}

export function portExpr(v) {
  const out = [];
  for (let s of String(v).split(/[\/,;\s]+/).filter(Boolean)) {
    let m;
    if ((m = /^>=\s*(\d+)$/.exec(s))) s = m[1] + '-65535';
    else if ((m = /^>\s*(\d+)$/.exec(s))) s = (+m[1] + 1) + '-65535';
    else if ((m = /^<=\s*(\d+)$/.exec(s))) s = '0-' + m[1];
    else if ((m = /^<\s*(\d+)$/.exec(s))) s = '0-' + (+m[1] - 1);
    if (!/^\d+(-\d+)?$/.test(s)) return null;
    out.push(s);
  }
  return out.length ? out.join('/') : null;
}

/** 规则集里的单行（不带策略）→ 归类到 domain / ipcidr / classical。 */
export function classifyRulesetLine(r, ctx, setNoResolve) {
  const t = r.type;
  if (t === 'DOMAIN') return { kind: 'd', v: toAsciiDomain(r.value) };
  if (t === 'DOMAIN-SUFFIX') return { kind: 'd', v: '+.' + toAsciiDomain(r.value).replace(/^\./, '') };
  if (t === 'IP-CIDR' || t === 'IP-CIDR6') {
    let v = r.value;
    if (!/\//.test(v)) v += (v.includes(':') ? '/128' : '/32');
    const lineNr = r.opts.some(o => String(o).toLowerCase() === 'no-resolve');
    return { kind: (lineNr || setNoResolve) ? 'in' : 'i', v };
  }
  if (t === 'RULE-SET' || t === 'DOMAIN-SET' || t === 'FINAL') return null;
  const e = ruleExprToMihomo(r, ctx);
  if (e === null) return null;
  return { kind: 'c', v: e };
}

export function toMihomo(model, opts) {
  opts = opts || {};
  const rep = model.report;
  let minCore = '1.19.1';
  const ctx = { minCore: v => { if (cmpVer(v, minCore) > 0) minCore = v; } };
  const { needGroups, needNodes } = computeClosure(model);
  const proxies = [], exported = new Set(), aliases = {}, allNodes = [];
  for (const name of model.proxyOrder) {
    if (!needNodes.has(name)) continue;
    const p = model.proxies.get(name);
    if (/,/.test(name)) { rep.nodes.push({ name, target: 'Clash', reason: '名称包含逗号，mihomo 规则无法引用，请重命名' }); continue; }
    if (MIHOMO_RESERVED.has(name.toUpperCase())) { rep.nodes.push({ name, target: 'Clash', reason: '与 mihomo 保留名称冲突，请重命名' }); continue; }
    // 订阅写入的节点直接使用保存的节点对象，避免经 Surge 写法转换造成的信息损失
    const override = opts.nodeOverrides && opts.nodeOverrides.get(name);
    if (override && (override.type === 'ssh' || override.type === 'wireguard') && !opts.exportKeys) {
      rep.nodes.push({ name, target: 'Clash', reason: '包含私钥或登录密码，默认不导出' });
      continue;
    }
    let r;
    if (override) {
      const m = nodeToMihomo(override, ctx);
      r = m.skip ? { skip: m.skip, node: override } : { obj: m.obj, approx: m.approx, node: override };
    } else r = proxyToMihomo(p, ctx);
    if (r.node) allNodes.push(r.node);
    if (r.alias) { aliases[name] = r.alias; continue; }
    if (r.skip) { rep.nodes.push({ name, target: 'Clash', reason: r.skip }); continue; }
    if (r.approx && r.approx.length) rep.approx.push({ name, target: 'Clash', detail: r.approx.join('；') });
    proxies.push(r.obj); exported.add(name);
  }
  // 去掉 dialer-proxy 指向未导出对象的节点
  const dialerOf = new Map(proxies.map(o => [o.name, o['dialer-proxy']]));
  pruneByUpstream(exported, name => dialerOf.get(name), d => exported.has(d) || needGroups.has(d),
    (name, d) => rep.nodes.push({ name, target: 'Clash', reason: '前置代理「' + d + '」不可用' }));
  for (let i = proxies.length - 1; i >= 0; i--) if (!exported.has(proxies[i].name)) proxies.splice(i, 1);
  const mapPolicy = n => {
    const b = builtinName(n);
    if (b) return b === 'DIRECT' ? 'DIRECT' : b === 'REJECT-DROP' ? 'REJECT-DROP' : (b.startsWith('REJECT') ? 'REJECT' : null);
    if (aliases[n]) return aliases[n];
    if (exported.has(n) || (needGroups.has(n) && !/,/.test(n))) return n;
    return null;
  };
  const general = model.general;
  const testUrl = kvGet(general, 'proxy-test-url') || 'http://www.gstatic.com/generate_204';
  const testTimeoutMs = Math.round(parseFloat(kvGet(general, 'test-timeout') || '5') * 1000) || 5000;
  const groups = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    if (/,/.test(gname)) { rep.groups.push({ name: gname, target: 'Clash', reason: '名称包含逗号，请重命名' }); continue; }
    const g = model.groups.get(gname);
    let type = g.type;
    let mem = groupMembers(model, g);
    if (type === 'smart') {
      mem = mem.filter(m => model.proxies.has(m));
      type = 'url-test';
      rep.approx.push({ name: gname, target: 'Clash', detail: 'Smart 策略组转换为 url-test' });
    } else if (type === 'subnet' || type === 'ssid') {
      type = 'select';
      rep.approx.push({ name: gname, target: 'Clash', detail: 'Subnet 策略组转换为 select，默认策略置于首位' });
    }
    const mapped = [];
    for (const m of mem) { const x = mapPolicy(m); if (x && !mapped.includes(x)) mapped.push(x); }
    const o = { name: gname, type: ({ select: 'select', 'url-test': 'url-test', fallback: 'fallback', 'load-balance': 'load-balance' })[type] || 'select' };
    if (!mapped.length) { mapped.push('REJECT'); rep.groups.push({ name: gname, target: 'Clash', reason: '无可用成员，已设为 REJECT' }); }
    o.proxies = mapped;
    if (o.type !== 'select') {
      o.url = testUrl;
      o.interval = parseInt(getGP(g, 'interval') || '600', 10);
      o.timeout = testTimeoutMs;
      if (o.type === 'url-test') o.tolerance = parseInt(getGP(g, 'tolerance') || '100', 10);
      if (o.type === 'load-balance') o.strategy = bool(getGP(g, 'persistent')) ? 'consistent-hashing' : 'round-robin';
      o.lazy = true;
      if (getGP(g, 'timeout')) rep.approx.push({ name: gname, target: 'Clash', detail: '策略组的 timeout 参数无对应项' });
    }
    if (bool(getGP(g, 'hidden'))) o.hidden = true;
    if (getGP(g, 'icon-url')) o.icon = getGP(g, 'icon-url');
    const up = getGP(g, 'underlying-proxy');
    if (up) {
      const via = mapPolicy(up);
      if (!via) { rep.groups.push({ name: gname, target: 'Clash', reason: '策略组的 underlying-proxy 不可用' }); }
      else {
        o.proxies = o.proxies.map(m => {
          if (!exported.has(m)) return m;
          const nn = m + ' (via ' + up + ')';
          if (!exported.has(nn)) {
            const base = proxies.find(x => x.name === m);
            const cp = JSON.parse(JSON.stringify(base)); cp.name = nn; cp['dialer-proxy'] = via;
            proxies.push(cp); exported.add(nn);
          }
          return nn;
        });
      }
    }
    groups.push(o);
  }
  // 规则与内嵌规则集
  const providers = {};
  let rsSeq = 0;
  const rsCache = {};
  const rsStats = [];
  const resolveRulesetText = v => {
    if (v === 'LAN') return { text: LAN_RULESET };
    if (v === 'SYSTEM') return null;
    if (hasOwn(model.inlineRulesets, v)) return { text: model.inlineRulesets[v] };
    const x = model.rulesets[v];
    return x && x.text != null ? x : null;
  };
  const buildProviders = (r, isDomainSet) => {
    const key = (isDomainSet ? 'D:' : 'R:') + r.value + (r.opts.some(o => /^no-resolve$/i.test(o)) ? '#nr' : '');
    if (rsCache[key]) return rsCache[key];
    const src = resolveRulesetText(r.value);
    if (!src) return (rsCache[key] = null);
    const setNr = r.opts.some(o => /^no-resolve$/i.test(o));
    const items = isDomainSet ? parseDomainSetText(src.text) : parseRulesetText(src.text);
    // Set 按加入顺序去重，大规则集也只需线性时间
    const buckets = { d: new Set(), c: new Set(), in: new Set(), i: new Set() };
    let dropped = 0;
    const flat = [];
    const flatten = (list, depth) => {
      for (const it of list) {
        if (it.type === 'RULE-SET' && depth < 8) {
          const s = resolveRulesetText(it.value);
          if (s) flatten(parseRulesetText(s.text), depth + 1); else dropped++;
        } else flat.push(it);
      }
    };
    flatten(items, 0);
    for (const it of flat) {
      const c = classifyRulesetLine(it, ctx, setNr);
      if (!c) { dropped++; continue; }
      buckets[c.kind].add(c.v);
    }
    const id = 'rs' + (++rsSeq);
    const names = [];
    const BEH = { d: 'domain', c: 'classical', in: 'ipcidr', i: 'ipcidr' };
    for (const kind of ['d', 'c', 'in', 'i']) {
      if (!buckets[kind].size) continue;
      const pname = id + '_' + kind;
      providers[pname] = { type: 'inline', behavior: BEH[kind], payload: [...buckets[kind]] };
      names.push({ name: pname, nr: kind === 'in' });
    }
    rsStats.push({ source: maskUrl(r.value), lines: flat.length, kept: flat.length - dropped, dropped });
    if (dropped) rep.rulesets.push({ source: maskUrl(r.value), target: 'Clash', reason: '有 ' + dropped + ' 行规则类型不受支持（如 USER-AGENT、URL-REGEX、PROCESS-NAME），已跳过' });
    return (rsCache[key] = names);
  };
  ctx.rulesetExpr = (r, inLogical) => {
    const names = buildProviders(r, r.type === 'DOMAIN-SET');
    if (!names || !names.length) return null;
    const parts = names.map(n => 'RULE-SET,' + n.name + (n.nr ? ',no-resolve' : ''));
    if (inLogical) return parts.length === 1 ? parts[0] : 'OR,(' + parts.map(p => '(' + p + ')').join(',') + ')';
    return parts;
  };
  const rules = [];
  let hasMatch = false;
  for (const r of model.rules) {
    if (r.type === 'FINAL') {
      const pol = mapPolicy(r.policy);
      if (!pol) { rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: '策略不可用' }); continue; }
      rules.push('MATCH,' + pol); hasMatch = true;
      break;
    }
    const pol = r.policy && !/^DEVICE:/i.test(r.policy) ? mapPolicy(r.policy) : null;
    if (!pol) { rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: r.policy && /^DEVICE:/i.test(r.policy) ? 'Ponte 设备策略无对应项' : '策略「' + r.policy + '」不可用' }); continue; }
    if (r.type === 'RULE-SET' || r.type === 'DOMAIN-SET') {
      if (r.value === 'SYSTEM') { rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: 'SYSTEM 规则集仅适用于 Apple 平台' }); continue; }
      const parts = ctx.rulesetExpr(r, false);
      if (!parts) { rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: '规则集内容不可用' }); continue; }
      parts.forEach(p => rules.push(p.replace(/^([A-Z-]+,[^,]+)(,no-resolve)?$/, (m, a, b) => a + ',' + pol + (b || ''))));
      continue;
    }
    if (['USER-AGENT', 'URL-REGEX', 'SCRIPT', 'SUBNET', 'DEVICE-NAME', 'MAC-ADDRESS', 'HOSTNAME-TYPE', 'CELLULAR-RADIO', 'CELLULAR-CARRIER',
      'PROCESS-NAME', 'SRC-IP', 'SRC-PORT', 'IN-PORT'].includes(r.type)) {
      rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: r.type + ' 规则在 mihomo 中无对应类型' });
      continue;
    }
    const e = ruleExprToMihomo(r, ctx);
    if (e === null) { rep.rules.push({ rule: shortRule(r), target: 'Clash', reason: '不支持的规则写法' }); continue; }
    if (LOGICAL[r.type]) rules.push(e + ',' + pol);
    else {
      const m = /^(.*?)(,no-resolve)?$/.exec(e);
      rules.push(m[1] + ',' + pol + (m[2] || ''));
    }
  }
  if (!hasMatch) rules.push('MATCH,DIRECT');
  // mihomo 遇到命中规则的策略不支持 UDP 时会跳过这条接着往下匹配（MATCH 也一样），全部跳过就走 DIRECT。
  // 末尾的 UDP 拒绝接住这类流量，对应 Surge 的 udp-policy-not-supported-behaviour（Mac 6.0 起默认 REJECT）；设为 DIRECT 时不加。
  if (!/^direct$/i.test(kvGet(general, 'udp-policy-not-supported-behaviour') || '')) rules.push('NETWORK,udp,REJECT');

  const ipv6 = bool(kvGet(general, 'ipv6') || 'false');
  const dns = buildMihomoDns(model, ipv6, rep);
  const userinfo = opts.userinfo || null;
  const doc = {
    head: [
      ['mixed-port', 7890], ['allow-lan', false], ['mode', 'rule'], ['log-level', 'warning'], ['ipv6', ipv6],
      ['unified-delay', true], ['tcp-concurrent', true], ['find-process-mode', 'off'], ['geodata-mode', false], ['geo-auto-update', true],
    ],
    profile: { 'store-selected': true },
    sniffer: { enable: true, 'parse-pure-ip': true, sniff: { HTTP: { ports: [80, '8080-8880'], 'override-destination': true }, TLS: { ports: [443, 8443] }, QUIC: { ports: [443, 8443] } } },
    dns: dns.dns, hosts: dns.hosts, proxies, groups, providers, rules,
  };
  const text = emitYaml(doc, { version: VERSION, minCore });
  return { text, nodeCount: proxies.length, groupCount: groups.length, ruleCount: rules.length, providerCount: Object.keys(providers).length, minCore, rsStats, userinfo, allNodes };
}

export function cmpVer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}

export function buildMihomoDns(model, ipv6, rep) {
  const g = model.general;
  const plain = splitList(kvGet(g, 'dns-server') || '').filter(x => x.toLowerCase() !== 'system');
  const enc = splitList(kvGet(g, 'encrypted-dns-server') || kvGet(g, 'doh-server') || '').map(u => /^h3:\/\//i.test(u) ? u.replace(/^h3:/i, 'https:') + '#h3=true' : u);
  const ipOnly = plain.filter(x => /^[\d.]+$|^[0-9a-f:]+$/i.test(x.replace(/^tcp:\/\//, '').replace(/:\d+$/, '')) && !/^tcp:/.test(x));
  const nameserver = enc.length ? enc : (plain.length ? plain : ['223.5.5.5', '119.29.29.29']);
  const filter = ['*.lan', '*.local', '*.localdomain', '+.msftconnecttest.com', '+.msftncsi.com', 'time.*.com', 'ntp.*.com', '+.pool.ntp.org', 'localhost.ptlogin2.qq.com'];
  for (const h of splitList(kvGet(g, 'always-real-ip') || '')) {
    if (h[0] === '-') continue;
    const v = h.startsWith('*.') ? '+.' + h.slice(2) : h;
    if (!filter.includes(v)) filter.push(v);
  }
  const policy = {}, hosts = {};
  for (const kv of model.host) {
    let key = kv.key;
    if (/^(RULE-SET|DOMAIN-SET):/i.test(key)) continue;
    if (key.startsWith('*.')) key = '+.' + key.slice(2);
    key = toAsciiDomain(key);
    const v = kv.value.trim();
    let m;
    if ((m = /^server\s*:\s*(.+)$/i.exec(v))) {
      const servers = splitList(m[1]).filter(x => !/^(system|syslib|force-syslib)$/i.test(x) && !isPrivateIp(x.replace(/:\d+$/, ''))).map(u => /^h3:\/\//i.test(u) ? u.replace(/^h3:/i, 'https:') + '#h3=true' : u);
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
