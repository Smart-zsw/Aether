/**
 * 导出流程：检查变化 → 采集 → 生成 → 自检 → 发布（或保留当前版本并通知）。
 * 生成、强制发布与回滚共用一把基于存储的锁（带超时），同一时间只有一个在改发布内容。
 * 拿不到锁的生成请求留下「待重做」标记，由正在运行的任务结束前再生成一次，最新的改动不会丢。
 */
import { K, ADMIN_HOST, api, logEvent, notify, now, sread, swrite } from '../runtime/env.js';
import { adminUrl } from '../runtime/args.js';
import { readSettings } from '../runtime/settings.js';
import { generate } from './generate.js';
import { parseKV, kvGet } from '../surge/parse.js';
import { bool, hash } from '../util/text.js';
import { VERSION } from '../version.js';
import { collect, lightSig } from './collect.js';
import { managedNodes, subsUserinfo } from '../subscriptions/index.js';

export const LOCK_TTL = 290;

/**
 * 取锁，成功时返回本次的锁标识，失败返回 null。存储没有原子操作：写入后稍等片刻再读回确认，
 * 缩小两个脚本同时取锁时都以为自己拿到的窗口。
 */
async function takeLock() {
  const l = sread(K.lock);
  if (l && now() - l.at < LOCK_TTL) return null;
  const me = { at: now(), id: Math.random().toString(36).slice(2) };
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

/** 在锁内执行 fn（可以是异步函数）；锁被占用时返回 'busy'。 */
async function withLock(fn) {
  const id = await takeLock();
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
 * 发布内容：body 以注册表 id 为键保存各订阅文件的正文（含附属文件）；rs 为规则集应答所需的数据（允许访问的标识、内联规则集与规则段）；
 * counts.byTarget 以客户端 id 为键记录节点、策略组、规则与所引用规则集的数量，Clash 另有最低内核版本 minCore；
 * report 为导出报告，collectWarn 为采集时的警告（外部策略组或规则集下载失败等）。
 */
function pack(res, col) {
  const body = {}, byTarget = {}, sets = [];
  for (const [id, r] of Object.entries(res.outputs)) {
    body[id] = r.text;
    Object.assign(body, r.extra || {});
    byTarget[id] = { nodes: r.nodeCount, groups: r.groupCount, rules: r.ruleCount, rulesets: r.rulesetCount };
    if (r.minCore) byTarget[id].minCore = r.minCore;
    if (r.rs) sets.push(r.rs);
  }
  const rs = mergeRulesets(sets);
  return {
    at: now(), version: VERSION, body, rs,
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
 * 发布元数据 {cur, prevAt, pendingAt}：cur 为当前版本中管理页用到的字段（见 metaOf，不含配置正文）。
 * 管理页只读它，不必解析可能有几 MB 的发布内容；发布、强制发布、回滚与待发布版本变化时同步更新。
 */
function metaOf(c) {
  return { at: c.at, checkedAt: c.checkedAt, hash: c.hash, counts: c.counts, forced: !!c.forced,
    externalCount: c.externalCount || 0, listen: c.listen || '', collectWarn: c.collectWarn || [], report: c.report || null };
}
function writeMeta(patch) { swrite(K.meta, Object.assign(sread(K.meta) || {}, patch)); }

/** 读取发布元数据；从未写入过时返回各项为空的默认值。 */
export function loadMeta() { return sread(K.meta) || { cur: null, prevAt: 0, pendingAt: 0 }; }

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
  writeMeta(cur ? { cur: metaOf(out), prevAt: cur.at } : { cur: metaOf(out) });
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

function alertOnce(args, st, reasons) {
  const key = hash(reasons.join('\n'));
  if (st.alerted === key) return;
  st.alerted = key;
  notify('Aether', '配置未发布', reasons[0] + (reasons.length > 1 ? '（另有 ' + (reasons.length - 1) + ' 项）' : '') + '。各设备将继续使用当前版本。', adminUrl(args, ADMIN_HOST));
}

/**
 * 检查并按需重新生成。opts：full（忽略签名强制生成）、manual（用户手动触发，会解除回滚后的固定）、
 * forceExternal（强制重新下载外部策略组列表）、forceRulesets（强制重新下载规则集）。
 * 返回 {busy} | {skipped} | {published, changed} | {failed, reasons}；busy 时已留下待重做标记。
 */
export async function regenerate(args, why, opts = {}) {
  const r = await withLock(async () => {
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
  const prev = sread(K.redo);
  swrite(K.redo, { at: Date.now(), why, opts: mergeOpts(prev && prev.opts, opts) });
  return { busy: true };
}

/** 合并生成选项：各项取「或」。 */
function mergeOpts(a, b) {
  const out = Object.assign({}, a);
  for (const k of Object.keys(b || {})) out[k] = !!(out[k] || b[k]);
  return out;
}

/** 签名：配置与外部资源的轻量签名，加上影响生成结果的设置与 Aether 版本（升级后按新版本重新生成）。 */
function fullSig(ls, settings) { return ls.sig + '|keys=' + (settings.exportSecrets ? 1 : 0) + '|v=' + VERSION; }

/** 执行一轮生成。seen.sigAt 记下最后一次开始读取签名的时间（毫秒），用于判断之后的重做请求是否已被本轮覆盖。 */
async function regenerateOnce(args, why, opts, seen) {
  const st = sread(K.state) || {};
  const sig = () => { seen.sigAt = Date.now(); return lightSig(); };
  try {
    let ls = await sig();
    const settings = readSettings();
    if (opts.manual) st.pinSig = null;
    // 回滚后配置没有变化时保持回滚的版本，不被定时任务重新生成覆盖
    if (st.pinSig && st.pinSig === fullSig(ls, settings)) return { skipped: 'pinned' };
    // 当前版本内容很大，跳过判断只看元数据里是否有当前版本，确定要生成时再读取
    if (!opts.full && (sread(K.meta) || {}).cur && st.sig === fullSig(ls, settings) && st.lastRunAt && now() - st.lastRunAt < 86400) return { skipped: 'unchanged' };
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
    if (!out.userinfo) out.userinfo = subsUserinfo();
    st.sig = fullSig(ls, settings);
    st.pinSig = null;
    st.lastRunAt = now();
    st.why = why;
    if (res.check.ok) {
      const changed = publish(out, cur);
      setPending(null);
      st.lastReasons = [];
      st.lastError = null;
      if (st.alerted) { notify('Aether', '配置已恢复发布', summary(out.counts), adminUrl(args, ADMIN_HOST)); st.alerted = null; }
      if (changed) logEvent('info', '发布', '已发布：' + summary(out.counts), true);
      return { published: true, changed };
    }
    setPending(out);
    st.lastReasons = res.check.reasons;
    alertOnce(args, st, res.check.reasons);
    logEvent('warn', '发布', '未通过校验，未发布：' + res.check.reasons[0] + (res.check.reasons.length > 1 ? '（另有 ' + (res.check.reasons.length - 1) + ' 项）' : ''));
    return { failed: true, reasons: res.check.reasons };
  } catch (e) {
    const msg = String((e && e.message) || e);
    st.lastRunAt = now();
    st.lastError = msg;
    st.lastReasons = ['生成失败：' + msg];
    alertOnce(args, st, st.lastReasons);
    logEvent('error', '发布', '生成失败：' + msg);
    return { failed: true, reasons: st.lastReasons };
  } finally {
    swrite(K.state, st);
  }
}

/** 强制发布待发布版本。返回 true | false（没有待发布版本）| 'busy'。 */
export function forcePublish() {
  return withLock(() => {
    const p = sread(K.pending);
    if (!p) return false;
    const cur = sread(K.cur);
    p.forced = true;
    p.checkedAt = now();
    if (cur) save(K.prev, cur);
    save(K.cur, p);
    swrite(K.pending, null);
    writeMeta({ cur: metaOf(p), prevAt: cur ? cur.at : (loadMeta().prevAt || 0), pendingAt: 0 });
    const st = sread(K.state) || {};
    st.lastReasons = []; st.alerted = null;
    swrite(K.state, st);
    logEvent('info', '发布', '已强制发布待发布版本', true);
    return true;
  });
}

/**
 * 回滚到上一版本。返回 true | false（没有上一版本）| 'busy'。
 * 回滚后记下当时的配置签名：配置没有变化之前，定时任务不会重新生成把回滚覆盖掉；手动「立即生成」会解除。
 */
export function rollback() {
  return withLock(() => {
    const prev = sread(K.prev), cur = sread(K.cur);
    if (!prev) return false;
    save(K.cur, prev);
    if (cur) save(K.prev, cur);
    writeMeta({ cur: metaOf(prev), prevAt: cur ? cur.at : 0 });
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
