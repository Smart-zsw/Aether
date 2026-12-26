/**
 * 管理操作（均经 POST api/action 调用）。输入为带类型的 JSON：{do, ...参数}；
 * ctx = {mode, session} 为发起请求的入口与会话。
 * 返回 {ok, message, data?}；参数无效时 ok 为 false，message 说明原因。
 * 操作可另外返回 log（[来源, 文字]），成功时（或新增的订阅已保存、data.id 存在时）记入活动记录。
 * 订阅或规则变化后立即同步 [Proxy]；Surge 随之重载配置并触发重新导出。
 */
import { loadSettings, readSettings, saveSettings, rotateToken, newPublicSlug } from '../runtime/settings.js';
import { logEvent, now, randomBytes, randomToken } from '../runtime/env.js';
import { loadSubs, saveSubs, fetchSub, syncProxy, refreshSubs, subData, dropSubData, refreshSummaries } from '../subscriptions/index.js';
import { syncSchedules } from '../subscriptions/schedule.js';
import { cronText, parseCron } from '../shared/cron.js';
import { CUSTOM_UA, DEFAULT_UA_PRESET, isUaPreset } from '../subscriptions/ua.js';
import { regenerate, forcePublish, rollback, refreshExternal } from '../export/publish.js';
import { RULE_DEFS, formToRule, ruleLabel } from '../shared/rule-defs.js';
import { base32Encode, otpauthUri, verifyTotp } from '../auth/otp.js';
import { destroyAllSessions, destroySession, rebindSession } from '../auth/session.js';
import { hasOwn } from '../util/text.js';

const BAD_NAME = /[=,"\n]/;
const TOTP_SETUP_TTL = 600;
const str = v => (v == null ? '' : String(v)).trim();

class InputError extends Error {}
const fail = msg => { throw new InputError(msg); };

function syncResult(r, okText, data) {
  if (r.error) return { ok: false, message: '节点写入配置失败：' + r.error, data };
  if (r.failed && r.failed.length) return { ok: false, message: '以下订阅下载失败，已保留上次的节点：' + r.failed.join('、'), data };
  if (r.hostError) return { ok: false, message: '节点专用解析写入配置失败：' + r.hostError, data };
  if (r.scheduleError) return { ok: false, message: '已保存，但更新时间写入配置失败：' + r.scheduleError, data };
  return { ok: true, message: okText, data };
}

/** 订阅增减或设置变化后，同步节点与更新时间。 */
async function syncSubs() {
  const r = await syncProxy();
  r.scheduleError = await syncSchedules();
  return r;
}

function readCron(v) {
  try { return parseCron(v).expr; } catch (e) { return fail('更新时间：' + e.message); }
}

/** 校验订阅设置。existing 为正在编辑的订阅（新增时为 null）。autoUpdate 为 cron 表达式、false（关闭），其他值表示跟随全局默认（null）。 */
function readSub(f, existing) {
  const name = str(f.name);
  const url = str(f.url);
  const website = str(hasOwn(f, 'website') ? f.website : existing && existing.website);
  const uaPreset = str(f.uaPreset) || DEFAULT_UA_PRESET;
  const ua = str(f.ua);
  if (!name || BAD_NAME.test(name)) fail('名称不能为空，且不能包含 = , " 字符');
  if (name.length > 40) fail('名称最多 40 个字符');
  if (loadSubs().some(s => s.name === name && (!existing || s.id !== existing.id))) fail('已有同名订阅');
  if ((!existing || url) && !/^https?:\/\/\S+$/i.test(url)) fail('订阅地址需以 http:// 或 https:// 开头');
  if (website) {
    // 官网会完整显示。只允许 HTTP(S)，拒绝带账户信息的地址和误填的订阅链接。
    const match = /^https?:\/\/(?:[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*|\[[\da-f:]+\])(?::(\d+))?(?:[/?#][^\s\\|]*)?$/iu.exec(website);
    if (!match || Number(match[1]) > 65535) fail('请填写以 https:// 或 http:// 开头的完整机场官网地址');
    const address = website.split('#')[0];
    if ([url, existing && existing.url].some(u => u && u.split('#')[0] === address)) fail('请填写机场官网，勿填订阅地址');
  }
  if (!isUaPreset(uaPreset)) fail('未知的下载身份');
  if (uaPreset === CUSTOM_UA && !ua) fail('选择“自定义”时需要填写 User-Agent');
  if (ua.length > 200 || /[\r\n]/.test(ua)) fail('User-Agent 无效');
  let tag = null;
  if (f.tagMode === 'none') tag = '';
  else if (f.tagMode === 'custom') {
    tag = str(f.tag);
    if (!tag) fail('请填写自定义的机场标识，或选择「不加」');
    if (BAD_NAME.test(tag) || tag.length > 20) fail('机场标识最多 20 个字符，且不能包含 = , " 字符');
  }
  return {
    name, url, website, uaPreset, ua: uaPreset === CUSTOM_UA ? ua : '', tag, manual: readManual(f),
    autoUpdate: f.autoUpdate === false ? false : typeof f.autoUpdate === 'string' ? readCron(f.autoUpdate) : null, enabled: f.enabled !== false,
  };
}

/**
 * 手动设置的流量与到期：manualTotal 为总流量（GB，留空表示自动识别）；manualExpire 为 auto、never（长期有效）
 * 或 date（此时 manualDate 为 YYYY-MM-DD）。返回 {total, expire, date}，都未设置时为 null。
 * 到期取 Surge 所在设备当天 23:59；同时保存日期原文，页面直接显示它，不随浏览器所在时区换算而错开一天。
 */
function readManual(f) {
  const m = {};
  const total = str(f.manualTotal);
  if (total) {
    const gb = Number(total);
    if (!(gb > 0 && gb < 1e7)) fail('总流量需为大于 0 的数字（单位 GB）');
    m.total = Math.round(gb * 1073741824);
  }
  if (f.manualExpire === 'never') m.expire = 'never';
  else if (f.manualExpire === 'date') {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(f.manualDate));
    if (!d) fail('请选择到期日期');
    m.expire = Math.floor(new Date(+d[1], d[2] - 1, +d[3], 23, 59).getTime() / 1000);
    m.date = d[0];
  }
  return m.total || m.expire ? m : null;
}

/** 范围 's.<id>' 对应的订阅。 */
const subOfScope = (subs, scope) => subs.find(x => 's.' + x.id === scope);

/**
 * 读取并改写某个范围（'g' 全局，'s.<id>' 订阅）的规则列表；范围不存在时报错。
 * 所有改写规则的操作都经过这里，公网会话带来新的脚本代码时在此拒绝（见 checkScripts）。
 */
function withOps(scope, fn, ctx) {
  if (scope === 'g') {
    const st = loadSettings();
    const next = fn(st.globalOps || []);
    checkScripts(ctx, st.globalOps || [], next);
    st.globalOps = next;
    saveSettings(st);
    refreshSummaries();
    return;
  }
  const subs = loadSubs();
  const s = subOfScope(subs, scope);
  if (!s) fail('范围不存在');
  const next = fn(s.ops || []);
  checkScripts(ctx, s.ops || [], next);
  s.ops = next;
  saveSubs(subs);
}

function toRule(f) {
  if (RULE_DEFS[f.type] && RULE_DEFS[f.type].scope === 'global' && f.scope !== 'g') fail('「' + RULE_DEFS[f.type].label + '」只能用于全局规则');
  try { return formToRule(f.type, f.form || {}); } catch (e) { return fail(e.message); }
}

const scopeName = scope => (scope === 'g' ? '全局规则' : '「' + ((subOfScope(loadSubs(), scope) || {}).name || '') + '」');

/**
 * 按序号定位规则。页面同时传来它看到的规则内容（expect），与服务端当前的规则不一致时说明列表已经变了
 * （例如上一个操作还没刷新完），拒绝执行，避免删除或移动到别的规则。
 */
const indexIn = (ops, i, expect) => {
  if (!(Number.isInteger(i) && i >= 0 && i < ops.length)) fail('规则不存在');
  if (expect !== undefined && JSON.stringify(ops[i]) !== JSON.stringify(expect)) fail('规则列表已变化，请刷新后重试');
  return i;
};

/** 某个范围当前保存的规则。 */
export function opsOf(scope) {
  if (scope === 'g') return readSettings().globalOps || [];
  const s = subOfScope(loadSubs(), scope);
  return s ? s.ops || [] : [];
}

/**
 * 自定义脚本可以执行任意代码，只能在本机管理页添加或修改：公网会话的 ops 里只能出现 saved 中已有的脚本（代码完全相同）。
 */
export function checkScripts(ctx, saved, ops) {
  if (!ctx || ctx.mode !== 'public') return;
  const known = new Set(saved.filter(o => o && o.type === 'script').map(o => String((o.args || {}).code || '')));
  for (const o of ops) if (o && o.type === 'script' && !known.has(String((o.args || {}).code || ''))) fail('自定义脚本只能在本机管理页添加或修改');
}

const ACTIONS = {
  async 'sub-add'(args, f) {
    const subs = loadSubs();
    const s = Object.assign({ id: randomToken(10), addedAt: now(), ops: [] }, readSub(f, null));
    subs.push(s);
    saveSubs(subs);
    const d = await fetchSub(s);
    const r = await syncSubs();
    if (d.error) return { ok: false, message: '已添加，但下载失败：' + d.error, data: { id: s.id } };
    return Object.assign(syncResult(r, '已添加，识别到 ' + d.nodes.length + ' 个节点', { id: s.id }), { log: ['订阅', '添加「' + s.name + '」'] });
  },
  async 'sub-save'(args, f) {
    const subs = loadSubs();
    const s = subs.find(x => x.id === f.id) || fail('订阅不存在');
    const v = readSub(f, s);
    const refetch = !!v.url && v.url !== s.url;
    if (!v.url) v.url = s.url;
    // 仅修改官网时无需读取或改写 Surge 配置。manual 是表单中唯一的对象字段。
    const websiteOnly = v.website !== (s.website || '') && Object.keys(v).every(k =>
      k === 'website' || s[k] === v[k] || (k === 'manual' && JSON.stringify(s[k]) === JSON.stringify(v[k])));
    Object.assign(s, v);
    saveSubs(subs);
    if (websiteOnly) return { ok: true, message: '已保存', log: ['订阅', '「' + s.name + '」的官网已修改'] };
    if (refetch) {
      const d = await fetchSub(s);
      if (d.error) { await syncSubs(); return { ok: false, message: '已保存，但新地址下载失败：' + d.error }; }
    }
    return Object.assign(syncResult(await syncSubs(), '已保存'), { log: ['订阅', '「' + s.name + '」的设置已修改'] });
  },
  async 'sub-remove'(args, f) {
    const subs = loadSubs();
    const i = subs.findIndex(s => s.id === f.id);
    if (i < 0) fail('订阅不存在');
    const [s] = subs.splice(i, 1);
    saveSubs(subs);
    dropSubData(s.id);
    return Object.assign(syncResult(await syncSubs(), '已删除「' + s.name + '」'), { log: ['订阅', '删除「' + s.name + '」'] });
  },
  async 'sub-enable'(args, f) {
    const subs = loadSubs();
    const s = subs.find(x => x.id === f.id) || fail('订阅不存在');
    s.enabled = f.enabled !== false;
    saveSubs(subs);
    if (s.enabled && !subData(s.id).nodes) await fetchSub(s);
    const text = s.enabled ? '已启用「' + s.name + '」' : '已停用「' + s.name + '」';
    return Object.assign(syncResult(await syncSubs(), text), { log: ['订阅', text] });
  },
  async 'sub-hosts'(args, f) {
    const subs = loadSubs();
    const s = subs.find(x => x.id === f.id) || fail('订阅不存在');
    s.useHosts = f.enabled !== false;
    saveSubs(subs);
    const text = (s.useHosts ? '已开启' : '已关闭') + '「' + s.name + '」的专用解析';
    return Object.assign(syncResult(await syncProxy(), text), { log: ['订阅', text] });
  },
  async 'sub-update'(args, f) {
    const s = loadSubs().find(x => x.id === f.id) || fail('订阅不存在');
    const r = await refreshSubs(x => x.id === s.id);
    const err = subData(s.id).error;
    if (err && !r.error) return { ok: false, message: '「' + s.name + '」更新失败：' + err + '。已保留上次的节点' };
    return syncResult(r, '「' + s.name + '」已更新');
  },
  async 'sub-update-all'() {
    return syncResult(await refreshSubs(() => true), '全部订阅已更新');
  },
  async 'op-add'(args, f, ctx) {
    const rule = toRule(f);
    withOps(f.scope, ops => ops.concat(rule), ctx);
    return Object.assign(syncResult(await syncProxy(), '已添加规则'), { log: ['节点处理', scopeName(f.scope) + '：添加规则「' + ruleLabel(f.type) + '」'] });
  },
  async 'op-save'(args, f, ctx) {
    const rule = toRule(f);
    withOps(f.scope, ops => { const i = indexIn(ops, f.index, f.expect); return ops.map((o, k) => (k === i ? Object.assign(rule, { disabled: o.disabled }) : o)); }, ctx);
    return Object.assign(syncResult(await syncProxy(), '已保存规则'), { log: ['节点处理', scopeName(f.scope) + '：修改规则「' + ruleLabel(f.type) + '」'] });
  },
  async 'op-remove'(args, f) {
    let removed = null;
    withOps(f.scope, ops => { const i = indexIn(ops, f.index, f.expect); removed = ops[i]; return ops.filter((o, k) => k !== i); });
    return Object.assign(syncResult(await syncProxy(), '已删除规则'), { log: ['节点处理', scopeName(f.scope) + '：删除规则「' + ruleLabel(removed.type) + '」'] });
  },
  async 'op-enable'(args, f) {
    withOps(f.scope, ops => { const i = indexIn(ops, f.index, f.expect); return ops.map((o, k) => (k === i ? Object.assign({}, o, { disabled: f.enabled === false }) : o)); });
    return syncResult(await syncProxy(), f.enabled === false ? '已停用规则' : '已启用规则');
  },
  async 'op-move'(args, f) {
    withOps(f.scope, ops => {
      const i = indexIn(ops, f.index, f.expect), j = indexIn(ops, f.to);
      const out = ops.slice();
      out.splice(j, 0, out.splice(i, 1)[0]);
      return out;
    });
    return syncResult(await syncProxy(), '已调整顺序');
  },
  async 'token-rotate'(args) {
    rotateToken(args);
    return { ok: true, message: '已更换订阅地址，请在各客户端重新导入', log: ['安全', '更换了订阅地址（访问令牌）'] };
  },
  async secrets(args, f) {
    const st = loadSettings();
    st.exportSecrets = f.enabled === true;
    saveSettings(st);
    const x = await regenerate(args, 'manual', { full: true, manual: true });
    return { ok: !x.failed, message: (st.exportSecrets ? '已开启' : '已关闭') + '含私钥节点的导出' + regenNote(x) };
  },
  /** 订阅默认的自动更新：enabled 为是否开启，cron 为更新时间；只改动传入的一项。 */
  async 'auto-update-default'(args, f) {
    const st = loadSettings();
    if (f.enabled !== undefined) st.autoUpdateDefault = f.enabled === true;
    if (f.cron !== undefined) st.autoUpdateCron = readCron(f.cron);
    saveSettings(st);
    const text = st.autoUpdateDefault ? '订阅默认自动更新：' + cronText(st.autoUpdateCron) : '已关闭订阅默认自动更新';
    return Object.assign(syncResult({ scheduleError: await syncSchedules() }, text), { log: ['订阅', text] });
  },
  async 'totp-begin'(args) {
    const st = loadSettings();
    if (st.totpSecret) fail('两步验证已开启');
    st.totpPending = { secret: base32Encode(randomBytes(20, args.admin)), at: now() };
    saveSettings(st);
    return { ok: true, message: '请扫描二维码', data: { secret: st.totpPending.secret, uri: otpauthUri(st.totpPending.secret, args.host || 'Aether') } };
  },
  async 'totp-confirm'(args, f, ctx) {
    const st = loadSettings();
    const p = st.totpPending;
    if (!p || now() - p.at > TOTP_SETUP_TTL) {
      delete st.totpPending;
      saveSettings(st);
      fail('设置已超过 10 分钟，请重新开始');
    }
    const step = verifyTotp(p.secret, str(f.code), now());
    if (step === null) fail('验证码不正确，请确认设备时间准确后重试');
    st.totpSecret = p.secret;
    st.totpLastStep = step;
    delete st.totpPending;
    saveSettings(st);
    if (ctx.session) rebindSession(ctx.session.id, args);
    return { ok: true, message: '已开启两步验证，其他已登录的会话需要重新登录', log: ['安全', '开启两步验证'] };
  },
  async 'totp-disable'(args, f, ctx) {
    const st = loadSettings();
    if (!st.totpSecret) fail('两步验证未开启');
    if (verifyTotp(st.totpSecret, str(f.code), now(), st.totpLastStep == null ? -1 : st.totpLastStep) === null) fail('验证码不正确');
    delete st.totpSecret;
    delete st.totpLastStep;
    saveSettings(st);
    if (ctx.session) rebindSession(ctx.session.id, args);
    return { ok: true, message: '已关闭两步验证', log: ['安全', '关闭两步验证'] };
  },
  async 'session-revoke'(args, f, ctx) {
    destroySession(str(f.id));
    return { ok: true, message: ctx.session && ctx.session.id === f.id ? '已注销当前会话' : '已注销会话', data: { self: !!(ctx.session && ctx.session.id === f.id) } };
  },
  async 'session-revoke-all'(args, f, ctx) {
    destroyAllSessions();
    return { ok: true, message: '已注销所有会话', data: { self: ctx.mode === 'public' }, log: ['安全', '注销所有登录会话'] };
  },
  async 'public-admin'(args, f, ctx) {
    const st = loadSettings();
    const on = f.enabled === true;
    if (on && !args.host) fail('请先在模块参数中填写 host（订阅域名）');
    st.publicAdmin = Object.assign({}, st.publicAdmin, { enabled: on });
    if (on && !st.publicAdmin.slug) st.publicAdmin.slug = newPublicSlug(args.admin);
    saveSettings(st);
    if (!on) destroyAllSessions();
    return { ok: true, message: on ? '已开启公网管理入口' : '已关闭公网管理入口', data: { self: !on && ctx.mode === 'public' }, log: ['安全', on ? '开启公网管理入口' : '关闭公网管理入口'] };
  },
  /** 自定义公网入口路径：path 可以是标识本身，也可以是 /aether/<标识>/ 形式。 */
  async 'public-path'(args, f, ctx) {
    const st = loadSettings();
    if (!st.publicAdmin || !st.publicAdmin.enabled) fail('公网管理入口未开启');
    const slug = str(f.path).replace(/^\/?aether\//, '').replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(slug)) fail('路径需为 4–64 位字母、数字、- 或 _，且以字母或数字开头');
    if (slug === st.token || slug === args.admin) fail('这个路径不能使用，请换一个');
    if (slug === st.publicAdmin.slug) return { ok: true, message: '入口地址没有变化' };
    st.publicAdmin.slug = slug;
    saveSettings(st);
    return { ok: true, message: '已更换公网入口地址，旧地址立即失效', data: { path: '/aether/' + slug + '/', self: ctx.mode === 'public' }, log: ['安全', '更换了公网管理入口地址'] };
  },
  async 'public-rotate'(args, f, ctx) {
    const st = loadSettings();
    if (!st.publicAdmin || !st.publicAdmin.enabled) fail('公网管理入口未开启');
    st.publicAdmin.slug = newPublicSlug(args.admin + st.publicAdmin.slug);
    saveSettings(st);
    return { ok: true, message: '已更换公网入口地址，旧地址立即失效', data: { path: '/aether/' + st.publicAdmin.slug + '/', self: ctx.mode === 'public' }, log: ['安全', '更换了公网管理入口地址'] };
  },
  async regen(args) {
    const x = await regenerate(args, 'manual', { full: true, manual: true });
    if (x.busy) return { ok: x.queued, message: x.queued ? '已有生成任务在执行，结束后会自动再生成一次' : '订阅请求触发的生成正在执行，请稍后再试' };
    return { ok: !x.failed, message: x.failed ? '未通过校验，未发布' : '已重新生成' };
  },
  async refresh(args) {
    await refreshExternal();
    const x = await regenerate(args, 'manual', { full: true, manual: true, forceExternal: true, forceRulesets: true });
    return { ok: !x.failed, message: '已更新外部策略组' + regenNote(x) };
  },
  async force() {
    const r = await forcePublish();
    if (r === 'busy') return { ok: false, message: '正在生成，请稍后再试' };
    return r ? { ok: true, message: '已强制发布' } : { ok: false, message: '没有待发布的版本' };
  },
  async rollback() {
    const r = await rollback();
    if (r === 'busy') return { ok: false, message: '正在生成，请稍后再试' };
    if (r && r.error) return { ok: false, message: r.error };
    return r ? { ok: true, message: '已回滚到上一版本，配置有变化或手动生成之前会保持这个版本' } : { ok: false, message: '没有可回滚的版本' };
  },
};

/** 重新生成结果的补充说明：正在生成时已排队（见 regenerate 的 queued），未通过校验时说明未发布。 */
function regenNote(x) {
  if (x.busy) return x.queued ? '，正在进行的生成结束后会按新设置再生成一次' : '，订阅请求触发的生成正在执行，请稍后在「发布」页重新生成使新设置生效';
  if (x.failed) return '，但重新生成未通过校验';
  return '';
}

export async function adminAction(args, f, ctx = {}) {
  const fn = f && hasOwn(ACTIONS, f.do) ? ACTIONS[f.do] : null;
  if (!fn) return { ok: false, message: '未知操作' };
  try {
    const r = await fn(args, f, ctx);
    if (r.log) {
      if (r.ok || (r.data && r.data.id)) logEvent('info', r.log[0], r.log[1]);
      delete r.log;
    }
    return r;
  } catch (e) {
    if (e instanceof InputError) return { ok: false, message: e.message };
    console.log('Aether 操作 ' + f.do + ' 出错：' + ((e && e.stack) || e));
    return { ok: false, message: '操作失败：' + String((e && e.message) || e) };
  }
}
