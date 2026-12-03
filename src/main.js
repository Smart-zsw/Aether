/**
 * 入口：按脚本类型分派。
 *   http-request：订阅与管理页（本机入口与公网入口）的应答
 *   cron（每天 1:00）：更新开启自动更新的订阅，然后重新导出
 *   event：engine-started 时补更其中已到期的订阅；engine-started 与 profile-reloaded 都按需重新导出
 */
import { ADMIN_HOST, K, hdr, notify, randomToken, sread, swrite } from './runtime/env.js';
import { parseArgs } from './runtime/args.js';
import { ensureToken, publicAdminPath } from './runtime/settings.js';
import { regenerate } from './export/publish.js';
import { refreshSubs, isAutoUpdate, isDue, initDefaults } from './subscriptions/index.js';
import { parseUrl, respond, serveSub } from './http/serve.js';
import { serveAdmin, serveManage } from './http/admin.js';
import * as testing from './testing.js';

function serve(args) {
  const req = $request;
  const u = parseUrl(req.url);
  const host = String(hdr(req.headers, 'host') || u.host).toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (args.host && host === args.host) {
    const base = publicAdminPath();
    if (base && (u.path === base.slice(0, -1) || u.path.startsWith(base))) return serveManage(args, req, u, base);
    return serveSub(args, req, u, regenerate);
  }
  if (host === ADMIN_HOST) return serveAdmin(args, req, u);
  $done({});
  return Promise.resolve();
}

/**
 * 管理密钥（模块参数 admin_key）未设置或格式无效时发送一次通知，附一个随机生成的密钥供直接使用；
 * 状态变化前不重复提醒，设置正确后清除记录。
 */
function remindAdminKey(args) {
  const st = sread(K.state) || {};
  const issue = args.admin ? '' : args.badAdmin ? 'bad' : 'missing';
  if (st.adminNotice === issue) return;
  st.adminNotice = issue;
  swrite(K.state, st);
  if (!issue) return;
  notify('Aether 需要设置管理密钥', issue === 'bad' ? '当前的 admin_key 无效：至少 16 位字母或数字' : '模块参数 admin_key 尚未填写',
    '在 Surge 的「模块」中编辑 Aether 的参数 admin_key，设置后即可打开管理页。可以直接使用这个随机密钥：' + randomToken(24));
}

export async function main() {
  const args = parseArgs(typeof $argument === 'string' ? $argument : '');
  ensureToken(args);
  initDefaults();
  const type = typeof $script !== 'undefined' && $script ? $script.type : '';
  if (type === 'http-request') {
    return serve(args).catch(e => {
      console.log('Aether 应答出错：' + ((e && e.stack) || e));
      respond(500, '内部错误，请查看 Surge 脚本日志', { 'Content-Type': 'text/plain; charset=utf-8' });
    });
  }
  remindAdminKey(args);
  const why = type === 'event' ? ((typeof $event !== 'undefined' && $event && $event.name) || 'event') : (type || 'manual');
  try {
    if (why === 'cron' || why === 'manually') {
      await refreshSubs(isAutoUpdate);
    } else if (why === 'engine-started') {
      await refreshSubs(s => isAutoUpdate(s) && isDue(s));
    }
    const r = await regenerate(args, why, why === 'cron' || why === 'manually' ? { full: true } : {});
    console.log('Aether：' + JSON.stringify(r));
  } catch (e) {
    console.log('Aether 出错：' + ((e && e.stack) || e));
  }
  $done();
}

globalThis.__AetherCore = testing.api({ main });
if (typeof $done === 'function' && typeof $persistentStore !== 'undefined' && !globalThis.__AETHER_NO_MAIN) main();
