/**
 * 管理页中的设置：订阅令牌、是否导出含私钥的节点、订阅默认的自动更新（开关与时间）、全局处理规则、公网管理入口与两步验证。
 */
import { K, parseJson, sraw, swrite, randomToken, now } from './env.js';
import { DEFAULT_CRON } from '../shared/cron.js';

const defaults = () => ({ token: '', exportSecrets: false, autoUpdateDefault: true, autoUpdateCron: DEFAULT_CRON, globalOps: [] });

const parse = raw => Object.assign(defaults(), parseJson(raw) || {});

/** 可修改的设置副本，改完用 saveSettings 保存。 */
export function loadSettings() { return parse(sraw(K.settings)); }

export function saveSettings(s) {
  swrite(K.settings, s);
  return s;
}

function freeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) freeze(o[k]); }
  return o;
}

let cached = { raw: undefined, value: null };

/**
 * 只读的设置。一次请求里路由、会话、视图等会多次读取设置：存储内容没变时直接复用上次解析的结果。
 * 返回的对象已冻结，需要修改时用 loadSettings。
 */
export function readSettings() {
  const raw = sraw(K.settings);
  if (raw !== cached.raw) cached = { raw, value: freeze(parse(raw)) };
  return cached.value;
}

/** 确保存在订阅令牌；首次运行时生成。 */
export function ensureToken(args) {
  const cur = readSettings();
  if (cur.token) return cur;
  const s = loadSettings();
  s.token = randomToken(32, args && args.admin);
  s.tokenAt = now();
  return saveSettings(s);
}

/** 更换订阅令牌：旧的订阅地址立即失效。 */
export function rotateToken(args) {
  const s = loadSettings();
  s.token = randomToken(32, (args && args.admin) + ':' + s.token);
  s.tokenAt = now();
  return saveSettings(s);
}

/**
 * 公网管理入口的路径前缀（如 /aether/<随机标识>/）；未开启时为空。
 * 默认关闭；开启时生成随机标识作为入口路径，使入口地址无法被猜到。
 */
export function publicAdminPath() {
  const p = readSettings().publicAdmin;
  return p && p.enabled && p.slug ? '/aether/' + p.slug + '/' : '';
}

export const newPublicSlug = secret => randomToken(20, secret).toLowerCase();
