/**
 * 国旗显示：系统不一定能显示国旗 emoji。Windows 完全不显示（只显示两个字母），
 * 地区设为中国大陆的苹果设备不显示 🇹🇼。在画布上试画并检查是否为彩色来判断；
 * 显示不了时改用内嵌的 Twemoji 国旗字体（样式见 styles.css 的 .flag-font 与 .flag-emoji）。
 */
import { h } from 'preact';

const FLAG_RE = /([\u{1F1E6}-\u{1F1FF}]{2})/u;
const FLAG_SPLIT = /([\u{1F1E6}-\u{1F1FF}]{2})/gu;
const cache = new Map();
let ctx = null;

/** 用系统字体把国旗画到画布上：彩色像素说明系统显示了国旗；字母或空框都是单色的。 */
function renders(flag) {
  if (cache.has(flag)) return cache.get(flag);
  let ok = true;
  try {
    if (!ctx) {
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.font = '24px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#000';
    }
    ctx.clearRect(0, 0, 32, 32);
    ctx.fillText(flag, 2, 2);
    const px = ctx.getImageData(0, 0, 32, 32).data;
    ok = false;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 64 && Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) > 48) { ok = true; break; }
    }
  } catch (e) { ok = true; }
  cache.set(flag, ok);
  return ok;
}

/** 系统整体不显示国旗时，整个页面（包括输入框与等宽文字）的国旗字符都改用内嵌字体。 */
export function setupFlagFont() {
  if (!renders('\u{1F1FA}\u{1F1F8}')) document.documentElement.classList.add('flag-font');
}

/** 国旗对应的地区代码，如 🇹🇼 → TW。 */
export const flagCode = flag => Array.from(flag, c => String.fromCharCode(c.codePointAt(0) - 0x1f1e6 + 65)).join('');

/** 返回可直接渲染的内容：系统显示不了的单个国旗用内嵌字体显示。 */
export function flagged(text) {
  const s = String(text == null ? '' : text);
  if (!FLAG_RE.test(s)) return s;
  return s.split(FLAG_SPLIT).map((part, i) => (i % 2 === 1 && !renders(part)
    ? h('span', { key: i, class: 'flag-emoji', title: flagCode(part) }, part)
    : part));
}
