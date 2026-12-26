/**
 * 订阅管理与节点流水线。
 *
 * 订阅：{id, name, url, website, uaPreset, ua, tag, manual, autoUpdate, useHosts, enabled, ops}，保存在 K.subs；manual 为手动设置的流量与到期。
 * website 为可选的机场官网，仅用于管理页跳转。
 * tag 为机场标识（未设置时使用名称，空字符串表示不加），供全局规则「添加机场标识」使用。
 * autoUpdate 为 cron 表达式（单独设置的更新时间）、false（关闭）或 null（跟随设置中的全局默认），最终结果见 cronOf。
 * useHosts 为 false 时不写入订阅附带的节点专用解析（见 usesHosts）。
 * 每个订阅最近一次成功下载并解析出的节点（处理前）保存在 K.subData + id，处理规则修改后无需重新下载即可重算；
 * 同处保存的还有 infoLines（[Panel] 中订阅信息类面板的文字）与 hosts（节点专用解析），见 nodes/parse/extras.js。
 *
 * 流水线：
 *   1. 单个订阅的处理规则，作用于机场原始名称；
 *   2. 各订阅的节点附上来源（订阅与机场标识）后合并；
 *   3. 全局处理规则，默认依次为「筛选信息条目」「添加机场标识」「重名处理」，均可修改、停用、调整顺序或删除；
 *   4. 兜底去重，保证名称唯一；
 *   5. 生成 Surge 写法，写入当前配置的 [Proxy]（只替换 Aether 写入的行；与已有节点重名时追加序号），
 *      写进 [Proxy] 的节点所用的专用解析写入 [Host]（同样只替换 Aether 写入的条目，与已有条目同键时跳过）。
 * 写入 [Proxy] 的节点对象同时保存在 K.managed，导出其他客户端时直接使用，避免经 Surge 写法转换造成的信息损失。
 */
import { K, api, hdr, httpGet, logEvent, now, pool, sread, subSummaryKey, swrite, swriteIfChanged, surgeInfo } from '../runtime/env.js';
import { detectRegion } from '../nodes/ops/regions.js';
import { infoFromNames, totalUserinfo, trafficFromInfo } from './traffic.js';
import { loadSettings, readSettings, saveSettings } from '../runtime/settings.js';
import { parseSubscription } from '../nodes/parse/index.js';
import { applyOperators, dedupe, infoIndexes, SOURCE, DEFAULT_SOURCE_TEMPLATE, DEFAULT_INFO_ARGS } from '../nodes/ops/index.js';
import { nodeToSurge } from '../nodes/produce/surge.js';
import { featuresFor, sinceText } from '../targets/features.js';
import { hostValueText, parseProxyLine } from '../surge/parse.js';
import { isComment, lines } from '../util/text.js';

import { presetName, uaCandidates } from './ua.js';

const RETRY_DELAY_MS = 2000;

export function loadSubs() { return sread(K.subs) || []; }
export function saveSubs(list) { swrite(K.subs, list); }
/** 读取订阅数据（节点、格式、下载状态等）；尚未下载时为空对象。 */
export function subData(id) { return sread(K.subData + id) || {}; }

/** 每个节点是否为信息条目（按 infoArgs 筛选），以及识别出的地区（显示用的「旗帜 名称」）。 */
export function nodeFacts(nodes, infoArgs) {
  const skip = infoArgs ? infoIndexes(nodes, infoArgs) : new Set();
  return nodes.map((n, i) => {
    const info = skip.has(i);
    const r = info ? null : detectRegion(n.name);
    return { info, region: r ? r.flag + ' ' + r.label : '' };
  });
}

/** 按出现次数从多到少列出，最多 n 项：[[名称, 数量], …]。 */
function tally(list, n) {
  const m = new Map();
  for (const k of list) if (k) m.set(k, (m.get(k) || 0) + 1);
  return Array.from(m).sort((a, b) => b[1] - a[1]).slice(0, n);
}

/** 协议与地区分布（不含信息条目）。 */
export function mixOf(nodes, facts) {
  const real = nodes.filter((n, i) => !facts[i].info);
  return { types: tally(real.map(n => n.type), 20), regions: tally(facts.filter(f => !f.info).map(f => f.region), 60) };
}

/** 摘要依赖的筛选规则：规则变化后分布统计需要重算。 */
export const infoKeyOf = infoArgs => JSON.stringify(infoArgs || null);

/**
 * 订阅摘要：{at, tryAt, error, count, downloaded, format, userinfo, nameInfo, mix, infoKey}，nameInfo 为从信息条目名称与 infoLines 中读到的流量与到期。
 * 在订阅数据写入时生成，列表、总览与定时任务只读它，不必解析完整的节点数据。
 */
function buildSummary(d, infoArgs) {
  const nodes = d.nodes || [];
  return {
    at: d.at || 0, tryAt: d.tryAt || 0, error: d.error || '', count: nodes.length, downloaded: !!d.nodes, format: d.format || '',
    userinfo: d.userinfo || null, nameInfo: infoFromNames(nodes.map(n => n.name).concat(d.infoLines || [])),
    mix: mixOf(nodes, nodeFacts(nodes, infoArgs)), infoKey: infoKeyOf(infoArgs),
  };
}

/** 保存订阅数据，并同步更新摘要。 */
function saveSubData(id, d) {
  swrite(K.subData + id, d);
  swrite(subSummaryKey(id), buildSummary(d, activeInfoArgs()));
}

/** 删除订阅的数据与摘要。 */
export function dropSubData(id) {
  swrite(K.subData + id, null);
  swrite(subSummaryKey(id), null);
}

/** 订阅摘要；尚未下载过的订阅没有摘要，返回空摘要。 */
export function subSummaryOf(id) {
  return sread(subSummaryKey(id)) || buildSummary({}, null);
}

/** 订阅的流量与到期（见 trafficFromInfo），m 为订阅摘要。 */
export const subTraffic = (s, m = subSummaryOf(s.id)) => trafficFromInfo(m.userinfo, m.nameInfo, s.manual);

/** 全局的筛选规则变化后，重算分布统计已过期的摘要。 */
export function refreshSummaries() {
  const infoArgs = activeInfoArgs(), key = infoKeyOf(infoArgs);
  for (const s of loadSubs()) {
    const m = sread(subSummaryKey(s.id));
    if (m && m.infoKey !== key) swrite(subSummaryKey(s.id), buildSummary(subData(s.id), infoArgs));
  }
}

/** 已写入 [Proxy] 的完整记录：[{name, node, sub}]。 */
function loadManaged() { return sread(K.managed) || []; }

/** 节点索引的一行：名称、协议与来源订阅。 */
const indexRow = m => ({ name: m.name, type: m.node.type, sub: m.sub || '' });

/** 机场标识：未设置时使用订阅名称，空字符串表示不加。 */
export function tagOf(sub) { return sub.tag == null ? sub.name : String(sub.tag); }

/** 默认的全局规则：筛选信息条目 → 添加机场标识 → 重名处理。都可以在管理页修改、停用或删除。 */
export const DEFAULT_GLOBAL_OPS = [
  { type: 'filter.useless', args: DEFAULT_INFO_ARGS },
  { type: 'rename.source', args: { template: DEFAULT_SOURCE_TEMPLATE } },
  { type: 'dedupe', args: { by: 'name', action: 'rename', format: ' {n}' } },
];

/**
 * 首次运行时写入默认的全局规则，并在设置中记下 defaultRules；之后用户删改这些规则不会再被补回。
 * 返回是否写入了。
 */
export function initDefaults() {
  if (readSettings().defaultRules) return false;
  const st = loadSettings();
  st.globalOps = DEFAULT_GLOBAL_OPS.concat(st.globalOps || []);
  st.defaultRules = true;
  saveSettings(st);
  return true;
}

/** 订阅的自动更新时间（cron 表达式）：订阅单独设置时按订阅，否则按全局默认；不自动更新、只在管理页手动更新的为空。 */
export function cronOf(s) {
  if (s.autoUpdate != null) return s.autoUpdate || '';
  const st = readSettings();
  return st.autoUpdateDefault ? st.autoUpdateCron : '';
}

/** 写入本机 [Proxy] 的生成选项：按本机 Surge 的平台与版本（surgeInfo），由 features.js 判断可用的分级特性。 */
export function surgeProduceOpts() {
  const i = surgeInfo();
  return { features: featuresFor('surge', { platform: i.system === 'macOS' ? 'mac' : 'ios', version: i.version || null }) };
}

/** 全局规则中启用的「筛选信息条目」的参数；没有启用时为 null。 */
export function activeInfoArgs(settings = readSettings()) {
  const op = (settings.globalOps || []).find(o => o && o.type === 'filter.useless' && !o.disabled);
  return op ? op.args || {} : null;
}

/**
 * 判断订阅是否只返回了提示条目时使用的参数：用户在「筛选信息条目」中设置的关键词，没有这条规则时用默认关键词。
 * 只看关键词，不看「名称是网址」「服务器无效」这类推测，以免把用主机名命名或指向本机的正常节点当成失效订阅。
 */
function noticeKeywords() {
  const a = activeInfoArgs();
  return { keywords: (a && a.keywords) || DEFAULT_INFO_ARGS.keywords, website: false, badServer: false, sameServer: false };
}

/**
 * 以一种身份下载并解析。返回 {ok, r, p} 或 {error, network, invalid}：
 * network 为真表示连接层面的错误（没有收到 HTTP 响应）；invalid 为真表示订阅只返回了提示条目
 * （剩余流量、请更新订阅等），说明链接本身已失效，换身份也没有用。
 */
async function fetchAs(url, ua) {
  const r = await httpGet(url, { ua, policy: 'DIRECT', timeout: 30 });
  if (!r.ok) return { error: r.error, network: !r.status };
  let p;
  try { p = parseSubscription(r.text); } catch (e) { p = { format: 'unknown', nodes: [], errors: [{ reason: String(e.message || e) }] }; }
  if (!p.nodes.length) return { error: '未识别到节点' + (p.errors.length ? '：' + p.errors[0].reason : '（返回内容不是受支持的订阅格式）') };
  if (infoIndexes(p.nodes, noticeKeywords()).size === p.nodes.length) return { error: '订阅只返回了提示信息「' + p.nodes[0].name + '」，没有可用节点（链接可能已失效）', invalid: true };
  return { ok: true, r, p };
}

/**
 * 下载并解析一个订阅；成功时更新保存的节点，失败时保留上次的节点并记录原因。
 * 「自动」身份依次尝试多种客户端身份，拿到可用节点即停止，成功的身份记在 uaUsed，下次优先使用。
 * 服务器拒绝或返回无法识别的内容时才换下一种身份；连接层面的错误（超时、断开）与身份无关，用同一身份重试一次后停止；
 * 订阅只返回提示条目时说明链接已失效，立即停止。
 */
export async function fetchSub(sub) {
  const d = subData(sub.id);
  d.tryAt = now();
  const tries = uaCandidates(sub, d.uaUsed);
  const failed = [];
  let got = null;
  for (const [id, ua] of tries) {
    let res = await fetchAs(sub.url, ua);
    if (!res.ok && res.network) { await new Promise(ok => setTimeout(ok, RETRY_DELAY_MS)); res = await fetchAs(sub.url, ua); }
    if (res.ok) { got = Object.assign(res, { id }); break; }
    failed.push([id, res.error]);
    if (res.network || res.invalid) break;
  }
  // 下载期间订阅可能被删除或改了地址，这时结果已经过期，不再写回
  const latest = loadSubs().find(x => x.id === sub.id);
  if (!latest || latest.url !== sub.url) return Object.assign(d, { discarded: true });
  if (got) {
    const { r, p } = got;
    Object.assign(d, { at: now(), error: null, nodes: p.nodes, format: p.format, parseErrors: p.errors.slice(0, 50), parseErrorCount: p.errors.length, uaUsed: got.id,
      infoLines: p.infoLines || [], hosts: p.hosts || [] });
    const ui = hdr(r.headers, 'subscription-userinfo');
    d.userinfo = ui == null ? null : String(ui);
    logEvent('info', '订阅', '「' + sub.name + '」已更新：' + p.nodes.length + ' 个节点' + (p.errors.length ? '，' + p.errors.length + ' 行无法识别' : '') +
      (failed.length ? '（以 ' + presetName(got.id) + ' 身份下载，此前 ' + failed.length + ' 种身份未成功）' : ''));
  } else {
    const last = failed[failed.length - 1][1];
    d.error = failed.length > 1 ? '尝试了 ' + failed.length + ' 种客户端身份都没有拿到节点，最后一次：' + last : last;
    logEvent('warn', '订阅', '「' + sub.name + '」下载失败：' + d.error + '，保留上次的节点');
  }
  saveSubData(sub.id, d);
  return d;
}

/** 给订阅的节点附上来源（机场标识等），各订阅自己的规则里也能用 {tag}。 */
export function withSource(nodes, s) {
  const source = { id: s.id, name: s.name, tag: tagOf(s) };
  return nodes.map(n => ({ ...n, [SOURCE]: source }));
}

/** 单个订阅的规则列表。 */
export function subOps(sub) {
  return sub.ops || [];
}

/**
 * 运行流水线（不写入配置）：附上来源 → 各订阅的规则 → 全局规则（默认含「添加机场标识」）→ 兜底去重。subs 可传入草稿以预览。
 * 返回 {nodes, perSub: {id: {input, steps, output}}, merged, globalSteps, globalOrigins, lines: [{name, line, node, sub}], skipped: [{name, reason}], hosts}；
 * merged 为全局规则的输入（各订阅的节点经各自规则处理、附上来源后合并），globalOrigins 为 nodes 中每个节点在 merged 里的序号。
 * hosts 按订阅顺序保留开启专用解析的候选条目，和节点取自同一次读取。
 */
export function runPipeline(subs = loadSubs(), settings = readSettings(), opts = surgeProduceOpts()) {
  const perSub = {}, hosts = [];
  let merged = [];
  for (const s of subs) {
    if (s.enabled === false) continue;
    const d = subData(s.id);
    if (!d.nodes) continue;
    if (usesHosts(s) && d.hosts?.length) hosts.push({ sub: s, entries: d.hosts });
    const r = applyOperators(withSource(d.nodes, s), subOps(s));
    // 脚本规则新建的节点没有来源，这里统一补上
    const out = withSource(r.nodes, s);
    perSub[s.id] = { input: d.nodes.length, steps: r.steps, output: out.length };
    merged = merged.concat(out);
  }
  const g = applyOperators(merged, settings.globalOps || []);
  const nodes = dedupe(g.nodes);
  const out = [], skipped = [];
  for (const n of nodes) {
    const r = nodeToSurge(n, opts);
    if (r.out) out.push({ name: n.name, line: r.out, node: n, sub: n[SOURCE] ? n[SOURCE].id : '' }); else skipped.push({ name: n.name, reason: r.skip });
  }
  return { nodes, perSub, merged, globalSteps: g.steps, globalOrigins: g.origins, lines: out, skipped, hosts };
}

/**
 * 同步一段配置。entryOf 的 id 用于识别受管行，key 用于避免与用户条目冲突。
 * 写入前暂存新旧 id，超时后仍能认出已写入的行。即使正文没变，也要更新索引后再清空待写名单。
 * 先读配置段，再由 build 读取订阅数据：之后有别的任务写入这一段时，revision 对不上会被拒绝，不会用旧数据覆盖。
 */
async function writeManaged(config, build) {
  const { section, entryOf, indexKey, pendingKey } = config;
  const cur = await readSection(section);
  const owned = new Set(config.owned());
  const taken = new Set(), kept = [];
  for (const ln of lines(cur.content)) {
    const e = isComment(ln) ? null : entryOf(ln);
    if (e && owned.has(e.id)) continue;
    if (e) taken.add(e.key);
    kept.push(ln);
  }
  const { ids, add, index = ids } = build(taken);
  const content = appendLines(kept, add);
  let changed = false;
  if (content.trim() !== cur.content.trim()) {
    if (swrite(pendingKey, [...new Set([...owned, ...ids])]) === false) throw new Error('保存 [' + section + '] 待写名单失败');
    changed = await postSection(section, cur, content);
  }
  if (swriteIfChanged(indexKey, index) === false) throw new Error('保存 [' + section + '] 受管条目索引失败');
  if (swrite(pendingKey, null) === false) throw new Error('清除 [' + section + '] 待写名单失败');
  return changed;
}

/** 读取配置中的一段：{content, revision, editable}。 */
export async function readSection(section) {
  const cur = await api('GET', '/v1/profiles/section', { name: section });
  if (!cur || typeof cur.content !== 'string') throw new Error('读取 [' + section + '] 段失败');
  return cur;
}

/** 在保留的行之后接上 Aether 的行，去掉中间的空行。 */
export const appendLines = (kept, add) => [kept.join('\n').trimEnd(), ...add].filter(Boolean).join('\n');

/** 替换配置中的一段，cur 为读到的原内容；返回内容是否有变化。读取之后这一段又被改过时，抛出的错误带 conflict。 */
export async function postSection(section, cur, content) {
  if (cur.editable === false) throw new Error('[' + section + '] 段不可编辑（来自 #!include 或托管配置）');
  const w = await api('POST', '/v1/profiles/section', { name: section, content, revision: cur.revision });
  if (w && !w.error) return !!w.changed;
  const latest = await api('GET', '/v1/profiles/section', { name: section });
  throw Object.assign(new Error('写入 [' + section + '] 段失败：' + ((w && w.error) || '无响应')), { conflict: !!latest && latest.revision !== cur.revision });
}

/** 执行「读取配置段、计算、写入」；写入时发现配置已被别的任务改过，就用最新的内容重来，最多 3 次。 */
export async function retryOnConflict(fn) {
  for (let left = 2; ; left--) {
    try { return await fn(); } catch (e) { if (!e.conflict || !left) throw e; }
  }
}

function proxyEntry(ln) {
  const p = parseProxyLine(ln);
  return p ? { key: p.name, id: p.name } : null;
}

/** [Host] 允许重复键，按完整行识别归属，保留用户另加的同名条目。 */
function hostEntry(ln) {
  const i = ln.indexOf('=');
  return i > 0 ? { key: ln.slice(0, i).trim().toLowerCase(), id: ln.trim() } : null;
}

/** 是否写入订阅附带的节点专用解析（订阅的 useHosts，未设置时为开启）。 */
export const usesHosts = s => s.useHosts !== false;

const ownedProxies = () => managedIndex().map(m => m.name).concat(sread(K.managedNames) || []);
const ownedHosts = () => hostIndex().concat(sread(K.hostNames) || []);

/** 更新保存的同步状态（K.subState）中的若干项。 */
export const saveSyncState = o => swriteIfChanged(K.subState, Object.assign(sread(K.subState) || {}, o));

/** 先写入节点，再按写入结果同步专用解析。解析写入失败只返回 hostError，不撤销节点。 */
export async function syncProxy() {
  if (!loadSubs().length && !ownedProxies().length && !ownedHosts().length) return {};
  try {
    return await retryOnConflict(syncNodes);
  } catch (e) {
    const error = String((e && e.message) || e);
    saveSyncState({ error });
    logEvent('error', '订阅', '节点写入 Surge 配置失败：' + error);
    return { error };
  }
}

async function syncNodes() {
  const opts = surgeProduceOpts();
  const managed = [];
  let result;
  const changed = await writeManaged({
    section: 'Proxy', entryOf: proxyEntry, owned: ownedProxies, indexKey: K.managedIndex, pendingKey: K.managedNames,
  }, taken => {
    result = runPipeline(loadSubs(), readSettings(), opts);
    const add = [];
    for (const item of result.lines) {
      let { node, line } = item;
      if (taken.has(node.name)) {
        let i = 2, name;
        do { name = node.name + ' ' + i++; } while (taken.has(name));
        node = { ...node, name };
        line = nodeToSurge(node, opts).out;
      }
      taken.add(node.name);
      managed.push({ name: node.name, node, sub: item.sub });
      add.push(line);
    }
    return { ids: managed.map(m => m.name), add, index: managed.map(indexRow) };
  });
  if (swriteIfChanged(K.managed, managed) === false) logEvent('warn', '订阅', '节点记录保存失败（可能超出 Surge 持久化存储的大小限制），导出给其他客户端时这些节点会按 Surge 写法转换');
  if (changed) logEvent('info', '订阅', '节点已写入 Surge 配置：' + managed.length + ' 个');
  const hosts = await syncHosts(result.hosts, managed, opts.features);
  saveSyncState(Object.assign({ at: now(), error: null, count: managed.length, skipped: result.skipped.slice(0, 100) }, hosts));
  return { hostError: hosts.hostError };
}

/**
 * 只取本订阅最终写入 [Proxy] 的服务器域名。同名时用户条目优先，其次按订阅顺序。
 * 返回 {hostWritten, hostSkipped, hostError}；写入冲突照常抛出，由 syncProxy 连同节点一起重来。
 */
async function syncHosts(hosts, managed, features) {
  const rows = [];
  if (hosts.length) {
    const servers = new Set(managed.map(m => m.sub + '\n' + String(m.node.server || '').toLowerCase()));
    for (const { sub, entries } of hosts) {
      for (const e of entries) if (servers.has(sub.id + '\n' + e.host)) rows.push([sub, e]);
    }
  }
  if (!rows.length && !ownedHosts().length) return { hostWritten: {}, hostSkipped: {}, hostError: '' };
  const written = {}, skipped = {}, add = [];
  const note = (map, id, x) => { (map[id] = map[id] || []).push(x); };
  try {
    const changed = await writeManaged({
      section: 'Host', entryOf: hostEntry, owned: ownedHosts, indexKey: K.hostIndex, pendingKey: K.hostNames,
    }, taken => {
      const by = new Map();
      for (const [sub, e] of rows) {
        const host = e.host;
        if (taken.has(host)) note(skipped, sub.id, { host, reason: '本机 [Host] 已有同名条目，以已有的为准' });
        else if (by.has(host)) note(skipped, sub.id, { host, reason: '与「' + by.get(host) + '」的条目重复' });
        else if (e.alias && e.servers && !features.has('host-alias-server')) {
          note(skipped, sub.id, { host, reason: '本机 Surge 低于 Mac ' + sinceText('surge', 'host-alias-server', 'mac') + '，不支持为别名指定 DNS 服务器' });
        } else {
          by.set(host, sub.name);
          note(written, sub.id, e);
          add.push(host + ' = ' + hostValueText(e));
        }
      }
      return { ids: add, add };
    });
    if (changed) logEvent('info', '订阅', '节点专用解析已写入 Surge 配置：' + add.length + ' 条');
    return { hostWritten: written, hostSkipped: skipped, hostError: '' };
  } catch (e) {
    if (e && e.conflict) throw e;
    const hostError = String((e && e.message) || e);
    logEvent('error', '订阅', '节点专用解析写入 Surge 配置失败：' + hostError);
    return { hostWritten: {}, hostSkipped: {}, hostError };
  }
}

/** 下载符合条件的已启用订阅，然后同步 [Proxy] 段。返回 syncProxy 的结果并附 failed（失败的订阅名称）。 */
export async function refreshSubs(pick) {
  const list = loadSubs().filter(s => s.enabled !== false && pick(s));
  await pool(list, 4, s => fetchSub(s));
  const r = await syncProxy();
  r.failed = list.filter(s => subSummaryOf(s.id).error).map(s => s.name);
  return r;
}

/** 已写入节点的索引：[{name, type, sub}]，sub 为来源订阅的 id。 */
export function managedIndex() { return sread(K.managedIndex) || []; }

/** 已写入 [Host] 的节点专用解析（整行文本，见 hostEntry）。 */
function hostIndex() { return sread(K.hostIndex) || []; }

/** 写入 [Proxy] 的节点对象（名称 → 节点），供导出其他客户端时使用。 */
export function managedNodes() {
  const m = new Map();
  for (const x of loadManaged()) m.set(x.name, x.node);
  return m;
}

/**
 * 提供给客户端的流量信息：已启用订阅的合计（见 totalUserinfo），应答时按当前的订阅计算，启用、停用或删除后无需重新发布。
 * 没有已启用的订阅时使用 external（配置中外部策略组的流量信息，见 collect.js）。
 */
export function subsUserinfo(external) {
  const on = loadSubs().filter(s => s.enabled !== false);
  if (!on.length && external) return external;
  return totalUserinfo(on.map(s => subTraffic(s)));
}
