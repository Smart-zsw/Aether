import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { RULE_DEFS, RULE_GROUPS, ruleLabel, ruleSummary } from '../../shared/rule-defs.js';
import { act } from '../lib/api.js';
import { useBusy, usePreview, useResource } from '../lib/hooks.js';
import { href, navigate } from '../lib/router.js';
import { Empty, Loading, PageHead, Section, Switch } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';
import { Menu, MenuItem, confirmDialog } from '../components/overlay.jsx';
import { RuleEditor } from './RuleEditor.jsx';
import { PreviewResult } from '../components/Preview.jsx';

function AddMenu({ onPick, global }) {
  return (
    <Menu button={{ size: 'sm', variant: 'primary', icon: 'plus', text: '添加规则' }}>
      {RULE_GROUPS.map(g => (
        <div key={g} role="group" aria-label={g}>
          <div class="menu-group">{g}</div>
          {Object.keys(RULE_DEFS).filter(t => RULE_DEFS[t].group === g && (global || RULE_DEFS[t].scope !== 'global'))
            .map(t => <MenuItem key={t} title={RULE_DEFS[t].hint} onClick={() => onPick(t)}>{RULE_DEFS[t].label}</MenuItem>)}
        </div>
      ))}
    </Menu>
  );
}

/**
 * 规则列表。删除、移动、启停按序号提交，同时带上页面看到的规则内容（expect），服务端发现列表已变化时拒绝执行；
 * 一个操作完成并刷新之前不接受新的列表操作，避免用过期的序号连续操作。
 * 调整顺序：拖动、在手柄上按上下方向键，或用每条规则菜单中的上移、下移（触屏上使用）。
 */
function RuleList({ scope, ops, onEdit }) {
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [busy, run] = useBusy((name, params, silent) => act(name, Object.assign({ scope: scope.id }, params), { silent, refresh: 'wait' }));
  // 用方向键移动后，焦点跟着这条规则走，可以连续按键
  const box = useRef(null);
  const focusAt = useRef(null);
  useEffect(() => {
    if (focusAt.current == null) return;
    const grip = box.current.querySelectorAll('.grip')[focusAt.current];
    if (grip) grip.focus();
    focusAt.current = null;
  }, [ops]);
  const step = async (e, i) => {
    const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : null;
    if (to == null) return;
    e.preventDefault();
    if (busy || to < 0 || to >= ops.length) return;
    focusAt.current = to;
    const r = await move(i, to);
    if (!r.ok) focusAt.current = null;
  };
  const move = (index, to) => run('op-move', { index, to, expect: ops[index] }, true);
  const drop = () => {
    if (drag == null || !over) return;
    let to = over.index + (over.after ? 1 : 0);
    if (to > drag) to--;
    if (to !== drag) move(drag, to);
    setDrag(null); setOver(null);
  };
  const remove = async (i, op) => {
    if (await confirmDialog({ title: '删除规则「' + ruleLabel(op.type) + '」？', text: ruleSummary(op), confirm: '删除', danger: true })) return run('op-remove', { index: i, expect: op });
  };
  return (
    <div class="panel rules" ref={box} aria-busy={busy ? 'true' : undefined} onDragEnd={() => { setDrag(null); setOver(null); }}>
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
            <span role="button" tabIndex={0} class="grip" title="拖动或用上下方向键调整顺序" aria-label={'调整第 ' + (i + 1) + ' 条规则的顺序'} onKeyDown={e => step(e, i)}>
              <Icon name="grip" />
            </span>
            <span class="rule-index">{i + 1}</span>
            <div class="rule-body" onClick={() => onEdit(i, op.type)}>
              <button type="button" class="rule-name" title="编辑">{ruleLabel(op.type)}</button>
              <div class="rule-summary" title={summary}>{summary || '—'}</div>
            </div>
            <Switch ariaLabel={(op.disabled ? '启用' : '停用') + '规则 ' + (i + 1)} checked={!op.disabled} disabled={busy} onChange={v => run('op-enable', { index: i, enabled: v, expect: op }, true)} />
            <Menu button={{ size: 'sm', variant: 'ghost', title: '规则 ' + (i + 1) + ' 的更多操作' }}>
              <MenuItem icon="edit" onClick={() => onEdit(i, op.type)}>编辑</MenuItem>
              <MenuItem icon="up" disabled={i === 0} onClick={() => move(i, i - 1)}>上移</MenuItem>
              <MenuItem icon="down" disabled={i === ops.length - 1} onClick={() => move(i, i + 1)}>下移</MenuItem>
              <MenuItem icon="trash" danger onClick={() => remove(i, op)}>删除</MenuItem>
            </Menu>
          </div>
        );
      })}
      {!ops.length && <Empty title="还没有规则">{scope.id === 'g' ? '全局规则作用于所有机场合并后的节点，例如统一添加旗帜、按地区排序。' : '这里的规则只作用于该机场的节点，在加名称前缀之前执行，例如去掉机场自带的后缀。'}</Empty>}
    </div>
  );
}

/** 一个范围的规则与处理结果。换范围时整体重新挂载，编辑中的规则、拖动状态与预览都不会带到另一个范围。 */
function ScopePanel({ scope, regions }) {
  const [editor, setEditor] = useState(null);
  // 范围列表的内容没有变化时 ops 保持原对象，只有规则或节点变化后才重新计算
  const preview = usePreview(scope.id, scope.ops);
  const global = scope.id === 'g';
  const title = global ? '全局规则' : scope.name;
  return (
    <div class="proc-main">
      <div class="section-head" style={{ margin: 0 }}>
        <div>
          <h2 class="section-title">{title}</h2>
          <span class="section-note">{global ? '作用于所有机场合并后的节点。默认的三条规则都可以修改、停用或删除；Surge 要求名称唯一，重名的节点始终会自动追加序号' : '作用于该机场的原始名称，在全局规则之前执行。机场标识：' + (scope.tag || '不加')}</span>
        </div>
        <AddMenu global={global} onPick={type => setEditor({ type, index: null })} />
      </div>
      <RuleList scope={scope} ops={scope.ops} onEdit={(index, type) => setEditor({ type, index })} />
      {!global && <p class="muted small" style={{ margin: 0 }}>管理该机场的其他设置：<a href={href('subscriptions', scope.id.slice(2))}>{scope.name}</a></p>}
      <Section title="处理结果" note={global ? '每一步的数量变化，以及最终写入 Surge 的名称' : '每一步的数量变化，以及交给全局规则之前的名称'}>
        <PreviewResult preview={preview} />
      </Section>
      {editor && <RuleEditor scope={scope.id} scopeName={title} ops={scope.ops} index={editor.index} type={editor.type} choices={{ regions }} onClose={() => setEditor(null)} />}
    </div>
  );
}

export function Processing({ scope: scopeId }) {
  const res = useResource('scopes');
  return (
    <>
      <PageHead title="节点处理" sub="用规则统一多个机场的节点：筛选、重命名、排序、去重" />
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
            <ScopePanel key={scope.id} scope={scope} regions={d.regions} />
          </div>
        );
      }}</Loading>
    </>
  );
}
