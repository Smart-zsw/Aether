/**
 * 处理前后对照：每个输入节点的原名 → 最终名称；被移除的划掉并注明是哪条规则移除的。
 * 可按「全部、改名、保留、移除」筛选。trace 来自预览接口。
 */
import { useMemo, useState } from 'preact/hooks';
import { Segmented } from './ui.jsx';
import { flagged } from '../lib/flags.js';
import { Icon } from './icons.jsx';

export function TraceList({ trace, limit = 300 }) {
  const [view, setView] = useState('all');
  const counts = useMemo(() => ({
    kept: trace.filter(x => !x.removedBy).length,
    renamed: trace.filter(x => !x.removedBy && x.to !== x.from).length,
    removed: trace.filter(x => x.removedBy).length,
  }), [trace]);
  const list = trace.filter(x => view === 'all' || (view === 'removed' ? x.removedBy : view === 'renamed' ? !x.removedBy && x.to !== x.from : !x.removedBy));
  return (
    <div class="trace">
      <div class="trace-tools">
        <Segmented label="显示" value={view} onChange={setView} options={[['all', '全部 ' + trace.length], ['renamed', '改名 ' + counts.renamed], ['kept', '保留 ' + counts.kept], ['removed', '移除 ' + counts.removed]]} />
      </div>
      <ul class="trace-list">
        {list.slice(0, limit).map((x, i) => (
          <li key={i} class={'trace-row' + (x.removedBy ? ' removed' : '')}>
            {x.removedBy ? (
              <>
                <span class="trace-from">{flagged(x.from)}</span>
                <span class="trace-why">被「{x.removedBy}」移除</span>
              </>
            ) : x.to !== x.from ? (
              <>
                <span class="trace-from muted">{flagged(x.from)}</span>
                <Icon name="arrowRight" size={13} />
                <span class="trace-to">{flagged(x.to)}</span>
                {x.surgeSkip && <span class="tag" title={x.surgeSkip}>Surge 不支持</span>}
              </>
            ) : (
              <>
                <span class="trace-to">{flagged(x.to)}</span>
                {x.surgeSkip && <span class="tag" title={x.surgeSkip}>Surge 不支持</span>}
              </>
            )}
          </li>
        ))}
        {!list.length && <li class="trace-row muted">没有符合条件的节点</li>}
      </ul>
      {list.length > limit && <p class="muted small">另有 {list.length - limit} 个未显示</p>}
    </div>
  );
}
