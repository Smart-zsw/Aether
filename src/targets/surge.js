import { computeClosure, groupMembers, pruneByUpstream } from '../surge/model.js';
import { builtinName, getParam, parseKV, proxyNameForLine, proxyToLine } from '../surge/parse.js';
import { hasOwn, isComment, lines, maskUrl, q, qName } from '../util/text.js';
import { VERSION } from '../version.js';

// ───────────────────────────── 输出：Surge 托管配置（供其他 Surge 设备订阅） ─────────────────────────────

export const GENERAL_ALLOW = new Set(['dns-server', 'encrypted-dns-server', 'encrypted-dns-follow-outbound-mode', 'encrypted-dns-skip-cert-verification',
  'hijack-dns', 'ipv6', 'ipv6-vif', 'skip-proxy', 'exclude-simple-hostnames', 'always-real-ip', 'always-raw-tcp-hosts', 'always-raw-tcp-keywords',
  'force-http-engine-hosts', 'internet-test-url', 'proxy-test-url', 'proxy-test-udp', 'test-timeout', 'udp-policy-not-supported-behaviour',
  'udp-priority', 'block-quic', 'show-error-page', 'show-error-page-for-reject', 'use-local-host-item-for-proxy', 'allow-dns-svcb',
  'tun-excluded-routes', 'tun-included-routes', 'geoip-maxmind-url', 'disable-geoip-db-auto-update', 'icmp-forwarding',
  'allow-wifi-access', 'allow-hotspot-access', 'wifi-access-http-port', 'wifi-access-socks5-port', 'wifi-assist', 'all-hybrid',
  'include-all-networks', 'include-local-networks', 'include-apns', 'include-cellular-services', 'include-device-communication',
  'compatibility-mode', 'auto-suspend', 'hide-vpn-icon']);

export const PROXY_DROP_FOR_IOS = new Set(['interface', 'allow-other-interface', 'dns-follow-interface']);
export const NOT_EXPORTED_TYPES = { external: 'external 类型仅支持 macOS', tailscale: 'Tailscale 策略与设备绑定，不可导出', wireguard: '包含私钥，默认不导出', ssh: '包含私钥，默认不导出' };
// 手册只标了 Mac 的版本要求（h2-connect：Mac 6.6.0+；trust-tunnel：Mac 6.4.4+），导出会让 iPhone 配置加载失败
export const IOS_UNSUPPORTED_TYPES = { 'h2-connect': 'Surge iOS 不支持 h2-connect 类型', 'trust-tunnel': 'Surge iOS 不支持 trust-tunnel 类型' };
export const GROUP_DROP_FOR_EXPORT = new Set(['policy-path', 'update-interval', 'policy-regex-filter', 'include-all-proxies', 'include-other-group',
  'external-policy-modifier', 'external-policy-name-prefix']);
export const PASSTHROUGH_SECTIONS = ['URL Rewrite', 'Header Rewrite', 'Body Rewrite', 'Map Local', 'Script', 'SSID Setting'];

export function isPrivateIp(s) {
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(s) || /^(fc|fd|fe80)/i.test(s) || s === '::1';
}

export function toSurge(model, opts) {
  opts = opts || {};
  const rep = model.report;
  const { needGroups, needNodes } = computeClosure(model);
  // 先按类型选出可导出的节点，再剔除前置代理（underlying-proxy）不在导出范围内的节点，直到不再变化（前置可以成链）
  const exported = new Set();
  for (const name of model.proxyOrder) {
    if (!needNodes.has(name)) continue;
    const p = model.proxies.get(name);
    if (NOT_EXPORTED_TYPES[p.type] && !(opts.exportKeys && (p.type === 'wireguard' || p.type === 'ssh'))) {
      rep.nodes.push({ name, target: 'Surge', reason: NOT_EXPORTED_TYPES[p.type] });
      continue;
    }
    if (IOS_UNSUPPORTED_TYPES[p.type]) {
      rep.nodes.push({ name, target: 'Surge', reason: IOS_UNSUPPORTED_TYPES[p.type] });
      continue;
    }
    exported.add(name);
  }
  const okPolicy = n => !!builtinName(n) || exported.has(n) || needGroups.has(n);
  pruneByUpstream(exported, name => getParam(model.proxies.get(name), 'underlying-proxy'), okPolicy,
    (name, up) => rep.nodes.push({ name, target: 'Surge', reason: '前置代理「' + up + '」不在导出范围内' }));
  // exported 按 proxyOrder 的顺序加入，删除不改变其余元素的顺序
  const nodeLines = [];
  for (const name of exported) {
    const p = model.proxies.get(name);
    nodeLines.push(proxyToLine({ name: p.name, type: p.type, server: p.server, port: p.port, params: p.params.filter(([k]) => !PROXY_DROP_FOR_IOS.has(k)), positional: [] }));
  }
  const groupLines = [];
  for (const gname of model.groupOrder) {
    if (!needGroups.has(gname)) continue;
    const g = model.groups.get(gname);
    if (g.type === 'subnet' || g.type === 'ssid') { groupLines.push(subnetGroupLine(g, okPolicy, rep)); continue; }
    let mem = groupMembers(model, g).filter(okPolicy);
    if (!mem.length) { mem = ['REJECT']; rep.groups.push({ name: gname, target: 'Surge', reason: '无可用成员，已设为 REJECT' }); }
    const params = g.params.filter(([k, v]) => {
      if (GROUP_DROP_FOR_EXPORT.has(k)) return false;
      if (k === 'underlying-proxy' && !okPolicy(v)) { rep.groups.push({ name: gname, target: 'Surge', reason: '前置代理「' + v + '」不在导出范围内，已去掉' }); return false; }
      return true;
    }).map(([k, v]) => k + '=' + q(v));
    groupLines.push(groupNameForLine(gname) + ' = ' + [g.type].concat(mem.map(qName), params).join(', '));
  }
  const ruleLines = [];
  for (const r of model.rules) {
    const bad = ruleUsesMissing(r, okPolicy, model);
    if (bad) { rep.rules.push({ rule: shortRule(r), target: 'Surge', reason: bad }); continue; }
    ruleLines.push(r.raw);
  }
  // 按导出结果补 FINAL：原配置的 FINAL 指向不导出的策略而被跳过时也要补上
  if (!ruleLines.some(l => /^\s*FINAL\s*,/i.test(l))) ruleLines.push('FINAL,DIRECT');

  const out = [];
  out.push('#!FORBIDDEN-AUTO-UPGRADE smart-group');
  out.push('# 由 Aether ' + VERSION + ' 根据 Surge for Mac 配置自动生成，请勿手动修改。');
  out.push('');
  out.push('[General]');
  const gen = model.general;
  const hasEnc = gen.some(kv => kv.key === 'encrypted-dns-server');
  for (const kv of gen) {
    if (kv.key === 'doh-server' && !hasEnc) { out.push('encrypted-dns-server = ' + kv.value); continue; }
    if (GENERAL_ALLOW.has(kv.key)) out.push(kv.key + ' = ' + kv.value);
  }
  out.push('');
  out.push('[Proxy]');
  nodeLines.forEach(l => out.push(l));
  out.push('');
  out.push('[Proxy Group]');
  groupLines.forEach(l => out.push(l));
  out.push('');
  out.push('[Rule]');
  ruleLines.forEach(l => out.push(l));
  // 导出含私钥的节点时，带上它们引用的 WireGuard 段与密钥库条目
  if (opts.exportKeys) {
    const keys = new Set();
    for (const name of exported) {
      const p = model.proxies.get(name);
      if (p.type === 'wireguard') {
        const sec = getParam(p, 'section-name');
        if (sec && model.wireguard[sec]) { out.push(''); out.push('[WireGuard ' + sec + ']'); model.wireguard[sec].forEach(kv => out.push(kv.key + ' = ' + kv.value)); }
      }
      if (p.type === 'ssh' && getParam(p, 'private-key')) keys.add(getParam(p, 'private-key'));
    }
    const ks = model.keystore.filter(kv => keys.has(kv.key));
    if (ks.length) { out.push(''); out.push('[Keystore]'); ks.forEach(kv => out.push(kv.key + ' = ' + kv.value)); }
  }
  // 内联规则集
  for (const name of Object.keys(model.inlineRulesets)) {
    out.push(''); out.push('[Ruleset ' + name + ']');
    lines(model.inlineRulesets[name]).forEach(l => out.push(l));
  }
  // [Host]
  if (model.host.length) {
    out.push(''); out.push('[Host]');
    for (const kv of model.host) {
      const v = kv.value;
      const m = /^server\s*:\s*(.+)$/i.exec(v);
      if (m && m[1].split(',').map(x => x.trim()).some(x => isPrivateIp(x.replace(/:\d+$/, '')))) { rep.other.push({ item: '[Host] ' + kv.key, target: 'Surge', reason: '指向局域网 DNS 服务器' }); continue; }
      if (/^(RULE-SET|DOMAIN-SET):/i.test(kv.key) && !/^(RULE-SET|DOMAIN-SET):https?:\/\//i.test(kv.key)) { rep.other.push({ item: '[Host] ' + kv.key, target: 'Surge', reason: '引用本地文件' }); continue; }
      out.push(kv.raw.trim());
    }
  }
  for (const sec of PASSTHROUGH_SECTIONS) {
    const t = model.sections[sec];
    if (!t || !lines(t).some(l => !isComment(l))) continue;
    out.push(''); out.push('[' + sec + ']');
    for (const ln of lines(t)) {
      if (sec === 'Script' && !isComment(ln)) {
        const sp = /script-path\s*=\s*("?)([^,"]+)\1/.exec(ln);
        if (sp && !/^https?:\/\//i.test(sp[2])) { rep.other.push({ item: '[Script] ' + ln.split('=')[0].trim(), target: 'Surge', reason: '脚本为本地文件' }); continue; }
      }
      if (sec === 'Map Local' && !isComment(ln)) {
        const dm = /data\s*=\s*("?)([^,"]+)\1/.exec(ln);
        if (dm && !/^https?:\/\//i.test(dm[2]) && !/data-type\s*=\s*(text|base64)/i.test(ln)) { rep.other.push({ item: '[Map Local] 规则', target: 'Surge', reason: '数据为本地文件' }); continue; }
      }
      out.push(ln);
    }
  }
  // [MITM]（不带证书）
  const mitm = parseKV(model.sections['MITM'] || '').filter(kv => !/^ca-(p12|passphrase)$/i.test(kv.key));
  if (mitm.length) {
    out.push(''); out.push('[MITM]');
    mitm.forEach(kv => out.push(kv.key + ' = ' + kv.value));
  }
  out.push('');
  return { text: out.join('\n'), nodeCount: exported.size, groupCount: groupLines.length, ruleCount: ruleLines.length };
}
export function groupNameForLine(n) { return proxyNameForLine(n); }

/** subnet / ssid 分组：全部策略都在导出范围内时原样输出；否则去掉指向不导出策略的条目，默认策略改为 REJECT。 */
export function subnetGroupLine(g, okPolicy, rep) {
  if (g.params.every(([k, v]) => (k !== 'default' && k !== 'underlying-proxy') || okPolicy(v)) && g.subnet.every(([, v]) => okPolicy(v))) return g.raw;
  const parts = [g.type];
  for (const [k, v] of g.params) {
    if (k === 'default' && !okPolicy(v)) { rep.groups.push({ name: g.name, target: 'Surge', reason: '默认策略「' + v + '」不在导出范围内，已改为 REJECT' }); parts.push('default=REJECT'); continue; }
    if (k === 'underlying-proxy' && !okPolicy(v)) continue;
    parts.push(k + '=' + q(v));
  }
  for (const [k, v] of g.subnet) {
    if (!okPolicy(v)) { rep.groups.push({ name: g.name, target: 'Surge', reason: '「' + k + '」的策略「' + v + '」不在导出范围内，已去掉' }); continue; }
    parts.push(k + '=' + qName(v));
  }
  return groupNameForLine(g.name) + ' = ' + parts.join(', ');
}

export function ruleUsesMissing(r, okPolicy, model) {
  if (r.policy && !okPolicy(r.policy) && !/^DEVICE:/i.test(r.policy)) return '策略「' + r.policy + '」不在导出范围内';
  if ((r.type === 'RULE-SET' || r.type === 'DOMAIN-SET') && r.value && !/^https?:\/\//i.test(r.value)) {
    const v = r.value;
    if (v !== 'LAN' && v !== 'SYSTEM' && !hasOwn(model.inlineRulesets, v)) return '规则集为本地文件';
  }
  if (r.subs) for (const s of r.subs) { const b = ruleUsesMissing(s, () => true, model); if (b) return b; }
  return null;
}
export function shortRule(r) {
  const s = r.raw || (r.type + (r.value ? ',' + r.value : ''));
  return s.replace(/https?:\/\/[^,\s"]+/g, m => maskUrl(m)).slice(0, 160);
}
