/**
 * 订阅管理与节点流水线。
 *
 * 订阅：{id, name, url, uaPreset, ua, tag, manual, autoUpdate, enabled, ops}，保存在 K.subs；manual 为手动设置的流量与到期。
 * tag 为机场标识（未设置时使用名称，空字符串表示不加），供全局规则「添加机场标识」使用。
 * autoUpdate 为 true（开启）、false（关闭）或 null（跟随设置中的全局默认 autoUpdateDefault），最终结果见 isAutoUpdate。
 * 每个订阅最近一次成功下载并解析出的节点（处理前）保存在 K.subData + id，处理规则修改后无需重新下载即可重算。
 *
 * 流水线：
 *   1. 单个订阅的处理规则，作用于机场原始名称；
 *   2. 各订阅的节点附上来源（订阅与机场标识）后合并；
 *   3. 全局处理规则，默认依次为「筛选信息条目」「添加机场标识」「重名处理」，均可修改、停用、调整顺序或删除；
 *   4. 兜底去重，保证名称唯一；
 *   5. 生成 Surge 写法，写入当前配置的 [Proxy]（只替换 Aether 写入的行；与已有节点重名时追加序号）。
 * 写入 [Proxy] 的节点对象同时保存在 K.managed，导出其他客户端时直接使用，避免经 Surge 写法转换造成的信息损失。
 */
import { K, api, httpGet, logEvent, now, pool, sread, subSummaryKey, swrite, swriteIfChanged, surgeInfo } from '../runtime/env.js';
import { detectRegion } from '../nodes/ops/regions.js';
import { infoFromNames } from './traffic.js';
import { loadSettings, readSettings, saveSettings } from '../runtime/settings.js';
import { parseSubscription } from '../nodes/parse/index.js';
import { applyOperators, dedupe, infoIndexes, SOURCE, DEFAULT_SOURCE_TEMPLATE, DEFAULT_INFO_ARGS } from '../nodes/ops/index.js';
import { nodeToSurge } from '../nodes/produce/surge.js';
import { featuresFor } from '../targets/features.js';
import { parseProxyLine } from '../surge/parse.js';
import { isComment, lines } from '../util/text.js';

import { presetName, uaCandidates } from './ua.js';

export const REFRESH_INTERVAL = 20 * 3600;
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
 * 订阅摘要：{at, tryAt, error, count, downloaded, format, userinfo, nameInfo, mix, infoKey}。
 * 在订阅数据写入时生成，列表、总览与定时任务只读它，不必解析完整的节点数据。
 */
function buildSummary(d, infoArgs) {
  const nodes = d.nodes || [];
  return {
    at: d.at || 0, tryAt: d.tryAt || 0, error: d.error || '', count: nodes.length, downloaded: !!d.nodes, format: d.format || '',
    userinfo: d.userinfo || null, nameInfo: infoFromNames(nodes.map(n => n.name)),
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

/**
 * 认作 Aether 写入的节点名称：节点索引（K.managedIndex）里的名称，加上「待写名单」（K.managedNames）。
 * 索引与完整记录分开保存、体积小；待写名单在写入 [Proxy] 之前记下本次要写的名称，写入成功、索引更新后清空。
 * 因此即使写入接口超时、或完整记录过大没能保存，下次同步仍能认出这些行，不会把它们当成用户自己的节点保留下来。
 */
function managedNameSet(index) {
  return new Set(index.map(m => m.name).concat(sread(K.managedNames) || []));
}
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
/** 订阅的自动更新设置是否跟随全局默认（未单独开启或关闭）。 */
export const followsDefault = s => s.autoUpdate !== true && s.autoUpdate !== false;

/**
 * 是否参与自动更新（每天 1:00 与引擎启动时补更）：订阅单独开启或关闭时按订阅，否则按设置中的全局默认 autoUpdateDefault。
 * 不参与的订阅只在管理页手动更新。
 */
export function isAutoUpdate(s) {
  return followsDefault(s) ? readSettings().autoUpdateDefault : s.autoUpdate;
}
export const isDue = s => now() - (subSummaryOf(s.id).at || 0) >= REFRESH_INTERVAL;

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
    Object.assign(d, { at: now(), error: null, nodes: p.nodes, format: p.format, parseErrors: p.errors.slice(0, 50), parseErrorCount: p.errors.length, uaUsed: got.id });
    const ui = Object.keys(r.headers || {}).find(k => k.toLowerCase() === 'subscription-userinfo');
    d.userinfo = ui ? String(r.headers[ui]) : null;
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
 * 返回 {nodes, perSub: {id: {input, steps, output}}, merged, globalSteps, globalOrigins, lines: [{name, line, node, sub}], skipped: [{name, reason}]}；
 * merged 为全局规则的输入（各订阅的节点经各自规则处理、附上来源后合并），globalOrigins 为 nodes 中每个节点在 merged 里的序号。
 */
export function runPipeline(subs = loadSubs(), settings = readSettings()) {
  const perSub = {};
  let merged = [];
  for (const s of subs) {
    if (s.enabled === false) continue;
    const d = subData(s.id);
    if (!d.nodes) continue;
    const r = applyOperators(withSource(d.nodes, s), subOps(s));
    // 脚本规则新建的节点没有来源，这里统一补上
    const out = withSource(r.nodes, s);
    perSub[s.id] = { input: d.nodes.length, steps: r.steps, output: out.length };
    merged = merged.concat(out);
  }
  const g = applyOperators(merged, settings.globalOps || []);
  const nodes = dedupe(g.nodes);
  const opts = surgeProduceOpts();
  const out = [], skipped = [];
  for (const n of nodes) {
    const r = nodeToSurge(n, opts);
    if (r.out) out.push({ name: n.name, line: r.out, node: n, sub: n[SOURCE] ? n[SOURCE].id : '' }); else skipped.push({ name: n.name, reason: r.skip });
  }
  return { nodes, perSub, merged, globalSteps: g.steps, globalOrigins: g.origins, lines: out, skipped };
}

/** 把流水线结果写入当前配置的 [Proxy] 段。内容没有变化时不写入。 */
export async function syncProxy() {
  const ss = sread(K.subState) || {};
  try {
    const subs = loadSubs();
    const prevIndex = managedIndex();
    if (!subs.length && !prevIndex.length && !sread(K.managedNames)) return { changed: false, count: 0 };
    const cur = await api('GET', '/v1/profiles/section', { name: 'Proxy' });
    if (!cur || typeof cur.content !== 'string') throw new Error('读取 [Proxy] 段失败');
    const managedNames = managedNameSet(prevIndex);
    const taken = new Set();
    const kept = [];
    for (const ln of lines(cur.content)) {
      const p = isComment(ln) || /^\s*#!/.test(ln) ? null : parseProxyLine(ln);
      if (p && managedNames.has(p.name)) continue;
      if (p) taken.add(p.name);
      kept.push(ln);
    }
    while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
    const result = runPipeline(subs);
    const managed = [];
    const add = [];
    const opts = surgeProduceOpts();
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
    const content = kept.concat(add).join('\n');
    const names = managed.map(m => m.name);
    let changed = false;
    if (content.trim() !== String(cur.content).trim()) {
      swrite(K.managedNames, [...new Set([...managedNames, ...names])]);
      const w = await api('POST', '/v1/profiles/section', { name: 'Proxy', content, revision: cur.revision });
      if (!w || w.error) throw new Error('写入 [Proxy] 段失败：' + ((w && w.error) || '无响应'));
      changed = !!w.changed;
    }
    // 索引（名称、协议、来源）用于认出已写入的行与管理页搜索；完整记录供导出使用。内容没变时都不重写
    swriteIfChanged(K.managedIndex, managed.map(indexRow));
    swrite(K.managedNames, null);
    if (swriteIfChanged(K.managed, managed) === false) logEvent('warn', '订阅', '节点记录保存失败（可能超出 Surge 持久化存储的大小限制），导出给其他客户端时这些节点会按 Surge 写法转换');
    Object.assign(ss, { at: now(), error: null, count: managed.length, skipped: result.skipped.slice(0, 100) });
    if (changed) logEvent('info', '订阅', '节点已写入 Surge 配置：' + managed.length + ' 个', true);
    return { changed, count: managed.length, skipped: result.skipped };
  } catch (e) {
    ss.error = String((e && e.message) || e);
    logEvent('error', '订阅', '节点写入 Surge 配置失败：' + ss.error);
    return { error: ss.error };
  } finally {
    swrite(K.subState, ss);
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

/** 写入 [Proxy] 的节点对象（名称 → 节点），供导出其他客户端时使用。 */
export function managedNodes() {
  const m = new Map();
  for (const x of loadManaged()) m.set(x.name, x.node);
  return m;
}

/** 只有一个已启用订阅时，把它的流量信息带给客户端。 */
export function subsUserinfo() {
  const on = loadSubs().filter(s => s.enabled !== false);
  return on.length === 1 ? subSummaryOf(on[0].id).userinfo || null : null;
}
