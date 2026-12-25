/**
 * 入口：按脚本类型分派。
 *   http-request：订阅与管理页（本机入口与公网入口）的应答
 *   cron（模块中的，每天 1:00）：更新使用默认时间的订阅，然后重新导出；没有这样的订阅时与事件一样按需重新导出
 *   cron（配置 [Script] 中由 Aether 写入的，参数带 update）：更新使用这个时间的订阅
 *   event（engine-started 与 profile-reloaded）：核对配置中的更新时间，按需重新导出
 */
import { ADMIN_HOST, K, hdr, notify, randomToken, sread, swrite } from './runtime/env.js';
import { adminUrl, moduleOutdated, parseArgs } from './runtime/args.js';
import { VERSION } from './version.js';
import { ensureToken, publicAdminPath } from './runtime/settings.js';
import { regenerate } from './export/publish.js';
import { cronOf, initDefaults, loadSubs, refreshSubs } from './subscriptions/index.js';
import { syncSchedules } from './subscriptions/schedule.js';
import { DEFAULT_CRON } from './shared/cron.js';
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

/**
 * 模块文件过旧（见 moduleOutdated）时通知用户更新模块；每个脚本版本只通知一次。已通知的版本号单独存放（K.moduleNotice），
 * 不放在生成任务结束时整体写回的 state 中，以免被同时运行的生成任务覆盖而重复通知。
 */
function remindModule(args) {
  if (!moduleOutdated(args)) return;
  if (sread(K.moduleNotice) === VERSION) return;
  swrite(K.moduleNotice, VERSION);
  notify('Aether 模块需要更新', '', '在 Surge 的「模块」中更新 Aether，之后脚本会继续自动更新', adminUrl(args, ADMIN_HOST));
}

/**
 * 定时任务与事件。定时任务更新使用它的时间的订阅（手动运行脚本时更新全部自动更新的订阅）：配置中的任务之后按需重新导出，
 * 模块的任务完整地重新导出；没有这样的订阅时，前者直接结束，后者与事件一样按需重新导出。
 */
async function run(args, why) {
  const cron = args.update || (why === 'cron' ? DEFAULT_CRON : '');
  let full = false;
  if (cron || why === 'manually') {
    const pick = s => (cron ? cronOf(s) === cron : !!cronOf(s));
    const due = !cron || loadSubs().some(s => s.enabled !== false && pick(s));
    if (due) await refreshSubs(pick);
    else if (args.update) return;
    full = due && !args.update;
  } else await syncSchedules();
  const r = await regenerate(args, args.update ? 'sub-update' : why, { full });
  console.log('Aether：' + JSON.stringify(r));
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
  // 配置中的定时任务不带模块参数，不检查管理密钥与模块版本
  if (!args.update) {
    remindAdminKey(args);
    remindModule(args);
  }
  const why = type === 'event' ? ((typeof $event !== 'undefined' && $event && $event.name) || 'event') : (type || 'manual');
  try {
    await run(args, why);
  } catch (e) {
    console.log('Aether 出错：' + ((e && e.stack) || e));
  }
  $done();
}

globalThis.__AetherCore = testing.api({ main });
if (typeof $done === 'function' && typeof $persistentStore !== 'undefined' && !globalThis.__AETHER_NO_MAIN) main();
