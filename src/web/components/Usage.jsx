/**
 * 订阅流量与到期的统一显示：所有页面都用同一个进度条与同样的文字。
 * 总量或已用量未知、算不出已用比例时，进度条显示为斜纹的「未知」样式。
 */
import { bytes, daysLeft, expiryOf } from '../lib/format.js';

/** {ratio, level, text}：ratio 为已用比例（算不出时为 null），level 为 ''、warn 或 bad。 */
export function usageInfo(t) {
  if (t && t.total && t.used != null) {
    const ratio = Math.min(1, t.used / t.total);
    return { ratio, level: ratio >= 0.95 ? 'bad' : ratio >= 0.8 ? 'warn' : '', text: bytes(t.used) + ' / ' + bytes(t.total) + '（' + Math.round(ratio * 100) + '%）' };
  }
  if (t && t.total) return { ratio: null, level: '', text: '总量 ' + bytes(t.total) + '，已用量未知' };
  if (t && t.remaining != null) return { ratio: null, level: '', text: '剩余 ' + bytes(t.remaining) + '，总量未知' };
  if (t && t.used != null) return { ratio: null, level: '', text: '已用 ' + bytes(t.used) + '，总量未知' };
  return { ratio: null, level: '', text: '机场未提供流量信息' };
}

/** 到期的提示级别：7 天内为 warn，已到期为 bad。 */
function expiryLevel(t) {
  const d = t ? daysLeft(t.expire) : null;
  return d == null ? '' : d <= 0 ? 'bad' : d <= 7 ? 'warn' : '';
}

function Meter({ u }) {
  if (u.ratio == null) return <div class="meter unknown" role="meter" aria-label="流量用量未知" />;
  return (
    <div class={'meter ' + u.level} role="meter" aria-label="流量用量" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(u.ratio * 100)}>
      <span style={{ width: (u.ratio * 100).toFixed(1) + '%' }} />
    </div>
  );
}

function Expiry({ t }) {
  const text = expiryOf(t) || '长期有效';
  const level = expiryLevel(t);
  return <span class={'expiry' + (level ? ' tone-' + level : '')} title={!t || t.guessed ? '未识别到到期时间，可在订阅设置中修改' : undefined}>{text}</span>;
}

/** 一行用量文字（左）与到期（右），下方为进度条。 */
export function Usage({ t }) {
  const u = usageInfo(t);
  return (
    <div class="usage">
      <div class="usage-row">
        <span class={'usage-text' + (u.level ? ' tone-' + u.level : '')}>{u.text}</span>
        <Expiry t={t} />
      </div>
      <Meter u={u} />
    </div>
  );
}
