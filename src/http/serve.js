/**
 * 订阅域名上的两类应答：订阅文件 /aether/<令牌>/<客户端>/<文件>（路径见注册表的 file），与由 Aether 转换后提供的规则集
 * /aether/<令牌>/rules/<格式>/<标识>[/<策略>].list；以及与管理页应答共用的工具：URL 解析、输出应答、请求来源与失败计数。
 * 按主机与路径分派请求在 main.js 中进行。
 */
import { K, bumpStamp, ctEq, freshStamps, hdr, now, sread, swrite } from '../runtime/env.js';
import { readSettings } from '../runtime/settings.js';
import { bodyOf, targetByFile } from '../targets/registry.js';
import { AETHER, parseRulesetId } from '../targets/common.js';
import { RULESET_PATH, convertRuleset } from '../targets/rules.js';
import { LAN_RULESET } from '../surge/parse.js';
import { decodeBase64 } from '../util/base64.js';
import { hash } from '../util/text.js';
import { VERSION } from '../version.js';

export function parseUrl(u) {
  const m = /^(\w+):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?/.exec(String(u || ''));
  const q = {};
  if (m && m[4]) m[4].slice(1).split('&').forEach(kv => {
    const i = kv.indexOf('=');
    const k = i < 0 ? kv : kv.slice(0, i);
    let v = i < 0 ? '' : kv.slice(i + 1);
    try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { /* 保留原文 */ }
    if (k) q[k] = v;
  });
  return { host: m ? m[2] : '', path: (m && m[3]) || '/', query: q };
}

export function respond(status, body, headers) {
  $done({ response: { status, headers: Object.assign({ 'Cache-Control': 'no-store' }, headers || {}), body: body == null ? '' : body } });
}

/** 订阅域名对外的源（https://域名[:端口]），未设置订阅域名时为空。 */
export function publicOrigin(args) {
  return args.host ? 'https://' + args.host + (args.port === 443 ? '' : ':' + args.port) : '';
}

/** 订阅地址的公共部分（含令牌）。 */
export function subBase(args, token) { return publicOrigin(args) + '/aether/' + token + '/'; }


/**
 * 请求来源，用于限速与锁定。取反向代理传来的 X-Real-IP（其次 X-Forwarded-For 的第一项）；
 * 只接受形如 IP 地址的值，其他内容一律归为 invalid，不会被当作对象的特殊键（如 __proto__）。
 * 这些请求头可由客户端伪造，只有反向代理用真实来源覆盖它们时（如 nginx 的 proxy_set_header X-Real-IP $remote_addr）计数才可靠。
 */
export function clientIp(h) {
  const v = String(hdr(h, 'x-real-ip') || String(hdr(h, 'x-forwarded-for') || '').split(',')[0] || '').trim();
  if (!v) return 'local';
  return /^[0-9A-Fa-f.:]{2,45}$/.test(v) ? v : 'invalid';
}

/** 请求是否经过反向代理转发（带有转发相关的请求头）。 */
export function viaProxy(h) {
  return ['x-real-ip', 'x-forwarded-for', 'forwarded', 'x-forwarded-host', 'x-forwarded-proto'].some(k => hdr(h, k) != null);
}

const FAIL_LIMIT = 20;
/** 失败计数的窗口（秒），同时用作 429 应答的 Retry-After。 */
export const FAIL_WINDOW = 900;

/** 各来源的失败次数：窗口内的计数，最多记 200 个来源。 */
const fails = () => freshStamps(sread(K.fails), FAIL_WINDOW, 200);

export function isBlocked(ip) {
  const x = fails()[ip];
  return !!x && x.n >= FAIL_LIMIT;
}

export function recordFail(ip) {
  const f = fails();
  bumpStamp(f, ip);
  swrite(K.fails, f);
}


/**
 * 由 Aether 转换后提供的规则集：远程规则集读取采集时保存的缓存并按客户端转换；内联规则集、LAN 与规则段取自发布内容。
 * 只应答当前发布版本中引用到的标识。返回 {status, body, etag} 或 null（不存在）。
 */
function rulesetBody(rs, m) {
  const [, fmt, id, pol64] = m;
  const ref = parseRulesetId(id);
  if (!ref || !rs.allow.includes(id)) return null;
  if (ref.kind === 'segment') {
    const text = rs.segs[id];
    return text == null ? null : { status: 200, body: text, etag: hash(id) };
  }
  let src;
  if (ref.kind === 'lan') src = { text: LAN_RULESET, domainSet: false };
  else if (ref.kind === 'inline') src = { text: rs.inline[id], domainSet: false };
  else {
    const c = sread(K.cache + ref.hash);
    if (!c || c.text == null) return { status: 503, body: '规则集内容暂不可用', etag: '' };
    src = { text: c.text, domainSet: ref.domainSet };
  }
  if (src.text == null) return null;
  const policy = pol64 ? decodeBase64(pol64) : '';
  if (fmt === 'quantumult-x' && !policy) return null;
  const resolve = url => { const c = sread(K.cache + hash(url)); return c && c.text != null ? c.text : null; };
  const conv = convertRuleset(fmt, src, { policy, resolve });
  const body = conv.lines.join('\n') + '\n';
  return { status: 200, body, etag: hash(body) };
}

/**
 * 订阅应答。regenerate 用于按需生成（都只生成一轮，见 regenerate 的 onRequest）：尚未发布过时先生成一次；发布内容由其他版本的 Aether 生成时（脚本自动更新后），
 * 结构可能不同，先按当前版本完整重新生成再应答；未能发布时返回 503，客户端稍后重试。
 * 未能发布包括：其他任务持有锁、未通过校验、出错，以及当前版本在同样的配置上已经失败过（这时跳过生成，等配置变化或定时任务、事件重试）。
 * 令牌错误时只有路径不是订阅文件或规则集地址的请求计入失败次数：更换令牌后，已导入旧地址的客户端会集中请求大量旧规则集地址，
 * 计入会让这些设备所在的来源被限速，连新地址也无法拉取。
 */
export async function serveSub(args, req, u, regenerate) {
  const h = req.headers || {};
  const method = String(req.method || 'GET').toUpperCase();
  const ip = clientIp(h);
  if (isBlocked(ip)) return respond(429, 'Too Many Requests', { 'Content-Type': 'text/plain', 'Retry-After': String(FAIL_WINDOW) });
  const m = /^\/aether\/([^/]+)\/(.+)$/.exec(u.path);
  const settings = readSettings();
  const rm = m && RULESET_PATH.exec(m[2]);
  const target = m && !rm && targetByFile(m[2]);
  const known = !!(target || rm);
  if (!known || !settings.token || !ctEq(m[1], settings.token)) {
    if (!known) recordFail(ip);
    return respond(404, 'Not Found', { 'Content-Type': 'text/plain' });
  }
  if (method !== 'GET' && method !== 'HEAD') return respond(405, 'Method Not Allowed', { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
  const base = subBase(args, settings.token);
  let cur = sread(K.cur);
  if (cur && cur.version !== VERSION) {
    try { await regenerate(args, 'version-changed', { full: true, onRequest: true }); } catch (e) { console.log('Aether 重新生成出错：' + ((e && e.stack) || e)); }
    cur = sread(K.cur);
    if (!cur || cur.version !== VERSION) return respond(503, '正在更新，请稍后重试', { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' });
  }
  if (rm) {
    const r = cur && rulesetBody(cur.rs, rm);
    if (!r) return respond(404, 'Not Found', { 'Content-Type': 'text/plain' });
    const headers = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (r.status !== 200) return respond(r.status, r.body, Object.assign(headers, { 'Retry-After': '3600' }));
    headers.ETag = '"' + r.etag + '"';
    if (String(hdr(h, 'if-none-match') || '') === headers.ETag) return respond(304, '', headers);
    return respond(200, method === 'HEAD' ? '' : r.body, headers);
  }
  if (!cur) { await regenerate(args, 'first-request', { onRequest: true }); cur = sread(K.cur); }
  if (!cur) return respond(503, '配置尚未生成，请稍后重试', { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' });
  const body = bodyOf(target.id, cur, { url: base + target.file }).split(AETHER).join(base);
  // 正文完全由发布内容（cur.hash）、目标类型与订阅地址决定
  const etag = '"' + hash(cur.hash + '|' + target.id + '|' + base) + '"';
  const name = target.file.split('/').pop();
  const headers = Object.assign({
    'Content-Type': target.contentType,
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
    ETag: etag,
  }, target.headers || {});
  if (cur.userinfo) headers['subscription-userinfo'] = cur.userinfo;
  const pulls = sread(K.pulls) || {};
  pulls[target.aux || target.id] = { at: now(), ip, ua: String(hdr(h, 'user-agent') || '').slice(0, 120) };
  swrite(K.pulls, pulls);
  if (String(hdr(h, 'if-none-match') || '') === etag) return respond(304, '', headers);
  return respond(200, method === 'HEAD' ? '' : body, headers);
}

