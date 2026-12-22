/**
 * 与管理页 JSON 接口通信。接口地址相对于页面所在的入口前缀（本机 /aether/<密钥>/，公网 /aether/<入口路径>/）。
 * 公网入口的写请求在 X-Aether-CSRF 请求头中携带会话的 CSRF 令牌；会话失效时跳转登录页。
 */
import { toast } from './toast.js';

const meta = name => (document.querySelector('meta[name="' + name + '"]') || {}).content || '';
export const MODE = meta('aether-mode') || 'local';
const CSRF = meta('aether-csrf');

let refetch = () => {};
/** 登记重新获取页面数据的函数（返回 Promise，全部到达后完成）：执行操作后，或离开页面较久再回来时调用。 */
export function onInvalidate(f) { refetch = f; }

/** 离开页面超过这个时长（毫秒）再回来时，重新获取数据：期间 Surge 可能已自动更新或有客户端拉取过。 */
const STALE_AFTER = 15000;
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > STALE_AFTER) refetch();
});

async function request(method, path, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && CSRF) headers['X-Aether-CSRF'] = CSRF;
  let res;
  try {
    res = await fetch('api/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
  } catch (e) {
    throw new Error('无法连接到 Surge，请确认 Surge 正在运行');
  }
  if (res.status === 401) {
    const d = await res.json().catch(() => ({}));
    location.href = d.login || 'login';
    throw new Error('登录已失效');
  }
  const data = await res.json().catch(() => null);
  if (res.status === 403) throw new Error((data && data.error) || '请求来源未通过校验，请刷新页面后重试');
  if (!res.ok) throw Object.assign(new Error((data && data.error) || '请求失败（HTTP ' + res.status + '）'), { status: res.status });
  return data;
}

export const get = path => request('GET', path);
export const post = (path, body) => request('POST', path, body || {});

/**
 * 执行一个管理操作并提示结果，之后刷新页面数据。opts：silent 为真时成功不提示；refresh 为 false 时不刷新，
 * 为 'wait' 时等新数据到达后才返回，用于紧接着的下一步操作依赖新数据的场合。
 * 返回接口结果 {ok, message, data}；网络错误时返回 {ok: false, message}。
 */
export async function act(name, params, opts = {}) {
  let r;
  try {
    r = await post('action', Object.assign({ do: name }, params || {}));
  } catch (e) {
    r = { ok: false, message: e.message };
  }
  if (!opts.silent || !r.ok) toast(r.message, r.ok ? 'ok' : 'bad');
  if (opts.refresh !== false) {
    const fresh = refetch();
    if (opts.refresh === 'wait') await fresh;
  }
  return r;
}

export async function logout() {
  try { const d = await post('logout'); location.href = d.login || 'login'; } catch (e) { toast(e.message, 'bad'); }
}
