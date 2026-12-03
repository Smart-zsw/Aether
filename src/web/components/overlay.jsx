/** 抽屉、对话框、操作提示与弹出菜单。 */
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { onToast } from '../lib/toast.js';
import { useDismiss } from '../lib/hooks.js';
import { Button } from './ui.jsx';
import { Icon } from './icons.jsx';

/** 打开中的浮层，后打开的在后。Esc 只交给最上层处理，下面的弹窗、抽屉不会被一起关掉。 */
const layers = [];

/**
 * 注册一个浮层。onEscape 为 null 表示由浏览器自己处理 Esc（原生 <dialog>），这里只占住最上层的位置。
 */
export function useLayer(onEscape) {
  const cb = useRef(onEscape);
  cb.current = onEscape;
  useEffect(() => {
    const token = {};
    layers.push(token);
    const onKey = e => {
      if (e.key !== 'Escape' || e.defaultPrevented || layers[layers.length - 1] !== token || !cb.current) return;
      e.preventDefault();
      cb.current();
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); const i = layers.indexOf(token); if (i >= 0) layers.splice(i, 1); };
  }, []);
}

/** 右侧抽屉。打开时锁定页面滚动，Esc 关闭，焦点移入抽屉，关闭后还给触发者。 */
export function Drawer({ title, onClose, children, footer, error }) {
  const ref = useRef(null);
  useLayer(onClose);
  useEffect(() => {
    const prev = document.activeElement;
    document.body.style.overflow = 'hidden';
    const first = ref.current && ref.current.querySelector('input, select, textarea, button:not(.drawer-close)');
    if (first) first.focus();
    return () => { document.body.style.overflow = ''; if (prev && prev.focus) prev.focus(); };
  }, []);
  return (
    <div class="drawer-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="drawer" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div class="drawer-head">
          <h2 class="drawer-title">{title}</h2>
          <Button class="drawer-close" variant="ghost" iconOnly icon="x" title="关闭" onClick={onClose} />
        </div>
        <div class="drawer-body">{children}</div>
        {footer && <div class="drawer-foot">{error && <span class="error" role="alert">{error}</span>}{footer}</div>}
      </div>
    </div>
  );
}

/** 居中弹窗（表单类）：Esc 或点击外部关闭，焦点移入弹窗，关闭后还给触发者。 */
export function Modal({ title, icon, onClose, children, footer, error, cls }) {
  const ref = useRef(null);
  useLayer(onClose);
  useEffect(() => {
    const prev = document.activeElement;
    document.body.style.overflow = 'hidden';
    const first = ref.current && ref.current.querySelector('input, select, textarea, .modal-body button');
    if (first) first.focus();
    return () => { document.body.style.overflow = ''; if (prev && prev.focus) prev.focus(); };
  }, []);
  return (
    <div class="modal-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={'modal ' + (cls || '')} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div class="modal-head">
          <h2 class="modal-title">{icon && <Icon name={icon} />}{title}</h2>
          <Button variant="ghost" iconOnly icon="x" title="关闭" onClick={onClose} />
        </div>
        <div class="modal-body">{children}</div>
        {footer && <div class="modal-foot">{error && <span class="error" role="alert">{error}</span>}{footer}</div>}
      </div>
    </div>
  );
}

/** 原生 <dialog> 模态框。 */
export function Dialog({ onClose, wide, children }) {
  const ref = useRef(null);
  useLayer(null);
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    const cancel = e => { e.preventDefault(); onClose(); };
    d.addEventListener('cancel', cancel);
    return () => d.removeEventListener('cancel', cancel);
  }, []);
  return <dialog class={'dialog' + (wide ? ' wide' : '')} ref={ref}>{children}</dialog>;
}

function ConfirmDialog({ title, text, confirm, danger, onDone }) {
  return (
    <Dialog onClose={() => onDone(false)}>
      <div class="dialog-body">
        <h2 class="dialog-title">{title}</h2>
        {text && <p class="dialog-text">{text}</p>}
      </div>
      <div class="dialog-foot">
        <Button onClick={() => onDone(false)}>取消</Button>
        <Button variant={danger ? 'danger' : 'primary'} solid={danger} onClick={() => onDone(true)} autofocus>{confirm}</Button>
      </div>
    </Dialog>
  );
}

/** 二次确认：返回 Promise<boolean>。 */
export function confirmDialog(opts) {
  return new Promise(resolve => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const done = v => { render(null, host); host.remove(); resolve(v); };
    render(<ConfirmDialog {...opts} onDone={done} />, host);
  });
}

export function Toasts() {
  const [list, setList] = useState([]);
  useEffect(() => onToast(t => {
    setList(l => l.concat(t).slice(-4));
    setTimeout(() => setList(l => l.filter(x => x.id !== t.id)), t.kind === 'bad' ? 6000 : 3500);
  }), []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map(t => <div key={t.id} class={'toast ' + t.kind}><Icon name={t.kind === 'bad' ? 'warn' : 'check'} />{t.message}</div>)}
    </div>
  );
}

/** 弹出菜单：trigger(open, toggle) 渲染触发按钮，children(close) 渲染菜单内容。 */
export function Menu({ trigger, children, align = 'left' }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const ref = useDismiss(open, close);
  return (
    <div class="menu-anchor" ref={ref}>
      {trigger(open, () => setOpen(o => !o))}
      {open && <MenuPanel align={align} close={close}>{children}</MenuPanel>}
    </div>
  );
}

/** 打开中的菜单内容；挂载期间占住浮层栈的最上层，Esc 只关闭菜单。 */
function MenuPanel({ align, close, children }) {
  useLayer(close);
  return <div class="menu" role="menu" style={align === 'right' ? { right: 0, top: '34px' } : { left: 0, top: '34px' }}>{children(close)}</div>;
}
