/**
 * 基于 location.hash 的路由：#/subscriptions/<id>?add → 路径 ['subscriptions', '<id>']、参数 {add: ''}。
 * 位置在模块里只保存一份、只监听一次 hashchange，各组件订阅它。
 */
import { useEffect, useState } from 'preact/hooks';
import { parseForm } from '../../util/form.js';

const decode = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };

function read() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  return { parts: (path || '').split('/').filter(Boolean).map(decode), query: parseForm(qs || '') };
}

let loc = read();
const subscribers = new Set();
function update() {
  const prev = loc;
  loc = read();
  // 只有路径变化（换页）才回到顶部，只改参数时保持位置
  if (prev.parts.join('/') !== loc.parts.join('/')) window.scrollTo(0, 0);
  subscribers.forEach(f => f(loc));
}
window.addEventListener('hashchange', update);

/** 当前地址：{parts, query}，变化时重新渲染。 */
function useLocation() {
  const [v, set] = useState(loc);
  useEffect(() => { subscribers.add(set); set(loc); return () => subscribers.delete(set); }, []);
  return v;
}

/** 路径各段。 */
export const useRoute = () => useLocation().parts;

/** 地址中的参数（? 之后的部分）。 */
export const useQuery = () => useLocation().query;

/** 页面地址；query 为可选的参数对象，值为空串时只写参数名（如 ?add）。 */
export const href = (...parts) => {
  const query = parts.length && parts[parts.length - 1] && typeof parts[parts.length - 1] === 'object' ? parts.pop() : null;
  const qs = query ? Object.keys(query).map(k => encodeURIComponent(k) + (query[k] === '' ? '' : '=' + encodeURIComponent(query[k]))).join('&') : '';
  return '#/' + parts.filter(p => p != null && p !== '').map(encodeURIComponent).join('/') + (qs ? '?' + qs : '');
};
export const navigate = (...parts) => { location.hash = href(...parts).slice(1); };

/** 替换当前地址（不产生历史记录，也不触发 hashchange），并通知订阅者。 */
export const replace = (...parts) => { history.replaceState(null, '', href(...parts)); update(); };
