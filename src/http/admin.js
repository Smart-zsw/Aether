/**
 * 管理页应答。两个入口提供同一个单页应用：
 *
 * - 本机入口：虚拟主机 aether.surge，路径前缀 /aether/<管理密钥>/，经这台 Mac 的 Surge 代理端口访问（能使用该代理端口的设备都能到达）。
 * - 公网入口：默认关闭，在设置中开启后位于订阅域名下的 /aether/<入口标识>/（开启时随机生成，可在设置中更换），
 *   经反向代理以 HTTPS 访问；使用管理密钥（及可选的两步验证码）登录，凭会话 Cookie 访问。
 *
 * 前缀之下的路径：
 *   （空）              页面外壳：引用带内容哈希的脚本与样式，<meta> 中带 CSRF 令牌
 *   assets/<文件>       脚本、样式与图标，长期缓存
 *   api/<接口>          JSON 接口；写操作只接受 Content-Type: application/json 的 POST，
 *                       并校验 Origin 与 Sec-Fetch-Site（浏览器提供时）；公网入口另需 X-Aether-CSRF 请求头
 *   login、api/logout   公网入口的登录与退出
 */
import WEB from 'aether:web';
import { ADMIN_HOST, ctEq, hdr, logEvent, notify } from '../runtime/env.js';
import { readSettings } from '../runtime/settings.js';
import { handleApi } from '../api/index.js';
import { parseForm } from '../util/form.js';
import { LOCK_WINDOW, attemptLogin, cookieValue, currentSession, destroySession, sessionCookie } from '../auth/session.js';
import { esc, loginPage, viewport } from './login.js';
import { VERSION } from '../version.js';
import { FAIL_WINDOW, clientIp, isBlocked, publicOrigin, recordFail, respond, viaProxy } from './serve.js';


const ASSETS = {
  ['app.' + WEB.hash + '.js']: { type: 'text/javascript; charset=utf-8', body: WEB.js },
  ['app.' + WEB.hash + '.css']: { type: 'text/css; charset=utf-8', body: WEB.css },
  ['icon.' + WEB.hash + '.svg']: { type: 'image/svg+xml', body: WEB.icon },
};
const CSS = 'assets/app.' + WEB.hash + '.css';
const JS = 'assets/app.' + WEB.hash + '.js';
const ICON = 'assets/icon.' + WEB.hash + '.svg';

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** 管理页的安全响应头；secure 为真时（经 HTTPS 访问的公网入口）加 HSTS。 */
function securityHeaders(secure, type) {
  const h = {
    'Content-Type': type || 'text/html; charset=utf-8',
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  };
  if (secure) h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}

const FORBIDDEN = '请求来源校验未通过。请返回管理页刷新后重试。';

/**
 * 公网入口来源校验未通过时的说明。浏览器的 Origin 与模块参数 host 为同一域名、只是协议或端口不同时（反向代理换了端口最常见），
 * 指出应在模块参数中改成的端口；其他情况为通用说明。
 */
function originHint(req, args) {
  const o = /^(https?):\/\/([^/:]+)(?::(\d+))?$/i.exec(String(hdr(req.headers, 'origin') || ''));
  if (!o || !args.host || o[2].toLowerCase() !== args.host.toLowerCase()) return FORBIDDEN;
  if (o[1].toLowerCase() !== 'https') return '公网入口只能通过 https 访问，请改用 https:// 打开管理页。';
  const port = o[3] ? parseInt(o[3], 10) : 443;
  if (port === args.port) return FORBIDDEN;
  return '当前通过端口 ' + port + ' 访问，而 Surge 模块参数 port 为 ' + args.port + '。请在 Surge 的「模块」中把 Aether 的 port 改为 ' + port + '，订阅地址也会随之更新。';
}

const text = (status, body, extra) => respond(status, body, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }, extra || {}));
const json = (status, data, secure) => respond(status, JSON.stringify(data), securityHeaders(secure, 'application/json; charset=utf-8'));
const methodOf = req => String(req.method || 'GET').toUpperCase();
const isJson = req => /^application\/json\s*(;|$)/i.test(String(hdr(req.headers, 'content-type') || ''));

function shell(req, entry) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' + viewport(hdr(req.headers, 'user-agent')) +
    '<meta name="color-scheme" content="light dark"><title>Aether</title>' +
    '<meta name="aether-mode" content="' + entry.mode + '"><meta name="aether-version" content="' + VERSION + '"><meta name="aether-csrf" content="' + esc(entry.session ? entry.session.csrf : '') + '">' +
    '<link rel="icon" href="' + ICON + '"><link rel="stylesheet" href="' + CSS + '"><script src="' + JS + '" defer></script></head>' +
    '<body><div id="app"></div><noscript><p class="noscript">管理页需要启用 JavaScript。</p></noscript></body></html>';
}

function serveAsset(req, name) {
  const a = ASSETS[name];
  if (!a) return text(404, 'Not Found');
  const etag = '"' + WEB.hash + '"';
  const headers = { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag, 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' };
  if (hdr(req.headers, 'if-none-match') === etag) return respond(304, '', headers);
  return respond(200, methodOf(req) === 'HEAD' ? '' : a.body, headers);
}

async function serveApi(args, req, path, entry) {
  const method = methodOf(req);
  let body = null;
  if (method === 'POST') {
    if (!isJson(req)) return json(415, { error: '请求须为 JSON' }, entry.secure);
    try { body = JSON.parse(String(req.body || '')); } catch (e) { return json(400, { error: '请求内容不是有效的 JSON' }, entry.secure); }
  }
  const r = await handleApi(args, method, path, body, { mode: entry.mode, session: entry.session });
  return json(r.status, r.data, entry.secure);
}

/**
 * 本机入口（虚拟主机 aether.surge）。Surge 不向脚本提供请求来源，无法区分本机与经代理端口访问的其他设备，所以：
 * 带反向代理转发头的请求一律不接受（经公网反代伪造 Host 进来的请求会带这些头）；
 * 写操作必须带同源的 Origin；路径中的密钥错误计入失败次数，过多时暂时拒绝。
 */
export async function serveAdmin(args, req, u) {
  if (viaProxy(req.headers)) return text(404, 'Not Found');
  const ip = 'admin:' + clientIp(req.headers);
  if (isBlocked(ip)) return text(429, 'Too Many Requests', { 'Retry-After': String(FAIL_WINDOW) });
  const m = /^\/aether\/([^/]+)(\/.*)?$/.exec(u.path);
  if (!args.admin || !m || !ctEq(m[1], args.admin)) { if (m) recordFail(ip); return text(404, 'Not Found'); }
  if (!m[2]) return respond(301, '', { Location: '/aether/' + m[1] + '/' });
  const rest = m[2].slice(1);
  const method = methodOf(req);
  const entry = { mode: 'local', session: null, secure: false };
  if (rest.startsWith('assets/')) return serveAsset(req, rest.slice(7));
  if (rest.startsWith('api/')) {
    if (method === 'POST' && !sameOrigin(req, 'http://' + ADMIN_HOST)) return text(403, FORBIDDEN);
    return serveApi(args, req, rest.slice(4), entry);
  }
  if (rest !== '') return text(404, 'Not Found');
  if (method !== 'GET' && method !== 'HEAD') return text(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
  return respond(200, method === 'HEAD' ? '' : shell(req, entry), securityHeaders(false));
}

/** 跨站请求检查：Origin 必须是入口自身（expected）；浏览器提供 Sec-Fetch-Site 时必须为 same-origin。 */
function sameOrigin(req, expected) {
  const origin = String(hdr(req.headers, 'origin') || '');
  const site = String(hdr(req.headers, 'sec-fetch-site') || '');
  return origin === expected && (!site || site === 'same-origin');
}

function loginResponse(req, status, error, extra) {
  const body = loginPage({ ua: hdr(req.headers, 'user-agent'), cssHref: CSS, iconHref: ICON, error, needCode: !!readSettings().totpSecret });
  return respond(status, body, Object.assign(securityHeaders(true), extra || {}));
}

/** 公网入口。base 为入口路径前缀（/aether/<入口标识>/）。 */
export async function serveManage(args, req, u, base) {
  if (!args.admin || !args.host) return text(404, 'Not Found');
  if (u.path === base.slice(0, -1)) return respond(301, '', { Location: base });
  const rest = u.path.slice(base.length);
  const method = methodOf(req);
  if (rest.startsWith('assets/')) return serveAsset(req, rest.slice(7));

  const ip = clientIp(req.headers);
  const ua = String(hdr(req.headers, 'user-agent') || '').slice(0, 160);
  const session = currentSession(req, args);
  const entry = { mode: 'public', session, secure: true };

  if (rest === 'login') {
    if (method === 'POST') {
      if (!sameOrigin(req, publicOrigin(args))) return loginResponse(req, 403, originHint(req, args));
      const r = attemptLogin(args, parseForm(req.body), ip, ua);
      if (r.token) {
        if (session) destroySession(session.id);
        notify('Aether 管理页登录', ip, ua);
        logEvent('info', '安全', '公网入口登录：' + ip, true);
        return respond(303, '', { Location: base, 'Set-Cookie': sessionCookie(r.token) });
      }
      if (r.lockEvent) {
        const text = r.lockEvent === 'global' ? '失败次数过多，已暂停所有登录 15 分钟' : '来源 ' + ip + ' 已锁定 15 分钟';
        notify('Aether 登录已锁定', text, ua);
        logEvent('error', '安全', '登录' + text);
      } else if (!r.locked) logEvent('warn', '安全', '公网入口登录失败：' + ip);
      return loginResponse(req, r.locked ? 429 : 401, r.error, r.locked ? { 'Retry-After': String(LOCK_WINDOW) } : null);
    }
    if (method !== 'GET' && method !== 'HEAD') return text(405, 'Method Not Allowed', { Allow: 'GET, HEAD, POST' });
    if (session) return respond(303, '', { Location: base });
    return loginResponse(req, 200, '');
  }

  const clear = cookieValue(req) && !session ? { 'Set-Cookie': sessionCookie('') } : {};
  if (rest.startsWith('api/')) {
    if (!session) return respond(401, JSON.stringify({ error: '登录已失效', login: base + 'login' }), Object.assign(securityHeaders(true, 'application/json; charset=utf-8'), clear));
    if (method === 'POST' && !sameOrigin(req, publicOrigin(args))) return json(403, { error: originHint(req, args) }, true);
    if (method === 'POST' && !ctEq(String(hdr(req.headers, 'x-aether-csrf') || ''), session.csrf)) return json(403, { error: FORBIDDEN }, true);
    if (rest === 'api/logout' && method === 'POST') {
      destroySession(session.id);
      return respond(200, JSON.stringify({ ok: true, login: base + 'login' }), Object.assign(securityHeaders(true, 'application/json; charset=utf-8'), { 'Set-Cookie': sessionCookie('') }));
    }
    return serveApi(args, req, rest.slice(4), entry);
  }

  if (rest !== '') return text(404, 'Not Found');
  if (method !== 'GET' && method !== 'HEAD') return text(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
  if (!session) return respond(303, '', Object.assign({ Location: base + 'login' }, clear));
  return respond(200, method === 'HEAD' ? '' : shell(req, entry), securityHeaders(true));
}
