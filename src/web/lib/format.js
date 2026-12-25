/** 页面上的时间、流量与数量格式。时间均为 Unix 秒。 */
import { WEEK } from '../../shared/cron.js';

const nowSec = () => Math.floor(Date.now() / 1000);

export function ago(t) {
  if (!t) return '从未';
  const d = nowSec() - t;
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
  if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
  if (d < 86400 * 30) return Math.floor(d / 86400) + ' 天前';
  return dateTime(t).slice(0, 10);
}

export function dateTime(t) {
  if (!t) return '—';
  const d = new Date(t * 1000);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/**
 * 定时任务的执行时间 → [日期, 时刻]，如 ['明天', '7:30']，超过两天时为 '12-28 周一'。
 * offset 为运行 Surge 的设备与 UTC 相差的分钟数，按那台设备的时间显示。
 */
export function runAt(t, offset) {
  const local = s => new Date((s + offset * 60) * 1000);
  const d = local(t), p = n => String(n).padStart(2, '0');
  const days = Math.floor(d.getTime() / 86400000) - Math.floor(local(nowSec()).getTime() / 86400000);
  const day = ['今天', '明天', '后天'][days] || p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' 周' + WEEK[d.getUTCDay()];
  return [day, d.getUTCHours() + ':' + p(d.getUTCMinutes())];
}

/** 距 t 还有多久。 */
export function until(t) {
  const m = Math.max(1, Math.round((t - nowSec()) / 60));
  return m < 60 ? m + ' 分钟后' : m < 2880 ? Math.round(m / 60) + ' 小时后' : Math.round(m / 1440) + ' 天后';
}

export function bytes(n) {
  if (!n) return '0 GB';
  const gb = n / 1073741824;
  if (gb >= 1024) return (gb / 1024).toFixed(2) + ' TB';
  if (gb >= 100) return gb.toFixed(0) + ' GB';
  return gb.toFixed(1) + ' GB';
}

/** 距到期天数；未提供到期时间时为 null。 */
export function daysLeft(expire) {
  return expire ? Math.ceil((expire - nowSec()) / 86400) : null;
}

export function expireText(expire) {
  const d = daysLeft(expire);
  if (d == null) return '';
  if (d <= 0) return '已到期';
  return d + ' 天后到期';
}

export const groupSecret = s => String(s || '').replace(/(.{4})/g, '$1 ').trim();

/** 订阅的到期描述：剩余天数、已到期或长期有效；都未提供时为空串。 */
export function expiryOf(t) {
  if (!t) return '';
  if (t.expire) return expireText(t.expire);
  if (t.longTerm) return '长期有效';
  return '';
}
