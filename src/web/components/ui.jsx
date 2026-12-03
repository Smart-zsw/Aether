/** 基础控件。 */
import { useEffect, useState } from 'preact/hooks';
import { setPageHead } from '../lib/page.js';
import { Icon } from './icons.jsx';

/**
 * 按钮。onClick 返回 Promise 时，执行期间显示加载状态并禁止重复点击。
 * variant：primary、danger、ghost；size：sm。
 */
export function Button({ variant, size, icon, iconOnly, children, onClick, disabled, type = 'button', title, solid, ...rest }) {
  const [busy, setBusy] = useState(false);
  const cls = ['btn', variant && 'btn-' + variant, solid && 'btn-solid', size && 'btn-' + size, iconOnly && 'btn-icon', rest.class].filter(Boolean).join(' ');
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
export function Segmented({ value, options, onChange, label }) {
  return (
    <div class="segmented" role="group" aria-label={label}>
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

export function Notice({ kind = 'info', children }) {
  return (
    <div class={'notice ' + (kind === 'info' ? '' : kind)} role={kind === 'bad' ? 'alert' : undefined}>
      <Icon name={kind === 'info' ? 'info' : 'warn'} />
      <div>{children}</div>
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
  return <div class="skeleton" aria-busy="true" aria-label="正在加载" />;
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

/** 统计卡片：标题、数值（可带单位）、说明与右侧图标。kind 决定图标颜色，noteKind 决定说明颜色；有 href 时整张卡片是链接。 */
export function Kpi({ label, value, unit, note, noteKind, icon, kind, href: to }) {
  const body = (
    <>
      <div>
        <div class="kpi-label">{label}</div>
        <div class="kpi-value">{value}{unit && <small>{unit}</small>}</div>
        {note && <div class={'kpi-note ' + (noteKind || '')} title={typeof note === 'string' ? note : undefined}>{note}</div>}
      </div>
      {icon && <div class={'kpi-icon ' + (kind || '')}><Icon name={icon} size={18} /></div>}
    </>
  );
  return to ? <a class="kpi" href={to}>{body}</a> : <div class="kpi">{body}</div>;
}

export function Row({ label, title, desc, children, end }) {
  return (
    <div class="row">
      {label && <div class="row-label">{label}</div>}
      <div class="row-main">
        {title && <div class="row-title">{title}</div>}
        {desc && <div class="row-desc">{desc}</div>}
        {children}
      </div>
      {end && <div class="row-end">{end}</div>}
    </div>
  );
}
