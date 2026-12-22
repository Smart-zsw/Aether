/** 规则的处理结果：每一步的数量变化，以及处理前后对照。preview 来自 usePreview；current 为正在编辑的规则序号，突出显示。 */
import { ruleLabel } from '../../shared/rule-defs.js';
import { flagged } from '../lib/flags.js';
import { TraceList } from './Trace.jsx';
import { Empty, Notice, Skeleton } from './ui.jsx';

function Step({ st, current }) {
  const delta = st.after - st.before;
  return (
    <div class={'step' + (current ? ' current' : '')}>
      <span class="step-name">{st.index + 1}. {ruleLabel(st.type)}</span>
      <span class="step-count">{st.before} → {st.after}{delta < 0 ? <span class="delta-down">（{delta}）</span> : null}</span>
      {st.error ? <div class="step-detail tone-bad">未生效：{st.error}</div> : null}
      {st.removedCount ? <div class="step-detail">移除：{flagged(st.removed.slice(0, 8).join('、'))}{st.removedCount > 8 ? ' 等 ' + st.removedCount + ' 个' : ''}</div> : null}
      {st.renamedCount ? <div class="step-detail">改名 {st.renamedCount} 个，例如 {flagged(st.renamed.slice(0, 3).map(([a, b]) => a + ' → ' + b).join('；'))}</div> : null}
    </div>
  );
}

export function PreviewResult({ preview: { data, error, busy }, current }) {
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!data) return <Skeleton />;
  if (data.notDownloaded) return <div class="panel"><Empty title="该订阅尚未成功下载">下载成功后即可查看规则的处理结果。</Empty></div>;
  return (
    <div class={'panel panel-pad stack' + (busy ? ' refreshing' : '')} aria-busy={busy ? 'true' : undefined}>
      <div class="steps">
        <div class="step"><span class="step-name">输入</span><span class="step-count">{data.input} 个节点</span></div>
        {data.steps.map(st => <Step key={st.index} st={st} current={st.index === current} />)}
      </div>
      <TraceList trace={data.trace} />
    </div>
  );
}
