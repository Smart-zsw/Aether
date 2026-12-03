/** 外观：跟随系统、浅色或深色。保存在浏览器本地，设置后写到 <html data-theme>。 */
const KEY = 'aether.theme';
export const THEMES = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']];

export function getTheme() {
  try { return localStorage.getItem(KEY) || 'system'; } catch (e) { return 'system'; }
}

export function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
}

export function setTheme(t) {
  try { localStorage.setItem(KEY, t); } catch (e) { /* 无法保存时只在本次生效 */ }
  applyTheme(t);
}
