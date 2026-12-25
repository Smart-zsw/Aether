/**
 * 模块参数：host=…&port=…&admin=…（由 Surge 模块参数界面填写），以及模块文件自带的 module（模块结构版本）。
 * 配置 [Script] 中由 Aether 写入的定时任务只带 update（更新时间，见 subscriptions/schedule.js）。
 * 其余配置（订阅、令牌、导出选项）在管理页设置，保存在持久化存储中。
 */
import { MODULE_REV } from '../version.js';

/** 订阅域名：去掉协议、端口和路径；模块里的占位缺省值 aether.invalid 视为未填。 */
function hostArg(v) {
  const h = String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  return h === 'aether.invalid' ? '' : h;
}

export function parseArgs(s) {
  const o = {};
  String(s || '').split('&').forEach(kv => {
    const i = kv.indexOf('=');
    if (i <= 0) return;
    let v = kv.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch (e) { /* 原样保留 */ }
    o[kv.slice(0, i).trim()] = /\{\{\{/.test(v) ? '' : v;
  });
  return {
    host: hostArg(o.host),
    port: parseInt(o.port, 10) || 8443,
    admin: /^[A-Za-z0-9]{16,}$/.test(o.admin || '') ? o.admin : '',
    badAdmin: !!(o.admin && !/^[A-Za-z0-9]{16,}$/.test(o.admin)),
    module: parseInt(o.module, 10) || 0,
    update: o.update || '',
  };
}

/** 模块文件是否过旧：结构版本缺失或低于脚本要求的 MODULE_REV。 */
export const moduleOutdated = args => args.module < MODULE_REV;

/** 管理页地址（未设置管理密钥时为空）。 */
export function adminUrl(args, adminHost = 'aether.surge') {
  return args.admin ? 'http://' + adminHost + '/aether/' + args.admin + '/' : '';
}
