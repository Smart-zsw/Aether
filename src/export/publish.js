/**
 * 导出流程：检查变化 → 采集 → 生成 → 自检 → 发布（或保留当前版本并通知）。
 * 生成、强制发布与回滚共用一把基于存储的锁（带超时），同一时间只有一个在改发布内容。
 * 定时任务、事件与管理页的生成拿不到锁时留下「待重做」标记，由它们之中正在运行的一个在结束前再生成一次，
 * 或由下一个开始的合并进本轮，最新的改动不会丢；订阅请求触发的生成（onRequest）不读写这个标记。
 */
import { K, ADMIN_HOST, api, logEvent, notify, now, sraw, sread, swrite } from '../runtime/env.js';
import { adminUrl } from '../runtime/args.js';
import { readSettings } from '../runtime/settings.js';
import { generate } from './generate.js';
import { parseKV, kvGet } from '../surge/parse.js';
import { bool, hash } from '../util/text.js';
import { thresholds } from '../targets/gates.js';
import { VERSION } from '../version.js';
import { collect, lightSig } from './collect.js';
import { managedNodes } from '../subscriptions/index.js';

export const LOCK_TTL = 290;
/** 有外部内容没有下载到时，配置没有变化也重新生成的最短间隔（秒）；地址长期失效时，连续的配置重载不会反复下载。 */
const RETRY_INTERVAL = 3600;

/**
 * 取锁，成功时返回本次的锁标识，失败返回 null。存储没有原子操作：写入后稍等片刻再读回确认，
 * 缩小两个脚本同时取锁时都以为自己拿到的窗口。onRequest 记下持有者是订阅请求触发的生成（它不处理待重做标记）。
 */
async function takeLock(onRequest) {
  const l = sread(K.lock);
  if (l && now() - l.at < LOCK_TTL) return null;
  const me = { at: now(), id: Math.random().toString(36).slice(2), onRequest: !!onRequest };
  swrite(K.lock, me);
  await new Promise(ok => setTimeout(ok, 50));
  const back = sread(K.lock);
  return back && back.id === me.id ? me.id : null;
}

/** 释放锁；只释放自己持有的那把（任务超过 LOCK_TTL 后锁可能已被别的任务取得）。 */
function releaseLock(id) {
  const l = sread(K.lock);
  if (l && l.id === id) swrite(K.lock, null);
}

const BUSY = 'busy';

/** 在锁内执行 fn（可以是异步函数）；锁被占用时返回 'busy'。onRequest 见 takeLock。 */
async function withLock(fn, onRequest) {
  const id = await takeLock(onRequest);
  if (!id) return BUSY;
  try { return await fn(); } finally { releaseLock(id); }
}

/** 合并各客户端登记的规则集：允许访问的标识、内联规则集与规则段。 */
function mergeRulesets(list) {
  const out = { allow: [], inline: {}, segs: {} };
  const allow = new Set();
  for (const r of list) {
    r.allow.forEach(id => allow.add(id));
    Object.assign(out.inline, r.inline);
    Object.assign(out.segs, r.segs);
  }
  out.allow = Array.from(allow).sort();
  return out;
}

/**
 * 发布内容：body 以注册表 id 为键保存各订阅文件的正文（含附属文件，带版本区间标记，同一份正文覆盖所有版本）；
 * rs 为规则集应答所需的数据（允许访问的标识、内联规则集与规则段）；
 * counts.byTarget 以客户端 id 为键记录节点、策略组、规则与所引用规则集的数量（按最新版本计），用到分级特性时另有 features（特性的键），
 * Clash 另有最低内核版本 minCore；gates 为带版本区间标记的正文（body，以注册表 id 为键）与规则段（segs，以标识为键）中的门槛
 * （见 gates.js 的 thresholds），应答时据此区分缓存，不在其中的不必渲染；
 * report 为导出报告，collectWarn 为采集时的警告（外部策略组或规则集下载失败等）。
 */
function pack(res, col) {
  const body = {}, byTarget = {}, sets = [];
  for (const [id, r] of Object.entries(res.outputs)) {
    body[id] = r.text;
    Object.assign(body, r.extra || {});
    byTarget[id] = { nodes: r.nodeCount, groups: r.groupCount, rules: r.ruleCount, rulesets: r.rulesetCount };
    if (r.minCore) byTarget[id].minCore = r.minCore;
    if (r.features && r.features.length) byTarget[id].features = r.features;
    if (r.rs) sets.push(r.rs);
  }
  const rs = mergeRulesets(sets);
  const gatesOf = texts => Object.fromEntries(Object.entries(texts).map(([k, t]) => [k, thresholds(t)]).filter(([, g]) => g.length));
  return {
    at: now(), version: VERSION, body, rs, gates: { body: gatesOf(body), segs: gatesOf(rs.segs) },
    hash: hash(Object.keys(body).sort().map(k => k + '\n' + body[k]).concat(JSON.stringify(rs)).join('\n')),
    counts: { byTarget },
    userinfo: col.userinfo, externalCount: col.externalCount || 0, report: res.model.report, collectWarn: col.warn, reasons: res.check.reasons,
  };
}

/** Surge 托管配置的计数摘要，用于通知与活动记录。 */
const summary = c => { const s = c.byTarget.surge; return '节点 ' + s.nodes + '，策略组 ' + s.groups + '，规则 ' + s.rules; };

const SAVE_FAILED = '保存发布内容失败（可能超出 Surge 持久化存储的大小限制）';

/** 写入发布内容；存储拒绝写入时抛出，避免把没保存下来的版本记为已发布。 */
function save(key, v) { if (!swrite(key, v)) throw new Error(SAVE_FAILED); }

/**
 * 发布元数据 {cur, prevAt, prevVersion, pendingAt}：cur 为当前版本中管理页用到的字段（见 metaOf，不含配置正文），
 * prevAt、prevVersion 为上一版本的发布时间与生成它的 Aether 版本。
 * 管理页只读它，不必解析可能有几 MB 的发布内容；发布、强制发布、回滚与待发布版本变化时同步更新。
 */
function metaOf(c) {
  return { at: c.at, checkedAt: c.checkedAt, hash: c.hash, version: c.version, counts: c.counts, forced: !!c.forced,
    externalCount: c.externalCount || 0, listen: c.listen || '', collectWarn: c.collectWarn || [], report: c.report || null };
}
function writeMeta(patch) { swrite(K.meta, Object.assign(sread(K.meta) || {}, patch)); }

/**
 * 读取发布元数据；从未写入过时返回各项为空的默认值。
 * 当前版本由其他版本的 Aether 生成时（脚本换版本后尚未重新生成），计数、导出报告等结构可能不同：
 * cur 只保留发布时间、检查时间、哈希、版本号与是否强制发布，计数与导出报告为 null，外部策略组数、提示与采集警告为空。
 */
export function loadMeta() {
  const m = sread(K.meta) || { cur: null, prevAt: 0, prevVersion: '', pendingAt: 0 };
  const c = m.cur;
  if (c && c.version !== VERSION) m.cur = { at: c.at || 0, checkedAt: c.checkedAt || 0, hash: c.hash || '', version: c.version || '', counts: null, forced: !!c.forced, externalCount: 0, listen: '', collectWarn: [], report: null };
  return m;
}

/** 正文以外随版本发给客户端或显示的信息；正文与这些都没变时，发布内容不必重写。 */
const detailsOf = c => JSON.stringify([c.userinfo, c.counts, c.externalCount, c.listen, c.collectWarn, c.report, c.version]);

/** 发布新版本；正文未变化时只更新检查时间（附带信息有变化时才重写发布内容）。返回是否有变化。 */
function publish(out, cur) {
  if (cur && cur.hash === out.hash) {
    out.at = cur.at;
    out.checkedAt = now();
    if (detailsOf(out) !== detailsOf(cur)) save(K.cur, out);
    writeMeta({ cur: metaOf(out) });
    return false;
  }
  out.checkedAt = out.at;
  if (cur) save(K.prev, cur);
  save(K.cur, out);
  writeMeta(cur ? { cur: metaOf(out), prevAt: cur.at, prevVersion: cur.version || '' } : { cur: metaOf(out) });
  return true;
}

/** 待发布版本（校验未通过）的写入与清除。 */
function setPending(p) {
  swrite(K.pending, p);
  writeMeta({ pendingAt: p ? p.at : 0 });
}

/** http-listen 不满足转发条件时给出提示。 */
function listenHint(general) {
  const kv = parseKV(general || '');
  const hl = String(kvGet(kv, 'http-listen') || '').trim();
  const wifi = bool(kvGet(kv, 'allow-wifi-access') || 'false');
  const msg = 'http-listen 须监听局域网地址且不启用认证（如 0.0.0.0:6152），否则反向代理无法转发订阅请求';
  if (hl) return /@/.test(hl) || /^(127\.|localhost|\[?::1\]?)/i.test(hl) ? msg : null;
  return wifi ? null : msg;
}

/** 当前发布的版本是否由其他版本的 Aether 生成（脚本换版本后尚未成功重新生成，订阅请求这时应答 503）。 */
function curFromOtherVersion() {
  const c = (sread(K.meta) || {}).cur;
  return !!c && c.version !== VERSION;
}

/**
 * 未发布时的通知，同样的原因只通知一次。stale 表示当前发布的版本由其他版本的 Aether 生成（见 curFromOtherVersion），
 * 这时订阅暂时不可用，通知使用单独的文案。
 */
function alertOnce(args, st, reasons, stale) {
  const key = hash((stale ? 'stale ' + VERSION + '\n' : '') + reasons.join('\n'));
  if (st.alerted === key) return;
  st.alerted = key;
  const why = reasons[0] + (reasons.length > 1 ? '（另有 ' + (reasons.length - 1) + ' 项）' : '');
  if (stale) notify('Aether', '订阅暂时不可用', 'Aether 已更新到 ' + VERSION + '，但新版本未通过校验，订阅暂时不可用。原因：' + why + '。详情见管理页的「发布」。', adminUrl(args, ADMIN_HOST));
  else notify('Aether', '配置未发布', why + '。各设备将继续使用当前版本。', adminUrl(args, ADMIN_HOST));
}

/**
 * 订阅请求触发生成前的检查：当前 Aether 版本已在同样的配置（签名相同，见 fullSig）上生成过且未通过校验时返回那次的记录
 * （state.versionFail），否则返回 null。配置不变时重新生成只会得到同样的结果。
 */
async function failedOnSameConfig() {
  const vf = (sread(K.state) || {}).versionFail;
  if (!vf || vf.version !== VERSION) return null;
  return vf.sig === fullSig(await lightSig(), readSettings()) ? vf : null;
}

/**
 * 检查并按需重新生成。opts：full（忽略签名强制生成）、manual（用户手动触发，会解除回滚后的固定）、
 * forceExternal（强制重新下载外部策略组列表）、forceRulesets（强制重新下载规则集）、
 * onRequest（订阅请求触发：当前版本在同样的配置上已失败过时直接返回，见 failedOnSameConfig；只生成一轮，不读写待重做标记）。
 * 返回 {busy, queued} | {skipped} | {published, changed} | {failed, reasons}（onRequest 因此跳过时另带 skipped）。
 * busy 时，除 onRequest 外都已留下待重做标记；
 * queued 表示持有锁的任务会在结束前处理这个标记（持有者是订阅请求触发的生成时为 false，标记留给下一个开始的生成）。
 */
export async function regenerate(args, why, opts = {}) {
  if (opts.onRequest) {
    const vf = await failedOnSameConfig();
    if (vf) return { failed: true, reasons: vf.reasons, skipped: 'failed-on-same-config' };
    const r = await withLock(() => regenerateOnce(args, why, opts, { sigAt: 0 }), true);
    return r === BUSY ? { busy: true, queued: false } : r;
  }
  const r = await withLock(async () => {
    // 开始前已有的标记来自订阅请求触发的生成持有锁期间（或上一个任务重做次数用完），并入本轮
    const left = sread(K.redo);
    if (left) opts = mergeOpts(left.opts, opts);
    let res;
    for (let round = 0; ; round++) {
      swrite(K.redo, null);
      const seen = { sigAt: 0 };
      res = await regenerateOnce(args, why, opts, seen);
      const redo = sread(K.redo);
      if (!redo || round >= 2) return res;
      // 不带任何选项的重做请求（配置重载等）早于本轮最后一次读取签名时，本轮已经看到了那次变化，不必再跑一轮
      const ro = redo.opts || {};
      if (!Object.values(ro).some(Boolean) && redo.at < seen.sigAt) { swrite(K.redo, null); return res; }
      why = redo.why || why;
      opts = mergeOpts(ro, { manual: opts.manual });
    }
  });
  if (r !== BUSY) return r;
  // 已有排队的请求时合并选项，后来的普通请求不会冲掉前面的强制下载或手动生成
  const prev = sread(K.redo), lock = sread(K.lock);
  swrite(K.redo, { at: Date.now(), why, opts: mergeOpts(prev && prev.opts, opts) });
  return { busy: true, queued: !(lock && lock.onRequest) };
}

/** 合并生成选项：各项取「或」。 */
function mergeOpts(a, b) {
  const out = Object.assign({}, a);
  for (const k of Object.keys(b || {})) out[k] = !!(out[k] || b[k]);
  return out;
}

/**
 * 签名：配置与外部资源的轻量签名，加上影响生成结果的设置、订阅写入的节点记录（其他客户端用到、Surge 写法中没有的参数只在其中）
 * 与 Aether 版本（升级后按新版本重新生成）。
 */
function fullSig(ls, settings) { return [ls.sig, 'keys=' + (settings.exportSecrets ? 1 : 0), 'nodes=' + hash(sraw(K.managed) || ''), 'v=' + VERSION].join('|'); }

/**
 * 执行一轮生成。seen.sigAt 记下最后一次开始读取签名的时间（毫秒），用于判断之后的重做请求是否已被本轮覆盖。
 * 当前发布的版本由其他版本的 Aether 生成而本轮未能发布时，在 state.versionFail 记下当前版本号、配置签名与原因
 * （见 failedOnSameConfig），发布成功后清除。
 */
async function regenerateOnce(args, why, opts, seen) {
  const st = sread(K.state) || {};
  const sig = () => { seen.sigAt = Date.now(); return lightSig(); };
  let runSig = null;
  const failed = reasons => {
    const stale = curFromOtherVersion();
    st.versionFail = stale ? { version: VERSION, sig: runSig, reasons } : null;
    alertOnce(args, st, reasons, stale);
  };
  try {
    let ls = await sig();
    const settings = readSettings();
    runSig = fullSig(ls, settings);
    if (opts.manual) st.pinSig = null;
    // 回滚后配置没有变化时保持回滚的版本，不被定时任务重新生成覆盖
    if (st.pinSig && st.pinSig === runSig) return { skipped: 'pinned' };
    // 配置与外部资源没有变化时不重新生成，除非上一轮留下的重试时间（retryAt）已到。
    // 当前版本内容很大，这里只看元数据里是否有当前版本，确定要生成时再读取
    const retry = st.retryAt && now() >= st.retryAt;
    if (!opts.full && !retry && st.sig === runSig && (sread(K.meta) || {}).cur) return { skipped: 'unchanged' };
    if (why === 'engine-started' && ls.defs.some(d => !d.local && !d.ready)) return { skipped: 'not-ready' };
    let col;
    for (let i = 0; ; i++) {
      col = await collect(ls, opts);
      const ls2 = await sig();
      const same = ls2.sig === ls.sig;
      ls = ls2;
      if (same || i >= 2) break;
    }
    const cur = sread(K.cur);
    const res = generate(col.input, { prev: cur && cur.counts, exportSecrets: settings.exportSecrets, nodeOverrides: managedNodes() });
    const out = pack(res, col);
    out.listen = listenHint(col.input.sections['General']);
    st.sig = runSig = fullSig(ls, settings);
    st.pinSig = null;
    st.lastRunAt = now();
    st.why = why;
    st.retryAt = col.incomplete ? now() + RETRY_INTERVAL : null;
    if (res.check.ok) {
      const changed = publish(out, cur);
      setPending(null);
      st.lastReasons = [];
      st.versionFail = null;
      if (st.alerted) { notify('Aether', '配置已恢复发布', summary(out.counts), adminUrl(args, ADMIN_HOST)); st.alerted = null; }
      if (changed) logEvent('info', '发布', '已发布：' + summary(out.counts));
      return { published: true, changed };
    }
    setPending(out);
    st.lastReasons = res.check.reasons;
    failed(res.check.reasons);
    logEvent('warn', '发布', '未通过校验，未发布：' + res.check.reasons[0] + (res.check.reasons.length > 1 ? '（另有 ' + (res.check.reasons.length - 1) + ' 项）' : ''));
    return { failed: true, reasons: res.check.reasons };
  } catch (e) {
    const msg = String((e && e.message) || e);
    st.lastRunAt = now();
    st.retryAt = now();
    st.lastReasons = ['生成失败：' + msg];
    failed(st.lastReasons);
    logEvent('error', '发布', '生成失败：' + msg);
    return { failed: true, reasons: st.lastReasons };
  } finally {
    swrite(K.state, st);
  }
}

/** 强制发布待发布版本。返回 true | false（没有待发布版本，或待发布版本由其他版本的 Aether 生成）| 'busy'。 */
export function forcePublish() {
  return withLock(() => {
    const p = sread(K.pending);
    if (!p || p.version !== VERSION) return false;
    const cur = sread(K.cur);
    p.forced = true;
    p.checkedAt = now();
    if (cur) save(K.prev, cur);
    save(K.cur, p);
    swrite(K.pending, null);
    const m = loadMeta();
    writeMeta({ cur: metaOf(p), prevAt: cur ? cur.at : (m.prevAt || 0), prevVersion: cur ? cur.version || '' : (m.prevVersion || ''), pendingAt: 0 });
    const st = sread(K.state) || {};
    st.lastReasons = []; st.alerted = null; st.versionFail = null;
    swrite(K.state, st);
    logEvent('info', '发布', '已强制发布待发布版本', true);
    return true;
  });
}

/**
 * 回滚到上一版本。返回 true | false（没有上一版本）| 'busy' | {error}（上一版本由其他版本的 Aether 生成，
 * 发布内容的结构可能不同，不能由当前脚本提供）。
 * 回滚后记下当时的配置签名：配置没有变化之前，定时任务不会重新生成把回滚覆盖掉；手动「立即生成」会解除。
 */
export function rollback() {
  return withLock(() => {
    const prev = sread(K.prev), cur = sread(K.cur);
    if (!prev) return false;
    if (prev.version !== VERSION) return { error: '上一版本由 Aether ' + (prev.version || '未知版本') + ' 生成，无法回滚到其他版本生成的内容' };
    save(K.cur, prev);
    if (cur) save(K.prev, cur);
    writeMeta({ cur: metaOf(prev), prevAt: cur ? cur.at : 0, prevVersion: cur ? cur.version || '' : '' });
    const st = sread(K.state) || {};
    st.pinSig = st.sig || null;
    swrite(K.state, st);
    logEvent('info', '发布', '已回滚到上一版本', true);
    return true;
  });
}

/** 让 Surge 立即更新全部外部策略组列表。 */
export async function refreshExternal() {
  const res = await api('GET', '/v1/external_resources');
  const defs = ((res && res.defines) || []).filter(d => d.type === 'policy-group' && !d.local);
  for (const d of defs) { try { await api('POST', '/v1/external_resources/update', { key: d.key }); } catch (e) { /* 单个失败不影响其他 */ } }
  return defs.length;
}
