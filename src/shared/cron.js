/**
 * 订阅更新时间的 cron 表达式，5 段：分 时 日 月 周。服务端保存前用它校验（Surge 不检查 cronexp 的内容，写错的任务不会执行），
 * 页面用它显示说明与接下来的更新时间。
 * 每段可写 *、数值、范围 a-b、步长（星号或范围后加 /n）与用逗号分隔的多项；月份、星期可用英文缩写，星期 0 与 7 都是周日。
 */

/** 默认的更新时间，与模块中定时任务的 cronexp 一致。 */
export const DEFAULT_CRON = '0 1 * * *';

/** Surge 对每小时执行超过 10 次的定时脚本发出耗电警告。 */
const MAX_PER_HOUR = 10;

const FIELDS = [
  { name: '分钟', min: 0, max: 59 },
  { name: '小时', min: 0, max: 23 },
  { name: '日期', min: 1, max: 31 },
  { name: '月份', min: 1, max: 12, words: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
  { name: '星期', min: 0, max: 7, words: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
];
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

const sorted = set => Array.from(set).sort((a, b) => a - b);

function parseField(text, f) {
  const bad = why => { throw new Error('第 ' + (FIELDS.indexOf(f) + 1) + ' 段（' + f.name + '）' + why); };
  const value = v => {
    const w = f.words ? f.words.indexOf(v) : -1;
    const n = w >= 0 ? w + f.min : /^\d{1,2}$/.test(v) ? Number(v) : bad('的「' + v + '」无法识别');
    return n < f.min || n > f.max ? bad('应在 ' + f.min + '–' + f.max + ' 之间') : n;
  };
  const out = new Set();
  for (const part of text.split(',')) {
    const [range, step, extra] = part.split('/');
    const ends = range.split('-');
    if (extra !== undefined || ends.length > 2) bad('的「' + part + '」无法识别');
    const all = range === '*';
    if (step !== undefined && !all && ends.length < 2) bad('的步长要写在 * 或范围之后，如 */6');
    const from = all ? f.min : value(ends[0]);
    const to = all ? f.max : value(ends[ends.length - 1]);
    if (from > to) bad('的范围「' + range + '」应从小到大');
    const n = step === undefined ? 1 : /^\d{1,2}$/.test(step) && Number(step) >= 1 && Number(step) <= f.max ? Number(step) : bad('的步长「' + step + '」无效');
    for (let v = from; v <= to; v += n) out.add(f.words && f.min === 0 ? v % 7 : v);
  }
  return out;
}

/** 解析表达式，写法有误时抛出错误说明原因。expr 为整理空格与大小写后的表达式，其余为各段允许的数值。 */
export function parseCron(text) {
  const parts = String(text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length !== FIELDS.length) throw new Error('需要 5 段：分 时 日 月 周，用空格分隔');
  const [minutes, hours, dates, months, days] = parts.map((p, i) => parseField(p, FIELDS[i]));
  if (minutes.size > MAX_PER_HOUR) throw new Error('每小时最多更新 ' + MAX_PER_HOUR + ' 次');
  const anyDate = dates.size === 31, anyDay = days.size === 7;
  // 两者同时限定时，不同的 cron 实现有的要求都满足，有的只要求满足其一，Surge 的文档没有说明
  if (!anyDate && !anyDay) throw new Error('日期和星期只能限定一个，另一个写 *');
  if (!sorted(months).some(m => sorted(dates)[0] <= MONTH_DAYS[m - 1])) throw new Error('所选月份中没有这个日期');
  return { expr: parts.join(' '), parts, minutes, hours, dates, months, days, anyDate, anyDay };
}

/**
 * from（Unix 秒）之后最近的一次执行时间（Unix 秒）。offset 为执行任务的设备与 UTC 相差的分钟数：
 * 管理页可能在其他时区的设备上打开，时间一律按运行 Surge 的设备计算。
 */
export function nextRun(cron, from, offset) {
  const hours = sorted(cron.hours), minutes = sorted(cron.minutes);
  const start = new Date((from + offset * 60) * 1000);
  // 2 月 29 日最长相隔 8 年
  for (let i = 0; i < 366 * 8 + 1; i++) {
    const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + i));
    if (!cron.months.has(day.getUTCMonth() + 1) || !cron.dates.has(day.getUTCDate()) || !cron.days.has(day.getUTCDay())) continue;
    for (const h of hours) for (const m of minutes) {
      const t = day.getTime() / 1000 + h * 3600 + m * 60 - offset * 60;
      if (t > from) return t;
    }
  }
  return 0;
}

/** 有效表达式的中文说明，如「每天 7:30、19:30」；不便概括的写法返回表达式本身。 */
export function cronText(expr) {
  const c = parseCron(expr);
  if (c.months.size < 12) return c.expr;
  const days = sorted(Array.from(c.days, d => d || 7));
  const prefix = !c.anyDate ? '每月 ' + sorted(c.dates).join('、') + ' 日'
    : c.anyDay ? '每天' : days.join() === '1,2,3,4,5' ? '周一至周五' : '每周' + days.map(d => WEEK[d % 7]).join('、');
  const hours = sorted(c.hours), minutes = sorted(c.minutes);
  const step = /^\*\/(\d+)$/.exec(c.parts[1]);
  if (c.anyDate && c.anyDay && minutes.length === 1) {
    if (hours.length === 24) return '每小时';
    if (step && hours.length >= 4 && 24 % step[1] === 0) return '每 ' + Number(step[1]) + ' 小时';
  }
  if (hours.length * minutes.length > 4) return c.expr;
  return prefix + ' ' + hours.flatMap(h => minutes.map(m => h + ':' + String(m).padStart(2, '0'))).join('、');
}
