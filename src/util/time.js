/** 时间格式化（本地时区）。参数为 UNIX 秒。 */

export function fmtTime(t) {
  if (!t) return '—';
  const d = new Date(t * 1000);
  const p = n => ('0' + n).slice(-2);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

export function ago(t, nowSec = Math.floor(Date.now() / 1000)) {
  if (!t) return '从未';
  const s = nowSec - t;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return Math.floor(s / 86400) + ' 天前';
}
