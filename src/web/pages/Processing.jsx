import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { RULE_DEFS, RULE_GROUPS, ruleLabel, ruleSummary } from '../../shared/rule-defs.js';
import { act, post } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { href, navigate } from '../lib/router.js';
import { Button, Empty, Loading, PageHead, Section, Switch } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';
import { Menu, confirmDialog } from '../components/overlay.jsx';
import { RuleEditor, StepList } from './RuleEditor.jsx';
import { TraceList } from '../components/Trace.jsx';

function AddMenu({ onPick, global }) {
  return (
    <Menu align="right" trigger={(open, toggle) => <Button size="sm" variant="primary" icon="plus" aria-expanded={open} aria-haspopup="menu" onClick={toggle}>添加规则</Button>}>
      {close => RULE_GROUPS.map(g => (
        <div key={g} role="group" aria-label={g}>
          <div class="menu-group">{g}</div>
          {Object.keys(RULE_DEFS).filter(t => RULE_DEFS[t].group === g && (global || RULE_DEFS[t].scope !== 'global')).map(t => (
            <button key={t} type="button" role="menuitem" class="menu-item" onClick={() => { close(); onPick(t); }}>{RULE_DEFS[t].label}</button>
          ))}
        </div>
      ))}
    </Menu>
  );
}

/**
 * 规则列表。删除、移动、启停按序号提交，同时带上页面看到的规则内容（expect），服务端发现列表已变化时拒绝执行；
 * 一个操作完成并刷新之前不接受新的列表操作，避免用过期的序号连续操作。
 */
function RuleList({ scope, ops, onEdit }) {
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (name, params, opts) => {
    if (busy) return { ok: false };
    setBusy(true);
    try { return await act(name, Object.assign({ scope: scope.id }, params), opts); } finally { setBusy(false); }
  };
  const move = (index, to) => { if (to >= 0 && to < ops.length && to !== index) run('op-move', { index, to, expect: ops[index] }, { silent: true }); };
  const drop = () => {
    if (drag == null || !over) return;
    let to = over.index + (over.after ? 1 : 0);
    if (to > drag) to--;
    move(drag, to);
    setDrag(null); setOver(null);
  };
  const remove = async (i, op) => {
    if (await confirmDialog({ title: '删除规则「' + ruleLabel(op.type) + '」？', text: ruleSummary(op), confirm: '删除', danger: true })) return run('op-remove', { index: i, expect: op });
  };
  return (
    <div class="panel" aria-busy={busy ? 'true' : undefined} onDragEnd={() => { setDrag(null); setOver(null); }}>
      {ops.map((op, i) => {
        const summary = ruleSummary(op);
        const cls = ['rule', op.disabled && 'off', drag === i && 'dragging', over && over.index === i && drag !== i && (over.after ? 'drop-after' : 'drop-before')].filter(Boolean).join(' ');
        return (
          <div key={i + ':' + op.type} class={cls} draggable
            onDragStart={e => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
            onDragOver={e => {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
              // 拖动过程中 dragover 每秒触发几十次：位置没变时保留原对象，不重新渲染整张列表
              setOver(o => (o && o.index === i && o.after === after ? o : { index: i, after }));
            }}
            onDrop={e => { e.preventDefault(); drop(); }}>
            <button type="button" class="grip" title="拖动或用上下方向键调整顺序" aria-label={'调整第 ' + (i + 1) + ' 条规则的顺序'}
              onKeyDown={e => { if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); } if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); } }}>
              <Icon name="grip" />
            </button>
            <span class="rule-index">{i + 1}</span>
            <div class="rule-body">
              <div class="rule-name">{ruleLabel(op.type)}</div>
              <div class="rule-summary" title={summary}>{summary || '—'}</div>
            </div>
            <Switch ariaLabel={(op.disabled ? '启用' : '停用') + '规则 ' + (i + 1)} checked={!op.disabled} disabled={busy} onChange={v => run('op-enable', { index: i, enabled: v, expect: op }, { silent: true })} />
            <Button size="sm" variant="ghost" iconOnly icon="edit" title="编辑" onClick={() => onEdit(i, op.type)} />
            <Button size="sm" variant="ghost" iconOnly icon="trash" title="删除" onClick={() => remove(i, op)} />
          </div>
        );
      })}
      {!ops.length && <Empty title="还没有规则">{scope.id === 'g' ? '全局规则作用于所有机场合并后的节点，例如统一添加旗帜、按地区排序。' : '这里的规则只作用于该机场的节点，在加名称前缀之前执行，例如去掉机场自带的后缀。'}</Empty>}
    </div>
  );
}

function ResultPreview({ scope, ops }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  const load = () => post('preview', { scope: scope.id, ops }).then(x => { setP(x); setErr(''); }, e => setErr(e.message));
  return (
    <Section title="处理结果" actions={<Button size="sm" icon="eye" onClick={load}>{p ? '重新计算' : '查看'}</Button>}>
      {err ? <p class="field-error">{err}</p> : p ? (
        <div class="panel panel-pad">
          {p.notDownloaded ? <p class="muted">该订阅尚未成功下载。</p> : (
            <>
              <StepList preview={p} />
              <h4 class="section-title" style={{ margin: '18px 0 8px' }}>{scope.id === 'g' ? '处理前后对照（最终写入 Surge 的名称）' : '处理前后对照（全局规则执行之前）'}</h4>
              <TraceList trace={p.trace} />
            </>
          )}
        </div>
      ) : <p class="muted">按当前规则计算每一步的数量变化和最终节点列表，不会写入配置。</p>}
    </Section>
  );
}

export function Processing({ scope: scopeId }) {
  const res = useResource('scopes');
  const [editor, setEditor] = useState(null);
  return (
    <>
      <PageHead title="节点处理" sub="用规则统一多个机场的节点：筛选、重命名、排序、去重。" />
      <ol class="pipeline" aria-label="处理顺序">
        <li class={scopeId !== 'g' ? 'on' : ''}>各机场的规则</li>
        <li class={scopeId === 'g' ? 'on' : ''}>全局规则</li>
        <li>写入 Surge</li>
      </ol>
      <Loading res={res}>{d => {
        const scope = d.scopes.find(s => s.id === scopeId) || d.scopes[0];
        return (
          <div class="proc">
            <nav class="panel scope-list" aria-label="规则范围">
              {d.scopes.map((s, i) => (
                <Fragment key={s.id}>
                  {i === 1 && <div class="scope-sep" />}
                  <button type="button" class="scope-item" aria-current={s.id === scope.id ? 'true' : 'false'} onClick={() => navigate('processing', s.id)}>
                    <span>{s.id === 'g' ? '全局规则' : s.name}</span><span class="scope-count">{s.ops.length}</span>
                  </button>
                </Fragment>
              ))}
            </nav>
            <div class="proc-main">
              <div class="section-head" style={{ margin: 0 }}>
                <div>
                  <h2 class="section-title">{scope.id === 'g' ? '全局规则' : scope.name}</h2>
                  <span class="section-note">{scope.id === 'g' ? '作用于所有机场合并后的节点。默认的筛选信息条目、添加机场标识、重名处理都可以修改、停用、调整顺序或删除；删除重名处理后，重名节点仍会自动追加序号，因为 Surge 要求名称唯一' : '作用于该机场的原始名称，在全局规则之前执行。机场标识：' + (scope.tag || '不加')}</span>
                </div>
                <AddMenu global={scope.id === 'g'} onPick={t => setEditor({ type: t, index: null })} />
              </div>
              <RuleList scope={scope} ops={scope.ops} onEdit={(i, t) => setEditor({ type: t, index: i })} />
              {scope.id !== 'g' && <p class="muted small" style={{ margin: 0 }}>管理该机场的其他设置：<a href={href('subscriptions', scope.id.slice(2))}>{scope.name}</a></p>}
              <ResultPreview key={scope.id + JSON.stringify(scope.ops)} scope={scope} ops={scope.ops} />
              {editor && <RuleEditor scope={scope.id} scopeName={scope.id === 'g' ? '全局规则' : scope.name} ops={scope.ops} index={editor.index} type={editor.type} choices={{ regions: d.regions }} onClose={() => setEditor(null)} />}
            </div>
          </div>
        );
      }}</Loading>
    </>
  );
}
