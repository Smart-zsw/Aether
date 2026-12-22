import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { get, onInvalidate, post } from './api.js';

/**
 * 各接口的共享条目：同一接口在多处使用时只请求一次、显示同一份数据；再次打开页面时先显示上次的数据，同时在后台重新获取。
 * inflight 为进行中的请求，subs 为使用它的组件的重新渲染函数。
 */
const entries = new Map();
function entryOf(path) {
  if (!entries.has(path)) entries.set(path, { data: null, error: null, inflight: null, subs: new Set() });
  return entries.get(path);
}

/** 获取数据。fresh 为真时不沿用进行中的请求（它可能在数据变化之前发出），其结果也会被丢弃。 */
function load(path, fresh) {
  const e = entryOf(path);
  if (e.inflight && !fresh) return e.inflight;
  const done = (data, error) => {
    if (e.inflight !== p) return;
    e.inflight = null;
    // 内容没有变化时沿用原对象，依赖它的预览不必重新计算
    if (data && e.data && JSON.stringify(data) === JSON.stringify(e.data)) data = e.data;
    if (data === e.data && error === e.error) return;
    Object.assign(e, { data, error });
    e.subs.forEach(f => f());
  };
  // 内容已不存在（404）时丢弃旧数据，其他错误保留旧数据
  const p = get(path).then(data => done(data, null), error => done(error.status === 404 ? null : e.data, error));
  e.inflight = p;
  return p;
}
// 只重新获取正在使用的；其余的丢弃进行中的结果，下次使用时再获取
onInvalidate(() => Promise.all(Array.from(entries, ([path, e]) => {
  if (e.subs.size) return load(path, true);
  e.inflight = null;
})));

/** 使用接口数据，数据变化（invalidate）时自动重新获取。返回 {data, error, reload}。 */
export function useResource(path) {
  const [, render] = useState(null);
  const e = entryOf(path);
  const { data, error } = e;
  useEffect(() => {
    const update = () => render({});
    e.subs.add(update);
    // 渲染之后、订阅之前数据可能已经到达
    if (e.data !== data || e.error !== error) update();
    load(path);
    return () => e.subs.delete(update);
  }, [path]);
  return { data, error, reload: () => load(path, true) };
}

/** 连续改动（输入、逐步调整顺序）停下这么久（毫秒）后才重新计算预览。 */
const PREVIEW_DELAY = 350;

/**
 * 按规则列表计算处理结果的预览。首次立即计算，之后 ops 变化时等改动停下来再计算，期间保留上一次的结果并标为 busy；
 * ops 为 null 时不计算。
 */
export function usePreview(scope, ops) {
  const [state, setState] = useState({ ops: null, data: null, error: '' });
  const started = useRef(false);
  useEffect(() => {
    if (!ops) return;
    let live = true;
    const run = () => post('preview', { scope, ops }).then(
      data => { if (live) setState({ ops, data, error: '' }); },
      e => { if (live) setState(s => ({ ops, data: s.data, error: e.message })); },
    );
    const timer = setTimeout(run, started.current ? PREVIEW_DELAY : 0);
    started.current = true;
    return () => { live = false; clearTimeout(timer); };
  }, [scope, ops]);
  return { data: state.data, error: state.error, busy: !!ops && state.ops !== ops };
}

/**
 * 长列表的各行：先显示前 limit 项，可展开其余。返回 {rows, rest, showAll}，配合 ShowMore 使用。
 * view 为当前的筛选条件，展开只对当时的条件有效。list 需保持引用稳定（来自接口数据或 useMemo），row(项, 序号) 只能依赖该项：
 * 各行只在列表变化时生成，页面因其他原因重新渲染时整段跳过。
 */
export function useRows(list, limit, view, row) {
  const [opened, setOpened] = useState(null);
  const open = opened === view;
  const rows = useMemo(() => (open ? list : list.slice(0, limit)).map(row), [list, open]);
  return { rows, rest: list.length - rows.length, showAll: () => setOpened(view) };
}

/** 包装异步操作：执行期间 busy 为真，重复调用（连按回车、连点）会被忽略并返回 {ok: false}。返回 [busy, run]。 */
export function useBusy(fn) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = async (...args) => {
    if (lock.current) return { ok: false };
    lock.current = true;
    setBusy(true);
    try { return await fn(...args); } finally { lock.current = false; setBusy(false); }
  };
  return [busy, run];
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
