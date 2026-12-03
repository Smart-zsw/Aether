import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { get, onInvalidate } from './api.js';

/**
 * 加载接口数据。数据变化（invalidate）时自动重新获取，重新获取期间保留旧数据，避免页面闪烁。
 * 返回 {data, error, loading, reload}。
 */
export function useResource(path) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const load = useCallback(() => {
    const id = ++seq.current;
    setState(s => ({ ...s, loading: true }));
    get(path).then(
      data => { if (id === seq.current) setState({ data, error: null, loading: false }); },
      error => { if (id === seq.current) setState(s => ({ data: s.data, error, loading: false })); },
    );
  }, [path]);
  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    load();
    return onInvalidate(load);
  }, [load]);
  return Object.assign({}, state, { reload: load });
}

/** 防抖后的值。 */
export function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** 点击外部时关闭弹出层（Esc 由浮层栈 useLayer 处理）。 */
export function useDismiss(open, close) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (ref.current && !ref.current.contains(e.target)) close(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);
  return ref;
}

/** 挂载后让 ref 指向的元素获得焦点（on 为假时不处理）：后插入页面的元素，浏览器不会处理 autofocus 属性。 */
export function useFocusOnMount(ref, on = true) {
  useEffect(() => { if (on && ref.current) ref.current.focus(); }, []);
}

/** 定时重新渲染（用于「x 分钟前」这类相对时间）。 */
export function useTick(ms) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set(x => x + 1), ms); return () => clearInterval(t); }, [ms]);
}
