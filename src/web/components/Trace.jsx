/**
 * 处理前后对照：每个输入节点的原名 → 最终名称；被移除的划掉并注明是哪条规则移除的。
 * 可按「全部、改名、保留、移除」筛选。trace 来自预览接口。
 */
import { useMemo, useState } from 'preact/hooks';
import { Segmented, ShowMore } from './ui.jsx';
import { useRows } from '../lib/hooks.js';
import { flagged } from '../lib/flags.js';
import { Icon } from './icons.jsx';

const LIMIT = 200;

const VIEWS = {
  all: ['全部', () => true],
  renamed: ['改名', x => !x.removedBy && x.to !== x.from],
  kept: ['保留', x => !x.removedBy],
  removed: ['移除', x => x.removedBy],
};

function traceRow(x, i) {
  const renamed = x.to !== x.from;
  return (
    <li key={i} class={'trace-row' + (x.removedBy ? ' removed' : '')}>
      {(x.removedBy || renamed) && <span class={'trace-from' + (x.removedBy ? '' : ' muted')}>{flagged(x.from)}</span>}
      {x.removedBy ? <span class="trace-why">被「{x.removedBy}」移除</span> : (
        <>
          {renamed && <Icon name="arrowRight" size={13} />}
          <span class="trace-to">{flagged(x.to)}</span>
          {x.surgeSkip && <span class="tag" title={x.surgeSkip}>Surge 不支持</span>}
        </>
      )}
    </li>
  );
}

export function TraceList({ trace }) {
  const [view, setView] = useState('all');
  const lists = useMemo(() => Object.fromEntries(Object.entries(VIEWS).map(([k, [, test]]) => [k, trace.filter(test)])), [trace]);
  const { rows, ...more } = useRows(lists[view], LIMIT, view, traceRow);
  return (
    <div class="trace">
      <div class="trace-tools">
        <Segmented label="显示" value={view} onChange={setView} options={Object.entries(VIEWS).map(([k, [label]]) => [k, label + ' ' + lists[k].length])} />
      </div>
      <ul class="trace-list">
        {rows.length ? rows : <li class="trace-row muted">没有符合条件的节点</li>}
      </ul>
      <ShowMore {...more} />
    </div>
  );
}
