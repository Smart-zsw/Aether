/** 抽屉、对话框、操作提示与弹出菜单。 */
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { onToast } from '../lib/toast.js';
import { composing } from '../lib/keys.js';
import { useDismiss } from '../lib/hooks.js';
import { Button } from './ui.jsx';
import { Icon } from './icons.jsx';

/** 打开中的浮层，后打开的在后。Esc 只交给最上层处理，下面的弹窗、抽屉不会被一起关掉。 */
const layers = [];

/**
 * 注册一个浮层。onEscape 为 null 表示由浏览器自己处理 Esc（原生 <dialog>），这里只占住最上层的位置；
 * onTab 在最上层收到 Tab 键时调用。
 */
export function useLayer(onEscape, onTab) {
  const cb = useRef({});
  cb.current = { Escape: onEscape, Tab: onTab };
  useEffect(() => {
    const token = {};
    layers.push(token);
    const onKey = e => {
      const f = cb.current[e.key];
      if (!f || e.defaultPrevented || composing(e) || layers[layers.length - 1] !== token) return;
      if (e.key === 'Escape') e.preventDefault();
      f(e);
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); const i = layers.indexOf(token); if (i >= 0) layers.splice(i, 1); };
  }, []);
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

/** 模态浮层的共同行为：Esc 关闭，锁定页面滚动，Tab 只在浮层内循环；打开时焦点移到第一个输入框（没有时为内容区的第一个按钮），关闭后还给触发者。 */
export function useModal(ref, onClose) {
  useLayer(onClose, e => {
    const all = [...ref.current.querySelectorAll(FOCUSABLE)].filter(x => x.getClientRects().length);
    if (!all.length) return;
    const i = all.indexOf(document.activeElement);
    const next = e.shiftKey ? (i <= 0 ? all.length - 1 : null) : (i < 0 || i === all.length - 1 ? 0 : null);
    if (next != null) { e.preventDefault(); all[next].focus(); }
  });
  useEffect(() => {
    const prev = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const el = ref.current.querySelector('input, select, textarea') || ref.current.querySelector('.sheet-body button');
    if (el) el.focus();
    return () => { document.body.style.overflow = overflow; if (prev && prev.focus) prev.focus(); };
  }, []);
}

/** 抽屉与弹窗共用的结构：遮罩、标题栏、内容与底部操作；点击遮罩关闭。kind 为 drawer 或 modal，决定位置与外形。 */
function Sheet({ kind, cls, title, icon, onClose, children, footer, error }) {
  const ref = useRef(null);
  useModal(ref, onClose);
  return (
    <div class={'overlay ' + kind + '-wrap'} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={['sheet', kind, cls].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div class="sheet-head">
          <h2 class="sheet-title">{icon && <Icon name={icon} />}{title}</h2>
          <Button variant="ghost" iconOnly icon="x" title="关闭" onClick={onClose} />
        </div>
        <div class="sheet-body">{children}</div>
        {footer && <div class="sheet-foot">{error && <span class="error" role="alert">{error}</span>}{footer}</div>}
      </div>
    </div>
  );
}

/** 右侧抽屉。 */
export const Drawer = props => <Sheet kind="drawer" {...props} />;
/** 居中弹窗。 */
export const Modal = props => <Sheet kind="modal" {...props} />;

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
  // 移除之前先关闭，浏览器才会把焦点还给打开它的元素；清理须同步执行（useEffect 的清理在移除之后）
  useLayoutEffect(() => { const d = ref.current; return () => d.close(); }, []);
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

/** 表单浮层的关闭函数：value 为表单内容，与打开时不同则先确认，避免误按 Esc 或误点外部丢失输入。 */
export function useGuardedClose(value, onClose) {
  const now = JSON.stringify(value);
  const [saved] = useState(now);
  return async () => {
    if (now === saved || await confirmDialog({ title: '放弃未保存的内容？', text: '关闭后，刚才填写的内容不会保留。', confirm: '放弃', danger: true })) onClose();
  };
}

export function Toasts() {
  const [list, setList] = useState([]);
  const drop = id => setList(l => l.filter(x => x.id !== id));
  useEffect(() => onToast(t => {
    setList(l => l.concat(t).slice(-4));
    setTimeout(() => drop(t.id), t.kind === 'bad' ? 8000 : 3500);
  }), []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map(t => (
        <div key={t.id} class={'toast ' + t.kind}>
          <Icon name={t.kind === 'bad' ? 'warn' : 'check'} /><span>{t.message}</span>
          {t.kind === 'bad' && <Button size="sm" variant="ghost" iconOnly icon="x" title="关闭提示" onClick={() => drop(t.id)} />}
        </div>
      ))}
    </div>
  );
}

/**
 * 弹出菜单，右缘与触发按钮对齐。button 为触发按钮的参数（同 Button，text 为文字；不写时是「更多」图标按钮），内容由 MenuItem 组成，选择任一项后关闭。
 */
export function Menu({ button: { text, ...button }, children }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const ref = useDismiss(open, close);
  return (
    <div class="menu-anchor" ref={ref}>
      <Button icon="more" iconOnly={!text} {...button} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>{text}</Button>
      {open && <MenuPanel anchor={ref} close={close}>{children}</MenuPanel>}
    </div>
  );
}

export function MenuItem({ icon, danger, disabled, title, onClick, children }) {
  return (
    <button type="button" role="menuitem" class={'menu-item' + (danger ? ' danger' : '')} disabled={disabled} title={title} onClick={onClick}>
      {icon && <Icon name={icon} size={14} />}{children}
    </button>
  );
}

const ITEMS = '[role="menuitem"]:not(:disabled)';

/**
 * 打开中的菜单内容；挂载期间占住浮层栈的最上层，Esc 只关闭菜单。上下方向键、Home、End 移动，Tab 关闭。
 * 下方放不下而上方更宽裕时向上展开，仍放不下时在菜单内滚动。
 */
function MenuPanel({ anchor, close, children }) {
  const ref = useRef(null);
  const [place, setPlace] = useState({});
  useLayer(close, close);
  // 清理必须在菜单移除之前同步执行（useEffect 的清理会推迟到绘制之后），否则已无法判断焦点原先是否在菜单内
  useLayoutEffect(() => {
    const panel = ref.current, trigger = anchor.current.firstElementChild;
    const a = anchor.current.getBoundingClientRect();
    const below = innerHeight - a.bottom - 12, above = a.top - 12;
    const up = panel.offsetHeight > below && above > below;
    setPlace({ up, max: Math.floor(up ? above : below) });
    panel.querySelector(ITEMS).focus({ preventScroll: true });
    return () => { if (panel.contains(document.activeElement)) trigger.focus(); };
  }, []);
  const onKey = e => {
    const items = [...ref.current.querySelectorAll(ITEMS)];
    const i = items.indexOf(document.activeElement), n = items.length;
    const to = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    items[to].focus();
  };
  return (
    <div class={'menu' + (place.up ? ' up' : '')} role="menu" ref={ref} onKeyDown={onKey} onClick={e => { if (e.target.closest(ITEMS)) close(); }} style={place.max ? { maxHeight: place.max + 'px' } : undefined}>
      {children}
    </div>
  );
}
