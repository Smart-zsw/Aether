/** 当前页面的标题、说明、返回链接与主要操作，由页面设置，显示在顶栏。 */
let current = { title: '', sub: '', back: null, actions: null };
const listeners = new Set();

export function setPageHead(h) {
  current = Object.assign({ title: '', sub: '', back: null, actions: null }, h);
  listeners.forEach(f => f(current));
}

export function onPageHead(f) { listeners.add(f); return () => listeners.delete(f); }
export const pageHead = () => current;
