/**
 * 订阅应答（/aether/<令牌>/<文件>），以及与管理页应答共用的工具：URL 解析、输出应答、请求来源与失败计数。
 * 按主机与路径分派请求在 main.js 中进行。
 */
import { K, ADMIN_HOST, bumpStamp, ctEq, freshStamps, hdr, now, sread, swrite } from '../runtime/env.js';
import { readSettings } from '../runtime/settings.js';
import { TARGETS, targetByFile } from '../targets/registry.js';
import { hash } from '../util/text.js';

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

/** 订阅应答。regenerate 用于尚无可用版本时先生成一次。 */
export async function serveSub(args, req, u, regenerate) {
  const h = req.headers || {};
  const method = String(req.method || 'GET').toUpperCase();
  const ip = clientIp(h);
  if (isBlocked(ip)) return respond(429, 'Too Many Requests', { 'Content-Type': 'text/plain', 'Retry-After': String(FAIL_WINDOW) });
  const m = /^\/aether\/([^/]+)\/([^/]+)$/.exec(u.path);
  const settings = readSettings();
  const target = m && targetByFile(m[2]);
  if (!m || !target || !settings.token || !ctEq(m[1], settings.token)) { recordFail(ip); return respond(404, 'Not Found', { 'Content-Type': 'text/plain' }); }
  if (method !== 'GET' && method !== 'HEAD') return respond(405, 'Method Not Allowed', { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
  let cur = sread(K.cur);
  if (!cur) { await regenerate(args, 'first-request', {}); cur = sread(K.cur); }
  if (!cur) return respond(503, '配置尚未生成，请稍后重试', { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' });
  const body = target.body(cur, { url: subBase(args, settings.token) + target.file });
  // 正文完全由发布内容（cur.hash）、目标类型与订阅地址决定
  const etag = '"' + hash(cur.hash + '|' + target.id + '|' + subBase(args, settings.token)) + '"';
  const headers = Object.assign({
    'Content-Type': target.contentType,
    'Content-Disposition': "attachment; filename*=UTF-8''" + target.file,
    ETag: etag,
  }, target.headers || {});
  if (cur.userinfo) headers['subscription-userinfo'] = cur.userinfo;
  const pulls = sread(K.pulls) || {};
  pulls[target.id] = { at: now(), ip, ua: String(hdr(h, 'user-agent') || '').slice(0, 120) };
  swrite(K.pulls, pulls);
  if (String(hdr(h, 'if-none-match') || '') === etag) return respond(304, '', headers);
  return respond(200, method === 'HEAD' ? '' : body, headers);
}

export { TARGETS, ADMIN_HOST };
