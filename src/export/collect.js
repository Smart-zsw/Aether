/**
 * 采集：通过 Surge HTTP API 读取当前配置各段、策略组解析结果，并下载外部策略组列表与规则集内容。
 */
import { K, api, hdr, httpGet, now, pool, sread, swrite } from '../runtime/env.js';
import { getGP } from '../surge/model.js';
import { parseGroupLine, parseRule, parseRulesetText } from '../surge/parse.js';
import { isScheduleLine } from '../subscriptions/schedule.js';
import { hash, isComment, lines, maskUrl, unq } from '../util/text.js';
import { fmtTime } from '../util/time.js';

/** 需要读取的配置段。 */
const NEED_SECTIONS = /^(General|Proxy|Proxy Group|Rule|Host|URL Rewrite|Header Rewrite|Body Rewrite|Map Local|Script|SSID Setting|MITM|Keystore|WireGuard .+|Ruleset .+)$/;

/** Surge HTTP API 出错时返回的原因（{error} 或 {message}），写成「：原因」；没有时为空。 */
function surgeReason(r) {
  const why = r && typeof r === 'object' && (r.error || r.message);
  return typeof why === 'string' && why.trim() ? '：' + why.trim() : '';
}

/** [Script] 段中参与导出的内容。Aether 写入的订阅更新任务只在本机执行，不提供给其他设备，修改更新时间也不需要重新生成。 */
const exportedScripts = text => lines(text).filter(ln => !isScheduleLine(ln)).join('\n').trimEnd();

/** 轻量签名：各段版本、外部资源更新时间、策略组解析结果。任何一项变化都需要重新生成。 */
export async function lightSig() {
  const r = await Promise.all([api('GET', '/v1/profiles/sections'), api('GET', '/v1/external_resources'), api('GET', '/v1/policy_groups')]);
  const secs = r[0], res = r[1], pg = r[2];
  if (!secs || !Array.isArray(secs.sections)) throw new Error('Surge 无法读取当前配置' + surgeReason(secs) + '，请检查配置文件');
  if (!pg || typeof pg !== 'object') throw new Error('Surge 无法提供策略组信息' + surgeReason(pg));
  const defs = ((res && res.defines) || []).filter(d => d.type !== 'script');
  // 只读段（例如由 #!include 引入）没有 revision，用内容哈希判断是否变化；[Script] 只看参与导出的内容，没有内容时等同于没有这一段
  const signed = await Promise.all(secs.sections.map(async s => {
    const script = s.section === 'Script';
    if (s.exists === false || !(script || (s.revision == null && NEED_SECTIONS.test(s.section)))) return script ? '' : [s.section, s.revision, s.lines, s.exists].join('|');
    const x = await api('GET', '/v1/profiles/section', { name: s.section });
    const text = (x && x.content) || '';
    if (!script) return s.section + '|' + hash(text);
    const kept = exportedScripts(text);
    return kept && 'Script|' + hash(kept);
  }));
  const sp = signed.filter(Boolean).join('\n');
  const rp = defs.map(d => d.path + '|' + (d.updatedAt || 0) + '|' + (d.ready ? 1 : 0)).sort().join('\n');
  // Surge 每次返回的策略组与成员字段的顺序都不同，按组名排序并只取有意义的字段；lineHash 随成员的定义变化
  const gp = JSON.stringify(Object.keys(pg).sort().map(n => [n, Array.isArray(pg[n]) ? pg[n].map(m => [m.name, m.isGroup, m.lineHash]) : null]));
  return { sig: hash(sp + '\n#\n' + rp + '\n#\n' + gp), secs: secs.sections, defs, groups: pg };
}

/** 带缓存地下载外部地址：Surge 侧 updatedAt 变化、缓存过期或强制时才重新下载；失败时使用缓存。 */
async function cachedFetch(url, def, opt) {
  const key = K.cache + hash(url);
  const c = sread(key);
  const surgeAt = (def && def.updatedAt) || 0;
  const fresh = c && !opt.force && now() - c.at < (opt.maxAge || 3 * 86400) && (!surgeAt || c.surgeAt === surgeAt);
  if (fresh) return c;
  const r = await httpGet(url, { policy: opt.policy, timeout: 30 });
  if (r.ok && r.text.trim()) {
    const v = { at: now(), surgeAt, text: r.text, userinfo: hdr(r.headers, 'subscription-userinfo') || null };
    swrite(key, v);
    return v;
  }
  if (c) { c.stale = r.error || '内容为空'; return c; }
  return { failed: r.error || '内容为空' };
}

/** 规则中引用的远程规则集（含逻辑规则里的）：[{url, domainSet}]。 */
function remoteRulesetUrls(rules) {
  const out = [];
  const walk = r => {
    if ((r.type === 'RULE-SET' || r.type === 'DOMAIN-SET') && /^https?:\/\//i.test(r.value || '')) out.push({ url: r.value, domainSet: r.type === 'DOMAIN-SET' });
    (r.subs || []).forEach(walk);
  };
  rules.forEach(walk);
  return out;
}

/** 采集生成所需的全部输入。incomplete 表示有外部内容没有下载到（缺少，或使用了旧缓存），之后应重试。 */
export async function collect(ls, opts = {}) {
  const warn = [];
  const sections = {};
  const wanted = ls.secs.filter(s => NEED_SECTIONS.test(s.section) && s.exists !== false);
  await pool(wanted, 8, async s => {
    const r = await api('GET', '/v1/profiles/section', { name: s.section });
    if (!r || typeof r.content !== 'string') throw new Error('读取配置段 [' + s.section + '] 失败');
    sections[s.section] = r.content.replace(/^\s*\[[^\]\n]+\]\s*\n/, '');
  });
  if (sections.Script) sections.Script = exportedScripts(sections.Script);
  const defByPath = {};
  ls.defs.forEach(d => { defByPath[d.path] = d; });
  let incomplete = false;
  const fetchExternal = async (url, opt) => {
    const c = await cachedFetch(url, defByPath[url], opt);
    if (c.failed || c.stale) incomplete = true;
    return c;
  };

  // 外部策略组
  const extGroups = [];
  for (const ln of lines(sections['Proxy Group'])) {
    if (isComment(ln)) continue;
    const g = parseGroupLine(ln);
    const pp = g && getGP(g, 'policy-path');
    if (pp) extGroups.push({ name: g.name, url: unq(pp) });
  }
  const externalLists = {};
  const userinfos = [];
  await pool(extGroups, 4, async gi => {
    // 取不到列表的组记为 failed：原因已写进警告，建模时不重复提示
    if (!/^https?:\/\//i.test(gi.url)) { warn.push('外部策略组「' + gi.name + '」引用本地文件，脚本无法读取'); externalLists[gi.name] = { failed: true }; return; }
    const c = await fetchExternal(gi.url, { policy: 'DIRECT', force: opts.forceExternal, maxAge: 86400 });
    if (c.failed) { warn.push('外部策略组「' + gi.name + '」的策略列表下载失败（' + c.failed + '）'); externalLists[gi.name] = { failed: true }; return; }
    if (c.stale) warn.push('外部策略组「' + gi.name + '」的策略列表下载失败（' + c.stale + '），已使用 ' + fmtTime(c.at) + ' 的缓存');
    externalLists[gi.name] = { text: c.text };
    if (c.userinfo) userinfos.push(c.userinfo);
  });

  // 规则集：[Rule] 段与内联规则集引用的远程规则集，以及规则集里再引用的规则集（最多 8 层）
  const rulesets = {};
  const seen = {};
  let queue = remoteRulesetUrls(lines(sections['Rule']).filter(l => !isComment(l)).map(l => parseRule(l, true)).filter(Boolean));
  for (const n of Object.keys(sections)) if (/^Ruleset\s/.test(n)) queue = queue.concat(remoteRulesetUrls(parseRulesetText(sections[n])));
  for (let depth = 0; depth < 8 && queue.length; depth++) {
    const batch = queue.filter(x => !seen[x.url] && (seen[x.url] = true));
    const next = [];
    await pool(batch, 16, async x => {
      const c = await fetchExternal(x.url, { maxAge: 3 * 86400, force: opts.forceRulesets });
      if (c.failed) { warn.push('规则集 ' + maskUrl(x.url) + ' 下载失败（' + c.failed + '）'); return; }
      rulesets[x.url] = { text: c.text };
      if (!x.domainSet) remoteRulesetUrls(parseRulesetText(c.text)).forEach(y => next.push(y));
    });
    queue = next;
  }
  const userinfo = extGroups.length === 1 && userinfos.length === 1 ? String(userinfos[0]) : null;
  return { input: { sections, resolvedGroups: ls.groups, externalLists, rulesets }, warn, incomplete, userinfo, externalCount: extGroups.length };
}
