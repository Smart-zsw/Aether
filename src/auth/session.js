/**
 * 公网管理入口的登录与会话。
 *
 * - 凭据：模块参数中的管理密钥；开启两步验证后还需 TOTP 验证码（同一时间步只能使用一次）。
 * - 会话：256 位随机令牌放在 Cookie（__Host- 前缀、Secure、HttpOnly、SameSite=Strict）中，
 *   服务端只保存令牌的 SHA-256 摘要；空闲 2 小时或累计 12 小时后失效；最多保留 10 个会话。
 * - 会话与凭据绑定：管理密钥变化、开启或关闭两步验证后，此前建立的会话全部失效；
 *   在管理页开关两步验证时，执行该操作的会话会重新绑定，继续有效。
 * - CSRF：每个会话一个随机令牌，写接口须在 X-Aether-CSRF 请求头中携带。
 * - 防暴力破解：同一来源 15 分钟内失败 5 次锁定 15 分钟；所有来源 15 分钟内累计失败 20 次，暂停全部登录 15 分钟。
 */
import { K, bumpStamp, ctEq, freshStamps, hdr, now, randomToken, sread, swrite } from '../runtime/env.js';
import { loadSettings, readSettings, saveSettings } from '../runtime/settings.js';
import { sha256Hex } from '../util/sha256.js';
import { hasOwn } from '../util/text.js';
import { verifyTotp } from './otp.js';

export const COOKIE = '__Host-aether';
/** 登录锁定的时长（秒），同时用作 429 应答的 Retry-After。 */
export const LOCK_WINDOW = 900;
export const IDLE_TTL = 2 * 3600;
export const ABS_TTL = 12 * 3600;
const MAX_SESSIONS = 10;
const WINDOW = LOCK_WINDOW, IP_LIMIT = 5, GLOBAL_LIMIT = 20;
const SESSIONS = K.sessions;
const LOGIN_FAILS = K.loginFails;

function load() {
  const all = sread(SESSIONS) || {};
  const t = now();
  for (const k of Object.keys(all)) if (t - all[k].lastSeen > IDLE_TTL || t - all[k].created > ABS_TTL) delete all[k];
  return all;
}

export function cookieValue(req) {
  const raw = String(hdr(req.headers, 'cookie') || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}

/** 当前凭据（管理密钥与两步验证密钥）的指纹，记在会话里；凭据变化后旧会话不再有效。 */
function credBind(args) {
  return sha256Hex('aether-session|' + (args.admin || '') + '|' + (readSettings().totpSecret || '')).slice(0, 32);
}

/** 活动时间的刷新间隔：页面一次会并发多个请求，不必每个都整块重写会话记录。 */
const TOUCH_EVERY = 60;

/** 读取请求携带的有效会话（并刷新活动时间）；无效时返回 null。 */
export function currentSession(req, args) {
  const token = cookieValue(req);
  if (!/^[A-Za-z0-9]{43}$/.test(token)) return null;
  const all = load();
  const id = sha256Hex(token);
  const s = hasOwn(all, id) ? all[id] : null;
  if (!s || s.bind !== credBind(args)) { delete all[id]; swrite(SESSIONS, all); return null; }
  if (now() - s.lastSeen >= TOUCH_EVERY) { s.lastSeen = now(); swrite(SESSIONS, all); }
  return Object.assign({ id }, s);
}

function createSession(ip, ua, args) {
  const all = load();
  const ids = Object.keys(all).sort((a, b) => all[a].lastSeen - all[b].lastSeen);
  while (ids.length >= MAX_SESSIONS) delete all[ids.shift()];
  const token = randomToken(43, args.admin);
  const t = now();
  all[sha256Hex(token)] = { created: t, lastSeen: t, ip, ua, csrf: randomToken(32, args.admin + token), bind: credBind(args) };
  swrite(SESSIONS, all);
  return token;
}

/** 凭据变化后让执行该操作的会话继续有效（其余会话随之失效）。 */
export function rebindSession(id, args) {
  const all = load();
  if (!hasOwn(all, id)) return;
  all[id].bind = credBind(args);
  for (const k of Object.keys(all)) if (k !== id && all[k].bind !== all[id].bind) delete all[k];
  swrite(SESSIONS, all);
}

export function destroySession(id) {
  const all = load();
  delete all[id];
  swrite(SESSIONS, all);
}

export function destroyAllSessions() { swrite(SESSIONS, {}); }

export function listSessions() {
  const all = load();
  return Object.keys(all).map(id => ({ id, created: all[id].created, lastSeen: all[id].lastSeen, ip: all[id].ip, ua: all[id].ua }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

/** 写入会话 Cookie；token 为空时清除。 */
export function sessionCookie(token) {
  return token
    ? COOKIE + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + ABS_TTL
    : COOKIE + '=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
}

/** 登录失败记录：各来源窗口内的失败次数（最多 200 个来源），以及所有来源的失败时间。 */
function failState() {
  const f = sread(LOGIN_FAILS) || {};
  const t = now();
  return { ips: freshStamps(f.ips, WINDOW, 200), global: (f.global || []).filter(x => t - x < WINDOW) };
}

/** 当前是否禁止该来源登录。返回剩余锁定秒数，未锁定为 0。 */
export function loginLocked(ip) {
  const f = failState();
  const t = now();
  if (f.global.length >= GLOBAL_LIMIT) return WINDOW - (t - f.global[0]);
  const x = f.ips[ip];
  return x && x.n >= IP_LIMIT ? WINDOW - (t - x.t) : 0;
}

function recordFailure(ip) {
  const f = failState();
  const x = bumpStamp(f.ips, ip);
  f.global.push(x.t);
  swrite(LOGIN_FAILS, f);
  return { ipLocked: x.n >= IP_LIMIT, globalLocked: f.global.length >= GLOBAL_LIMIT };
}

/**
 * 校验登录。form = {password, code}。
 * 返回 {token} 或 {error, locked, lockEvent}（lockEvent 表示本次失败触发了锁定，用于通知）。
 */
export function attemptLogin(args, form, ip, ua) {
  const wait = loginLocked(ip);
  if (wait > 0) return { error: '尝试次数过多，请 ' + Math.ceil(wait / 60) + ' 分钟后再试', locked: true };
  const settings = loadSettings();
  const passOk = !!args.admin && ctEq(String(form.password || ''), args.admin);
  let step = null;
  if (settings.totpSecret) step = verifyTotp(settings.totpSecret, String(form.code || '').trim(), now(), settings.totpLastStep == null ? -1 : settings.totpLastStep);
  if (!passOk || (settings.totpSecret && step === null)) {
    const r = recordFailure(ip);
    return { error: settings.totpSecret ? '密钥或验证码错误' : '密钥错误', lockEvent: r.globalLocked ? 'global' : r.ipLocked ? 'ip' : null };
  }
  if (step !== null) { settings.totpLastStep = step; saveSettings(settings); }
  const f = failState();
  delete f.ips[ip];
  swrite(LOGIN_FAILS, f);
  return { token: createSession(ip, ua, args) };
}
