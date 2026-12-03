/**
 * 管理页 JSON 接口。path 为接口路径（不含 api/ 前缀），body 为已解析的 JSON。
 * 返回 {status, data}；data 会被序列化为响应正文。
 */
import { adminAction, checkScripts, opsOf } from './actions.js';
import { overviewView, subsView, subView, clientsView, publishView, settingsView, scopesView, previewView, eventsView, nodesView } from './views.js';

const notFound = { status: 404, data: { error: '接口不存在' } };

export async function handleApi(args, method, path, body, ctx) {
  if (method === 'GET' || method === 'HEAD') {
    let m;
    if (path === 'overview') return { status: 200, data: overviewView(args) };
    if (path === 'subs') return { status: 200, data: subsView() };
    if ((m = /^subs\/([A-Za-z0-9]+)$/.exec(path))) {
      const v = subView(m[1]);
      return v ? { status: 200, data: v } : { status: 404, data: { error: '订阅不存在' } };
    }
    if (path === 'clients') return { status: 200, data: clientsView(args) };
    if (path === 'publish') return { status: 200, data: publishView() };
    if (path === 'settings') return { status: 200, data: settingsView(args, ctx) };
    if (path === 'scopes') return { status: 200, data: scopesView() };
    if (path === 'events') return { status: 200, data: eventsView() };
    if (path === 'nodes') return { status: 200, data: nodesView() };
    return notFound;
  }
  if (method !== 'POST') return { status: 405, data: { error: '不支持的请求方法' } };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, data: { error: '请求内容不是有效的 JSON 对象' } };
  if (path === 'action') return { status: 200, data: await adminAction(args, body, ctx) };
  if (path === 'preview') {
    const ops = Array.isArray(body.ops) ? body.ops.filter(o => o && typeof o.type === 'string') : [];
    try { checkScripts(ctx, opsOf(String(body.scope || '')), ops); } catch (e) { return { status: 403, data: { error: e.message } }; }
    const v = previewView(String(body.scope || ''), ops);
    return v ? { status: 200, data: v } : { status: 404, data: { error: '范围不存在' } };
  }
  return notFound;
}
