/**
 * 处理规则编辑抽屉：按规则定义渲染表单，并用尚未保存的内容实时预览处理结果。
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { RULE_DEFS, argsToForm, formToRule, ruleLabel } from '../../shared/rule-defs.js';
import { act, post } from '../lib/api.js';
import { useDebounced } from '../lib/hooks.js';
import { Button, Field } from '../components/ui.jsx';
import { Drawer } from '../components/overlay.jsx';
import { Icon } from '../components/icons.jsx';
import { flagged } from '../lib/flags.js';
import { TraceList } from '../components/Trace.jsx';

const splitLines = v => String(v || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);

/** 每行一项的列表（如正则）：以标签形式显示，回车添加，退格删除最后一项；值仍是按行分隔的文本。 */
function ChipsInput({ id, value, onChange, placeholder }) {
  const items = splitLines(value);
  const [draft, setDraft] = useState('');
  const commit = el => { const t = el.value.trim(); if (t) { onChange(items.concat(t).join('\n')); setDraft(''); el.value = ''; } };
  return (
    <div class="chips" onClick={e => { const i = e.currentTarget.querySelector('input'); if (i && e.target === e.currentTarget) i.focus(); }}>
      {items.map((t, i) => (
        <span key={i} class="chip"><span class="mono">{t}</span>
          <button type="button" aria-label={'移除 ' + t} onClick={() => onChange(items.filter((x, k) => k !== i).join('\n'))}><Icon name="x" size={12} /></button>
        </span>
      ))}
      <input id={id} class="chips-input mono" value={draft} placeholder={items.length ? '' : placeholder}
        onInput={e => setDraft(e.currentTarget.value)} onBlur={e => commit(e.currentTarget)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget); }
          else if (e.key === 'Backspace' && !e.currentTarget.value && items.length) onChange(items.slice(0, -1).join('\n'));
        }} />
    </div>
  );
}

/** 「查找 => 替换为」的成对列表；值是每行一条「a => b」的文本。 */
function PairsInput({ value, onChange }) {
  const rows = splitLines(value).map(l => { const i = l.indexOf('=>'); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 2).trim()]; });
  const list = rows.length ? rows : [['', '']];
  const emit = next => onChange(next.filter(([a]) => a).map(([a, b]) => a + ' => ' + b).join('\n'));
  const set = (i, k, v) => emit(list.map((r, j) => (j === i ? (k ? [r[0], v] : [v, r[1]]) : r)));
  return (
    <div class="pairs">
      {list.map(([a, b], i) => (
        <div class="pair" key={i}>
          <input class="input mono" aria-label={'第 ' + (i + 1) + ' 条：查找（正则）'} placeholder="查找（正则）" value={a} onInput={e => set(i, 0, e.currentTarget.value)} />
          <Icon name="arrowRight" />
          <input class="input mono" aria-label={'第 ' + (i + 1) + ' 条：替换为'} placeholder="替换为（留空即删除）" value={b} onInput={e => set(i, 1, e.currentTarget.value)} />
          <Button size="sm" variant="ghost" iconOnly icon="trash" title="删除这一条" onClick={() => emit(list.filter((r, j) => j !== i))} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" onClick={() => onChange((value ? value + '\n' : '') + ' => ')}>添加一条</Button></div>
    </div>
  );
}

/** 用标签输入的字段（每行一条正则或关键词）与用成对输入的字段。 */
const CHIP_FIELDS = new Set(['patterns', 'keywords']);
const PAIR_FIELDS = new Set(['rules']);

/** choices：接口提供的选项（字段的 options 为选项名时取用，见 rule-defs.js）。 */
function Control({ fd: field, value, onChange, choices }) {
  const id = 'rf-' + field.key;
  const fd = typeof field.options === 'string' ? Object.assign({}, field, { options: choices[field.options] || [] }) : field;
  if (fd.kind === 'select') {
    return (
      <Field label={fd.label} id={id}>
        <select id={id} class="select" value={value == null ? fd.options[0][0] : value} onChange={e => onChange(e.currentTarget.value)}>
          {fd.options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </Field>
    );
  }
  if (fd.kind === 'checks') {
    const set = new Set([].concat(value || []));
    const toggle = v => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); onChange(fd.options.map(o => o[0]).filter(x => n.has(x))); };
    return (
      <fieldset class="field full" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend class="field-label">{fd.label}</legend>
        <div class="checks">
          {fd.options.map(([v, t]) => (
            <label key={v} class={'check' + (set.has(v) ? ' on' : '')}>
              <input type="checkbox" checked={set.has(v)} onChange={() => toggle(v)} />{t}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (fd.kind === 'lines' && PAIR_FIELDS.has(fd.key)) {
    return <Field label={fd.label} full><PairsInput value={value || ''} onChange={onChange} /></Field>;
  }
  if (fd.kind === 'lines' && CHIP_FIELDS.has(fd.key)) {
    return <Field label={fd.label} id={id} full hint="输入后按回车添加；退格可删除最后一项"><ChipsInput id={id} value={value || ''} onChange={onChange} placeholder={fd.key === 'keywords' ? '例如 官网' : '例如 (?i)hk|香港'} /></Field>;
  }
  if (fd.kind === 'lines' || fd.kind === 'code') {
    return (
      <Field label={fd.label} id={id} full>
        <textarea id={id} class={'textarea' + (fd.kind === 'code' ? ' code' : '')} spellcheck={false} value={value || ''} onInput={e => onChange(e.currentTarget.value)} />
      </Field>
    );
  }
  return (
    <Field label={fd.label} id={id} full>
      <input id={id} class="input" value={value || ''} onInput={e => onChange(e.currentTarget.value)} />
    </Field>
  );
}

export function StepList({ preview, current }) {
  return (
    <div class="steps">
      <div class="step"><span class="step-name">输入</span><span class="step-count">{preview.input} 个节点</span></div>
      {preview.steps.map(st => <StepRow key={st.index} st={st} current={st.index === current} />)}
    </div>
  );
}

function StepRow({ st, label, current }) {
  const delta = st.after - st.before;
  return (
    <div class={'step' + (current ? ' current' : '')}>
      <span class="step-name">{label || (st.index + 1) + '. ' + ruleLabel(st.type)}</span>
      <span class="step-count">{st.before} → {st.after}{delta < 0 ? <span class="delta-down">（{delta}）</span> : null}</span>
      {st.error ? <div class="step-detail" style={{ color: 'var(--bad)' }}>未生效：{st.error}</div> : null}
      {st.removedCount ? <div class="step-detail">移除：{flagged(st.removed.slice(0, 8).join('、'))}{st.removedCount > 8 ? ' 等 ' + st.removedCount + ' 个' : ''}</div> : null}
      {st.renamedCount ? <div class="step-detail">改名 {st.renamedCount} 个，例如 {flagged(st.renamed.slice(0, 3).map(([a, b]) => a + ' → ' + b).join('；'))}</div> : null}
    </div>
  );
}

/** scope：'g' 或 's.<id>'；ops：该范围当前保存的规则；index：编辑的序号，新增时为 null；type：规则类型；choices：见 Control。 */
export function RuleEditor({ scope, scopeName, ops, index, type, choices, onClose }) {
  const def = RULE_DEFS[type];
  const isNew = index == null;
  const [form, setForm] = useState(() => argsToForm(type, isNew ? {} : ops[index].args));
  const [orig] = useState(() => (isNew ? undefined : ops[index]));
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');

  const draft = useMemo(() => {
    try { return { rule: formToRule(type, form) }; } catch (e) { return { error: e.message }; }
  }, [form]);
  const debounced = useDebounced(draft, 350);

  useEffect(() => {
    if (debounced.error) return;
    const list = isNew ? ops.concat(debounced.rule) : ops.map((o, k) => (k === index ? Object.assign({}, debounced.rule, { disabled: false }) : o));
    let live = true;
    post('preview', { scope, ops: list }).then(p => { if (live) { setPreview(p); setPreviewError(''); } }, e => { if (live) setPreviewError(e.message); });
    return () => { live = false; };
  }, [debounced]);

  const save = async () => {
    if (draft.error) { setError(draft.error); return; }
    setError('');
    const r = await act(isNew ? 'op-add' : 'op-save', { scope, index, type, form, expect: orig });
    if (r.ok) onClose(); else setError(r.message);
  };

  return (
    <Drawer title={(isNew ? '添加' : '编辑') + '：' + def.label} onClose={onClose} error={error || ''}
      footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={save}>{isNew ? '添加规则' : '保存规则'}</Button></>}>
      {def.hint && <p class="muted" style={{ marginTop: 0 }}>{def.hint}</p>}
      {def.fields.length ? (
        <div class="form">
          {def.fields.map(fd => <Control key={fd.key} fd={fd} choices={choices} value={form[fd.key]} onChange={v => setForm(f => Object.assign({}, f, { [fd.key]: v }))} />)}
        </div>
      ) : <p class="muted">这条规则没有可设置的参数。</p>}
      {draft.error && <p class="field-error" role="alert" style={{ marginTop: '12px' }}>{draft.error}</p>}
      <section class="section">
        <div class="section-head"><h3 class="section-title">实时预览</h3><span class="section-note">{scopeName}，尚未保存</span></div>
        <div class="panel panel-pad">
          {previewError ? <p class="field-error">{previewError}</p>
            : !preview ? <p class="muted">正在计算…</p>
            : preview.notDownloaded ? <p class="muted">该订阅尚未成功下载，暂无法预览。</p>
            : (
              <>
                <StepList preview={preview} current={isNew ? ops.length : index} />
                <h4 class="section-title" style={{ margin: '18px 0 8px' }}>处理前后对照</h4>
                <TraceList trace={preview.trace} limit={200} />
              </>
            )}
        </div>
      </section>
    </Drawer>
  );
}
