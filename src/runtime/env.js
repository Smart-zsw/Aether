/**
 * 运行时环境：Surge 脚本接口的薄封装（存储、HTTP API、网络请求、通知、最近事件）与通用工具。
 * 其他模块通过这里访问存储、网络与通知等 Surge 接口，便于测试替换。
 */
import { sha256Hex } from '../util/sha256.js';

/** 持久化存储的键。 */
export const K = {
  cur: 'aether.current', prev: 'aether.previous', pending: 'aether.pending', state: 'aether.state', lock: 'aether.lock',
  pulls: 'aether.pulls', fails: 'aether.fails', cache: 'aether.cache.', subs: 'aether.subs', subData: 'aether.sub.',
  managed: 'aether.managed', subState: 'aether.substate', settings: 'aether.settings',
  sessions: 'aether.sessions', loginFails: 'aether.loginfails', events: 'aether.events',
  redo: 'aether.redo', managedNames: 'aether.managed.names', managedIndex: 'aether.managed.index', meta: 'aether.current.meta',
};

/** 订阅摘要的键：与完整的订阅数据分开存放，列表、总览只读这份。 */
export const subSummaryKey = id => K.subData + id + '.summary';

/** 管理页使用的虚拟主机名：只在本机 Surge 内可达。 */
export const ADMIN_HOST = 'aether.surge';

/** 可在测试中调整的运行参数。 */
export const cfg = { apiTimeoutMs: 30000 };

export const now = () => Math.floor(Date.now() / 1000);

/** 存储中的原始字符串 → 值；空值或无法解析时为 null。 */
export function parseJson(v) {
  if (v == null || v === '') return null;
  try { return JSON.parse(v); } catch (e) { return null; }
}

export function sread(k) { return parseJson($persistentStore.read(k)); }

/** 读取存储中的原始字符串（不解析）。 */
export function sraw(k) { return $persistentStore.read(k); }

/** 与已保存的内容不同时才写入（只序列化一次）；返回 null（未变化）或写入结果。 */
export function swriteIfChanged(k, v) {
  const s = JSON.stringify(v);
  return $persistentStore.read(k) === s ? null : $persistentStore.write(s, k);
}

export function swrite(k, v) { return $persistentStore.write(v == null ? null : JSON.stringify(v), k); }

/**
 * 带时间戳的计数表（订阅地址、本机管理入口与公网登录的失败次数）：{键: {n, t}}，键可以是任意字符串（如来源地址）。
 * freshStamps 丢掉超过 ttl 秒的条目、只保留最近的 max 条，返回不含原型的对象，__proto__ 之类的键也只是普通键；
 * bumpStamp 给一个键计数加一并记下时间。
 */
export function freshStamps(raw, ttl, max = Infinity) {
  const t = now();
  const keys = Object.keys(raw || {}).filter(k => raw[k] && t - raw[k].t < ttl).sort((a, b) => raw[b].t - raw[a].t).slice(0, max);
  const m = Object.create(null);
  for (const k of keys) m[k] = raw[k];
  return m;
}
export function bumpStamp(m, k) {
  const x = m[k] || { n: 0 };
  x.n++; x.t = now(); m[k] = x;
  return x;
}

/** 不区分大小写读取请求头（兼容 full-header-mode 的数组形式）。 */
export function hdr(h, name) {
  if (!h) return undefined;
  name = name.toLowerCase();
  if (Array.isArray(h)) { const x = h.find(e => String(e.field).toLowerCase() === name); return x ? x.value : undefined; }
  for (const k of Object.keys(h)) if (k.toLowerCase() === name) return h[k];
  return undefined;
}

/** 常数时间字符串比较，用于密钥校验。 */
export function ctEq(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return d === 0;
}

/** 调用 Surge 自身的 HTTP API（免认证）。 */
export function api(method, path, body) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error('Surge HTTP API 请求超时：' + path)); } }, cfg.apiTimeoutMs);
    $httpAPI(method, path, body == null ? null : body, r => {
      if (done) return;
      done = true;
      if (typeof clearTimeout === 'function') clearTimeout(t);
      resolve(r);
    });
  });
}

/** 当前 Surge 的版本信息。 */
export function surgeInfo() {
  const e = (typeof $environment !== 'undefined' && $environment) || {};
  return { version: e['surge-version'] || '', build: e['surge-build'] || '', system: e.system || '' };
}

export function surgeUA() {
  const i = surgeInfo();
  return (i.system === 'macOS' ? 'Surge Mac/' : 'Surge/') + i.build;
}

/** 版本号比较：a ≥ b 返回 true。 */
export function versionAtLeast(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return true;
}

/**
 * GET 请求。opt：{ua, policy, timeout（秒）}。
 * 返回 {ok, status, text, headers} 或 {ok: false, error}，不抛出。
 */
export function httpGet(url, opt = {}) {
  return new Promise(resolve => {
    const o = { url, timeout: opt.timeout || 30, headers: { 'User-Agent': opt.ua || surgeUA(), Accept: '*/*' } };
    if (opt.policy) o.policy = opt.policy;
    $httpClient.get(o, (err, resp, data) => {
      if (err) return resolve({ ok: false, error: String(err) });
      const st = resp && resp.status;
      if (!(st >= 200 && st < 300)) return resolve({ ok: false, status: st, error: '服务器返回 HTTP ' + st });
      resolve({ ok: true, status: st, text: data == null ? '' : String(data), headers: (resp && resp.headers) || {} });
    });
  });
}

/** 以不超过 n 的并发执行 fn。 */
export async function pool(items, n, fn) {
  let i = 0;
  const worker = async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } };
  const ws = [];
  for (let k = 0; k < Math.min(n, items.length); k++) ws.push(worker());
  await Promise.all(ws);
}

const EVENT_LIMIT = 200;

/**
 * 记录一条活动：保存最近 200 条供管理页查看，同时输出到脚本日志。
 * level 为 info、warn 或 error；toSurge 为真时同时写入 Surge 的「最近事件」（默认只写警告与错误）。
 */
export function logEvent(level, source, text, toSurge) {
  const list = sread(K.events) || [];
  list.push({ t: now(), level, source, text: String(text).slice(0, 300) });
  swrite(K.events, list.slice(-EVENT_LIMIT));
  if (toSurge == null ? level !== 'info' : toSurge) {
    try { if (typeof $surge !== 'undefined' && $surge && typeof $surge.logbook === 'function') $surge.logbook('Aether ' + source + '：' + text); } catch (e) { /* 最近事件不可用时忽略 */ }
  }
  console.log('[' + level + '] ' + source + '：' + text);
}

export function loadEvents() { return sread(K.events) || []; }

/** 发送通知；提供 url 时点击通知打开该地址。 */
export function notify(title, subtitle, body, url) {
  try { $notification.post(title, subtitle || '', body || '', url ? { action: 'open-url', url } : {}); } catch (e) { /* 通知不可用时忽略 */ }
}

/**
 * 随机字节。优先使用 crypto.getRandomValues；运行环境不提供时，
 * 以 SHA-256 从调用方给出的秘密（如管理密钥）与时间、计数等派生。
 */
export function randomBytes(n, secret = '') {
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') return Array.from(crypto.getRandomValues(new Uint8Array(n)));
  const bytes = [];
  let seed = secret + ':' + Date.now() + ':' + Math.random() + ':' + (typeof $script !== 'undefined' && $script ? $script.sessionID : '');
  while (bytes.length < n) {
    seed = sha256Hex(seed + ':' + bytes.length);
    for (let i = 0; i < seed.length && bytes.length < n; i += 2) bytes.push(parseInt(seed.slice(i, i + 2), 16));
  }
  return bytes;
}

/** 随机令牌（字母与数字，按拒绝采样保证均匀分布）。 */
export function randomToken(len = 32, secret = '') {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < len) {
    for (const b of randomBytes(len * 2, secret + out)) { if (b < 248) out += chars[b % 62]; if (out.length === len) break; }
  }
  return out;
}
