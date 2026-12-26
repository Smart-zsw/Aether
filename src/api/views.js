/**
 * 管理页各页面的数据快照（JSON）。只输出页面需要的字段：机场订阅地址经过遮盖，不包含生成的配置正文、
 * 管理密钥与已启用的两步验证密钥（只有设置过程中尚未确认的密钥会返回给页面用于显示二维码）。
 */
import { K, loadEvents, now, sread, surgeInfo } from '../runtime/env.js';
import { publicAdminPath, readSettings } from '../runtime/settings.js';
import { moduleOutdated } from '../runtime/args.js';
import { TARGETS } from '../targets/registry.js';
import { clientText, fromParam, sinceText, titleOf as featureTitle } from '../targets/features.js';
import { publicOrigin, subBase } from '../http/serve.js';
import { activeInfoArgs, infoKeyOf, mixOf, nodeFacts, subSummaryOf, subTraffic, loadSubs, subData, subOps, tagOf, withSource, runPipeline, surgeProduceOpts, cronOf, managedIndex, usesHosts } from '../subscriptions/index.js';
import { uaOf, uaPresetOf } from '../subscriptions/ua.js';
import { nodeToSurge } from '../nodes/produce/surge.js';
import { applyOperators } from '../nodes/ops/index.js';
import { allRegions } from '../nodes/ops/regions.js';
import { hostValueText } from '../surge/parse.js';
import { LOCK_TTL, loadMeta } from '../export/publish.js';
import { maskUrl } from '../util/text.js';
import { nextRun, parseCron } from '../shared/cron.js';
import { ruleLabel } from '../shared/rule-defs.js';
import { listSessions } from '../auth/session.js';
import { otpauthUri } from '../auth/otp.js';
import { HOMEPAGE, VERSION } from '../version.js';

const TRAFFIC_ALERT = 0.8, EXPIRE_ALERT_DAYS = 7, STALE_DAYS = 2;

/** 运行 Surge 的设备与 UTC 相差的分钟数，定时任务按它的时间执行。 */
const utcOffset = () => -new Date().getTimezoneOffset();

/** from 之后最近的一次更新时间（Unix 秒）。 */
const runAfter = (cron, from) => nextRun(parseCron(cron), from, utcOffset());

/** 订阅默认的自动更新：是否开启、更新时间，以及页面计算接下来的更新时间所需的 offset。 */
const autoDefault = st => ({ on: st.autoUpdateDefault, cron: st.autoUpdateCron, offset: utcOffset() });

/** 管理页的公网入口地址；未开启或未设置订阅域名时为空。 */
function publicAdminUrl(args) {
  const path = publicAdminPath();
  return path && args.host ? publicOrigin(args) + path : '';
}

/**
 * 发布状态：ok、failing（最新更改未通过校验）、busy（正在生成）、none（尚未发布）。cur 为发布元数据里的当前版本。
 * stale 为当前 Aether 版本号：当前发布的版本由其他版本的 Aether 生成、当前版本又未能发布时（订阅暂时不可用），否则为空。
 */
function publishState(cur) {
  const st = sread(K.state) || {}, lock = sread(K.lock);
  const reasons = st.lastReasons || [];
  const state = lock && now() - lock.at < LOCK_TTL ? 'busy' : !cur ? 'none' : reasons.length ? 'failing' : 'ok';
  const stale = cur && cur.version !== VERSION && reasons.length ? VERSION : '';
  return { state, at: cur ? cur.at : 0, reasons, stale, lastRunAt: st.lastRunAt || 0, why: st.why || '' };
}

/**
 * 订阅摘要。列表、总览只读订阅的小摘要（见 subSummaryOf）；只有摘要生成后筛选规则又变了（infoKey 不同）时，
 * 才读取完整的节点数据按当前规则重算分布。详情页已读取完整数据，直接传入算好的 mix。
 * autoUpdate 为最终的更新时间（cron 表达式，不自动更新时为空），autoUpdateSetting 为订阅自身的设置（跟随全局默认时为 null）；
 * stale 表示最近一次成功更新之后已错过两次更新时间，且已满 STALE_DAYS 天。
 */
function subSummary(s, infoKey, mix) {
  const m = subSummaryOf(s.id), cron = cronOf(s);
  if (!mix && m.infoKey === infoKey) mix = m.mix;
  if (!mix) { const nodes = subData(s.id).nodes || []; mix = mixOf(nodes, nodeFacts(nodes, JSON.parse(infoKey))); }
  return Object.assign({}, mix, {
    id: s.id, name: s.name, url: maskUrl(s.url), website: s.website || '', enabled: s.enabled !== false,
    autoUpdate: cron, autoUpdateSetting: s.autoUpdate,
    nodes: m.count, downloaded: m.downloaded, error: m.error, at: m.at, tryAt: m.tryAt,
    stale: !!cron && !!m.at && now() - m.at > STALE_DAYS * 86400 && now() > runAfter(cron, runAfter(cron, m.at)),
    format: m.format, traffic: subTraffic(s, m), manual: s.manual || null, ops: (s.ops || []).length,
    uaPreset: uaPresetOf(s), ua: uaPresetOf(s) === 'custom' ? s.ua : '', tag: s.tag == null ? null : s.tag, tagText: tagOf(s),
  });
}

/** 需要处理的事项，严重的（bad）在前。 */
function alerts(subs, pub, ss) {
  const out = [];
  if (pub.stale) out.push({ level: 'bad', text: 'Aether 已更新到 ' + pub.stale + '，但新版本未通过校验，订阅暂时不可用', to: '/publish' });
  else if (pub.state === 'failing') out.push({ level: 'bad', text: '最新更改未通过校验，客户端仍在使用上一版本', to: '/publish' });
  if (ss.error) out.push({ level: 'bad', text: '节点写入 Surge 配置失败：' + ss.error, to: '/subscriptions' });
  if (ss.hostError) out.push({ level: 'bad', text: '节点专用解析写入失败：' + ss.hostError, to: '/subscriptions' });
  if (ss.scheduleError) out.push({ level: 'bad', text: '订阅更新时间写入 Surge 配置失败：' + ss.scheduleError, to: '/settings' });
  for (const s of subs) {
    if (!s.enabled) continue;
    if (s.error) out.push({ level: 'bad', text: '「' + s.name + '」下载失败：' + s.error, to: '/subscriptions/' + s.id });
    else if (s.stale) out.push({ level: 'warn', text: '「' + s.name + '」已 ' + Math.floor((now() - s.at) / 86400) + ' 天未成功更新', to: '/subscriptions/' + s.id });
    const t = s.traffic;
    if (t && t.total && t.used / t.total >= TRAFFIC_ALERT) out.push({ level: 'warn', text: '「' + s.name + '」流量已用 ' + Math.round((t.used / t.total) * 100) + '%', to: '/subscriptions/' + s.id });
    if (t && t.expire) {
      const days = Math.ceil((t.expire - now()) / 86400);
      if (days <= EXPIRE_ALERT_DAYS) out.push({ level: days <= 0 ? 'bad' : 'warn', text: days <= 0 ? '「' + s.name + '」已到期' : '「' + s.name + '」' + days + ' 天后到期', to: '/subscriptions/' + s.id });
    }
  }
  return out.filter(a => a.level === 'bad').concat(out.filter(a => a.level !== 'bad'));
}

/** 客户端的显示名称（注册表中的非附属项，按注册表顺序）：{id: 名称}。 */
const clientTitles = () => Object.fromEntries(TARGETS.filter(t => !t.aux).map(t => [t.id, t.title]));

/**
 * 各客户端的订阅地址、节点数与最近一次拉取；拉取记录的 client 为客户端版本的显示文字（没有版本时为空），
 * pinned 表示版本来自订阅地址的 client 参数而不是从 User-Agent 识别。
 */
function targetsInfo(args, settings, cur) {
  const pulls = sread(K.pulls) || {};
  const byTarget = (cur && cur.counts && cur.counts.byTarget) || {};
  return TARGETS.filter(t => !t.aux).map(t => {
    const url = args.host && settings.token ? subBase(args, settings.token) + t.file : '';
    const p = pulls[t.id];
    return {
      id: t.id, title: t.title, desc: t.desc, file: t.file, url,
      importLink: url && t.importLink ? t.importLink(url) : '', importLabel: '导入到 ' + t.title,
      nodes: byTarget[t.id] ? byTarget[t.id].nodes : null,
      pull: p ? { at: p.at, ip: p.ip, ua: p.ua, client: clientText(t.id, p.client, t.title), pinned: fromParam(p.client) } : null,
    };
  });
}

/** 最近的一次自动更新 {at, count}：时间与届时更新的订阅数；没有自动更新的订阅时为 null。 */
function nextUpdate(subs) {
  const times = subs.filter(s => s.enabled && s.autoUpdate).map(s => runAfter(s.autoUpdate, now()));
  if (!times.length) return null;
  const at = Math.min(...times);
  return { at, count: times.filter(t => t === at).length };
}

/** 总览页数据。 */
export function overviewView(args) {
  const settings = readSettings();
  const info = infoKeyOf(activeInfoArgs(settings));
  const subs = loadSubs().map(s => subSummary(s, info));
  const ss = sread(K.subState) || {};
  const cur = loadMeta().cur;
  const pub = publishState(cur);
  return {
    surge: surgeInfo(), rules: (settings.globalOps || []).length + subs.reduce((a, s) => a + s.ops, 0),
    subs, targets: targetsInfo(args, settings, cur),
    pipeline: { globalOps: (settings.globalOps || []).filter(o => !o.disabled).length, written: ss.count || 0, skipped: (ss.skipped || []).length, syncedAt: ss.at || 0, error: ss.error || '' },
    publish: pub, alerts: alerts(subs, pub, ss), host: args.host, nextUpdate: nextUpdate(subs), moduleOutdated: moduleOutdated(args),
    autoDefault: autoDefault(settings),
  };
}

export function subsView() {
  const info = infoKeyOf(activeInfoArgs());
  return { subs: loadSubs().map(s => subSummary(s, info)), autoDefault: autoDefault(readSettings()) };
}

export function subView(id) {
  const s = loadSubs().find(x => x.id === id);
  if (!s) return null;
  const d = subData(s.id);
  const ss = sread(K.subState) || {};
  const opts = surgeProduceOpts();
  const infoArgs = activeInfoArgs();
  // 详情页本来就要逐个列出节点：一次遍历同时得到节点表与分布统计
  const all = d.nodes || [];
  const facts = nodeFacts(all, infoArgs);
  const nodes = all.map((n, i) => ({ name: n.name, type: n.type, server: n.server, port: n.port, region: facts[i].region, surgeSkip: nodeToSurge(n, opts).skip || '', info: facts[i].info }));
  return Object.assign(subSummary(s, infoKeyOf(infoArgs), mixOf(all, facts)), {
    uaString: uaOf(s, d.uaUsed), uaUsed: d.uaUsed || '', nodeList: nodes, autoDefault: autoDefault(readSettings()),
    parseErrors: d.parseErrors || [], parseErrorCount: d.parseErrorCount || 0,
    hosts: {
      count: (d.hosts || []).length, on: usesHosts(s), error: ss.hostError || '',
      written: ((ss.hostWritten && ss.hostWritten[s.id]) || []).map(e => ({ host: e.host, kind: e.ip ? '固定 IP' : e.alias ? '别名' : 'DNS 服务器', value: hostValueText(e) })),
      skipped: (ss.hostSkipped && ss.hostSkipped[s.id]) || [],
    },
  });
}

export function clientsView(args) {
  const settings = readSettings();
  return { host: args.host, targets: targetsInfo(args, settings, loadMeta().cur) };
}

/** 相同的提示合并为一条并注明次数（网址经过省略后可能相同）。 */
function merged(list) {
  const m = new Map();
  for (const x of list) m.set(x, (m.get(x) || 0) + 1);
  return Array.from(m, ([text, n]) => (n > 1 ? text + '（共 ' + n + ' 处）' : text));
}

/**
 * 发布页数据。prevOther：上一版本由其他版本的 Aether 生成（这时无法回滚），prevVersion 为生成它的版本号（未记录时为空）。
 * features 为各客户端用到的分级特性：{客户端 id: [{title, since}]}，表中查不到的特性 title 为 key、since 为空（见 features.js 的 titleOf）。
 */
export function publishView() {
  const meta = loadMeta(), cur = meta.cur;
  const pub = publishState(cur);
  const byTarget = (cur && cur.counts && cur.counts.byTarget) || {};
  const features = Object.fromEntries(Object.entries(byTarget).filter(([, c]) => c.features)
    .map(([id, c]) => [id, c.features.map(k => ({ title: featureTitle(id, k), since: sinceText(id, k) }))]));
  return Object.assign(pub, {
    titles: clientTitles(), forced: !!(cur && cur.forced), counts: cur ? cur.counts : null, features,
    externalCount: cur ? cur.externalCount || 0 : 0, prevAt: meta.prevAt || 0, pendingAt: meta.pendingAt || 0,
    prevOther: !!meta.prevAt && meta.prevVersion !== VERSION, prevVersion: meta.prevVersion || '',
    hints: merged([].concat(cur && cur.listen ? [cur.listen] : [], (cur && cur.collectWarn) || [])),
    report: cur && cur.report ? Object.assign({}, cur.report, { warn: merged(cur.report.warn || []) }) : null,
  });
}

export function settingsView(args, ctx) {
  const s = readSettings();
  const p = s.totpPending;
  return {
    exportSecrets: !!s.exportSecrets, autoDefault: autoDefault(s), publicEnabled: !!(s.publicAdmin && s.publicAdmin.enabled), publicUrl: publicAdminUrl(args), host: args.host, mode: ctx.mode,
    totp: !!s.totpSecret, totpPending: p && now() - p.at < 600 ? { secret: p.secret, uri: otpauthUri(p.secret, args.host || 'Aether') } : null,
    sessions: listSessions().map(x => Object.assign(x, { current: !!(ctx.session && ctx.session.id === x.id) })),
    version: VERSION, homepage: HOMEPAGE,
  };
}

/**
 * 规则所在的范围列表：全局与各订阅。regions 为规则表单中的地区选项 [[代码, 旗帜与名称]]，由 Surge 的脚本环境生成，
 * 地区与名称和识别时所用的一致（见 regions.js），不随浏览器的 Intl 变化。at 为最近一次成功下载的时间，节点更新后页面据此重新计算预览。
 */
export function scopesView() {
  const st = readSettings();
  return {
    regions: allRegions().map(r => [r.code, r.flag + ' ' + r.label]),
    scopes: [{ id: 'g', name: '全局', ops: st.globalOps || [] }]
      .concat(loadSubs().map(s => {
        const { downloaded, at } = subSummaryOf(s.id);
        return { id: 's.' + s.id, name: s.name, ops: s.ops || [], tag: tagOf(s), enabled: s.enabled !== false, downloaded, at };
      })),
  };
}

const TRACE_LIMIT = 1000;

/**
 * 每个输入节点的去向：{from, to, removedBy, surgeSkip}。removedBy 为移除它的规则名称，保留时为空；surgeSkip 为 Surge 不支持它的原因。
 * names 为输入名称，r 为 applyOperators 的结果，finalNames 为最终名称（与 r.nodes 一一对应），labelOf(序号) 给出规则名称，
 * surgeOf(最终序号) 给出 Surge 不支持的原因。
 */
function traceOf(names, r, finalNames, labelOf, surgeOf) {
  const out = names.map(n => ({ from: n, to: '', removedBy: '', surgeSkip: '' }));
  for (const st of r.steps) for (const i of st.removedIdx || []) if (out[i] && !out[i].removedBy) out[i].removedBy = labelOf(st.index);
  r.origins.forEach((i, k) => { if (out[i]) { out[i].to = finalNames[k]; out[i].surgeSkip = surgeOf(k); } });
  for (const x of out) if (!x.to && !x.removedBy) x.removedBy = '规则执行结果';
  return out.slice(0, TRACE_LIMIT);
}

const stepView = st => ({
  index: st.index, type: st.type, before: st.before, after: st.after, error: st.error || '',
  removed: (st.removed || []).slice(0, 50), removedCount: (st.removed || []).length,
  renamed: (st.renamed || []).slice(0, 20), renamedCount: (st.renamed || []).length,
});

/** 用尚未保存的规则预览处理结果。scope 为 'g' 或 's.<id>'，ops 为规则列表。 */
export function previewView(scope, ops) {
  const opts = surgeProduceOpts();
  if (scope === 'g') {
    const r = runPipeline(loadSubs(), Object.assign({}, readSettings(), { globalOps: ops }), opts);
    const input = r.merged.length;
    const skip = new Map(r.skipped.map(x => [x.name, x.reason]));
    const finalNames = r.nodes.map(n => n.name);
    return {
      input, steps: r.globalSteps.map(stepView),
      trace: traceOf(r.merged.map(n => n.name), { steps: r.globalSteps, origins: r.globalOrigins }, finalNames, i => (i + 1) + '. ' + ruleLabel(ops[i] && ops[i].type), k => skip.get(finalNames[k]) || ''),
      nodes: r.lines.map(x => ({ name: x.name, type: x.node.type })).concat(r.skipped.map(x => ({ name: x.name, surgeSkip: x.reason }))),
    };
  }
  const s = loadSubs().find(x => 's.' + x.id === scope);
  if (!s) return null;
  const d = subData(s.id);
  if (!d.nodes) return { input: 0, steps: [], nodes: [], notDownloaded: true };
  const r = applyOperators(withSource(d.nodes, s), subOps(Object.assign({}, s, { ops })));
  const surge = r.nodes.map(n => nodeToSurge(n, opts).skip || '');
  return {
    input: d.nodes.length,
    trace: traceOf(d.nodes.map(n => n.name), r, r.nodes.map(n => n.name), i => (i + 1) + '. ' + ruleLabel(ops[i] && ops[i].type), k => surge[k]),
    steps: r.steps.map(stepView),
    nodes: r.nodes.map((n, k) => ({ name: n.name, type: n.type, surgeSkip: surge[k] })),
  };
}

/** 活动记录，最新的在前。 */
export function eventsView() {
  return { events: loadEvents().slice().reverse() };
}

/** 已写入 Surge 的节点（供全局搜索）：名称、协议与来源订阅。 */
export function nodesView() {
  return { nodes: managedIndex().filter(n => n.type) };
}
