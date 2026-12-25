/** 基础控件。 */
import { useEffect, useState } from 'preact/hooks';
import { setPageHead } from '../lib/page.js';
import { Icon } from './icons.jsx';

/**
 * 按钮。onClick 返回 Promise 时，执行期间显示加载状态并禁止重复点击；操作由别处触发（如表单回车提交）时用 pending 传入执行状态。
 * 加载时按钮宽度不变：有图标的换成转圈，没有图标的把转圈叠在文字位置上。
 * variant：primary、soft、danger、ghost；size：sm。
 */
export function Button({ variant, size, icon, iconOnly, children, onClick, disabled, pending, type = 'button', title, solid, ...rest }) {
  const [running, setBusy] = useState(false);
  const busy = running || !!pending;
  const cls = ['btn', variant && 'btn-' + variant, solid && 'btn-solid', size && 'btn-' + size, iconOnly && 'btn-icon', busy && !icon && 'btn-covered', rest.class].filter(Boolean).join(' ');
  const click = async e => {
    if (!onClick || busy) return;
    const r = onClick(e);
    if (r && typeof r.then === 'function') {
      setBusy(true);
      try { await r; } finally { setBusy(false); }
    }
  };
  return (
    <button {...rest} type={type} class={cls} onClick={click} disabled={disabled || busy} title={title}
      aria-label={rest['aria-label'] || (iconOnly ? title : undefined)} aria-busy={busy ? 'true' : rest['aria-busy']}>
      {busy ? <span class="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      {!iconOnly && <span class="btn-label">{children}</span>}
    </button>
  );
}

export function LinkButton({ href, variant, size, icon, children, ...rest }) {
  const cls = ['btn', variant && 'btn-' + variant, size && 'btn-' + size].filter(Boolean).join(' ');
  return <a {...rest} class={cls} href={href}>{icon && <Icon name={icon} />}{children}</a>;
}

/**
 * 开关。点击后先显示新状态；onChange 返回 false、{ok: false} 或抛出（操作被取消或失败）时回到原状态，
 * 否则等数据刷新后以 checked 为准。
 */
export function Switch({ checked, onChange, label, ariaLabel, disabled, describedBy }) {
  const [shown, setShown] = useState(null);
  useEffect(() => setShown(null), [checked]);
  const change = async e => {
    const v = e.currentTarget.checked;
    setShown(v);
    let r;
    try { r = await onChange(v); } catch (err) { r = false; }
    if (r === false || (r && r.ok === false)) setShown(null);
  };
  return (
    <label class={'switch' + (disabled ? ' disabled' : '')}>
      <input type="checkbox" role="switch" checked={shown == null ? checked : shown} disabled={disabled} aria-label={ariaLabel} aria-describedby={describedBy} onChange={change} />
      <span class="switch-track" aria-hidden="true" />
      {label && <span>{label}</span>}
    </label>
  );
}

/** 分段选择。options = [[值, 文字], …]。 */
export function Segmented({ value, options, onChange, label, size }) {
  return (
    <div class={'segmented' + (size ? ' segmented-' + size : '')} role="group" aria-label={label}>
      {options.map(([v, t]) => <button type="button" key={v} aria-pressed={value === v ? 'true' : 'false'} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

export function Field({ label, hint, error, full, children, id }) {
  return (
    <div class={'field' + (full ? ' full' : '')}>
      {label && <label class="field-label" for={id}>{label}</label>}
      {children}
      {error ? <div class="field-error" role="alert">{error}</div> : hint ? <div class="field-hint">{hint}</div> : null}
    </div>
  );
}

const PILL = { ok: 'pill-ok', warn: 'pill-warn', bad: 'pill-bad', off: 'pill-off' };
export function Pill({ kind = 'off', children }) {
  return <span class={'pill ' + PILL[kind]}>{children}</span>;
}

export function Empty({ title, children, action }) {
  return (
    <div class="empty">
      <p class="empty-title">{title}</p>
      {children && <p class="empty-text">{children}</p>}
      {action}
    </div>
  );
}

/** 长列表末尾的展开按钮；rest 与 showAll 来自 useRows，没有更多时不显示。 */
export function ShowMore({ rest, showAll }) {
  return rest > 0 ? <div class="show-more"><Button size="sm" variant="ghost" onClick={showAll}>显示其余 {rest} 项</Button></div> : null;
}

export function Notice({ kind = 'info', children }) {
  return (
    <div class={'notice ' + (kind === 'info' ? '' : kind)} role={kind === 'bad' ? 'alert' : undefined}>
      <Icon name={kind === 'info' ? 'info' : 'warn'} />
      <div>{children}</div>
    </div>
  );
}

/** 加载中的占位块；kpis 为真时上方加一行统计格的占位。 */
export function Skeleton({ kpis }) {
  return (
    <div class="skeleton" aria-busy="true" aria-label="正在加载">
      {kpis && <div class="skeleton-block" />}<div class="skeleton-block tall" />
    </div>
  );
}

/** 页面数据加载中的占位与加载失败的提示。 */
export function Loading({ res, children }) {
  if (res.data) return children(res.data);
  if (res.error) {
    return (
      <div class="panel load-error">
        <Notice kind="bad">{res.error.message}</Notice>
        <div style={{ marginTop: '12px' }}><Button onClick={res.reload} icon="refresh">重试</Button></div>
      </div>
    );
  }
  return <Skeleton kpis />;
}

/** 页面标题、说明、返回链接与主要操作：显示在顶栏，不占用内容区。 */
export function PageHead({ title, sub, actions, back }) {
  useEffect(() => { setPageHead({ title, sub, actions, back }); });
  useEffect(() => () => setPageHead({}), []);
  return null;
}

export function Section({ title, note, actions, children }) {
  return (
    <section class="section">
      <div class="section-head">
        <div>
          <h2 class="section-title">{title}</h2>
          {note && <p class="section-note">{note}</p>}
        </div>
        {actions && <div class="card-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** 统计格：图标与标题、数值（可带单位）、说明；同一行的几格由 .kpis 拼成一块。kind 决定图标颜色，noteKind 决定说明颜色；有 href 时整格是链接。 */
export function Kpi({ label, value, unit, note, noteKind, icon, kind, href: to }) {
  const body = (
    <>
      <div class={'kpi-label ' + (kind || '')}><Icon name={icon} size={15} />{label}</div>
      <div class="kpi-value">{value}{unit && <small>{unit}</small>}</div>
      {note && <div class={'kpi-note ' + (noteKind || '')} title={typeof note === 'string' ? note : undefined}>{note}</div>}
    </>
  );
  return to ? <a class="kpi" href={to}>{body}</a> : <div class="kpi">{body}</div>;
}

/**
 * 面板中的一行：lead 为行首的标记，label 为左侧固定宽度的名称，title 与 desc 为标题和说明，end 为右侧的操作，
 * below 为占满整行宽度的下方内容；wrap 为真时窄屏上操作换到下一行。
 */
export function Row({ lead, label, title, desc, children, end, below, wrap }) {
  // 标题下面还有内容时行较高，右侧操作对齐到标题
  const cls = ['row', label && 'labeled', title && children && 'top', below && 'has-below', wrap && 'wrap-end'].filter(Boolean).join(' ');
  return (
    <div class={cls}>
      {lead}
      {label && <div class="row-label">{label}</div>}
      <div class="row-main">
        {title && <div class="row-title">{title}</div>}
        {desc && <div class="row-desc">{desc}</div>}
        {children}
      </div>
      {end && <div class="row-end">{end}</div>}
      {below && <div class="row-below">{below}</div>}
    </div>
  );
}
