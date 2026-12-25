/** 更新时间（cron 表达式）的输入框与说明。 */
import { cronText, nextRun, parseCron } from '../../shared/cron.js';
import { runAt } from '../lib/format.js';

/** 表达式写法有误时的原因，正确时为空。 */
export function cronProblem(expr) {
  try { parseCron(expr); return ''; } catch (e) { return e.message; }
}

function describe(expr, offset, brief) {
  const cron = parseCron(expr), text = cronText(expr);
  if (brief && text !== cron.expr) return text;
  const next = '下次 ' + runAt(nextRun(cron, Math.floor(Date.now() / 1000), offset), offset).join(' ');
  return (text === cron.expr ? [] : [text]).concat(next, cron.minutes.size > 1 ? '机场可能限制频繁下载' : []).join('，');
}

/**
 * 表达式的含义与下次更新时间，或写法有误的原因。offset 为运行 Surge 的设备与 UTC 相差的分钟数，时间按它显示；
 * brief 为真时只写含义，不便概括的表达式才写下次更新时间。
 */
export function CronInfo({ id, value, offset, brief }) {
  const problem = cronProblem(value);
  return <span id={id + '-info'} class={problem ? 'tone-bad' : ''} aria-live="polite">{problem || describe(value, offset, brief)}</span>;
}

/** onCommit 在输入完成（按回车或离开输入框）且内容有变化时调用。 */
export function CronInput({ id, value, onChange, onCommit }) {
  return <input id={id} class="input input-sm mono cron-input" aria-label="更新时间（cron 表达式）" aria-invalid={cronProblem(value) ? 'true' : undefined} aria-describedby={id + '-info'} value={value} maxLength={80}
    spellcheck={false} autocapitalize="off" autocomplete="off" placeholder="分 时 日 月 周" onInput={e => onChange(e.currentTarget.value)} onChange={onCommit} />;
}
