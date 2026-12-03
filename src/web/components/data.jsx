/** 数据展示：复制框与二维码。 */
import { useState } from 'preact/hooks';
import { qrMatrix } from '../../util/qr.js';
import { toast } from '../lib/toast.js';
import { CopyButton } from './CopyButton.jsx';

export async function copyText(text, quiet) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  if (!quiet) toast('已复制');
}

export function CopyField({ value, label }) {
  return (
    <div class="copy">
      <span class="copy-text" title={value}>{value}</span>
      <CopyButton text={value} ariaLabel={label ? '复制' + label : '复制'} />
    </div>
  );
}

export function QrCode({ text, size = 168 }) {
  const q = qrMatrix(text);
  if (!q) return <p class="muted small">内容过长，无法生成二维码</p>;
  const n = q.length + 8;
  let d = '';
  for (let y = 0; y < q.length; y++) for (let x = 0; x < q.length; x++) if (q[y][x]) d += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z';
  return (
    <svg viewBox={'0 0 ' + n + ' ' + n} width={size} height={size} shape-rendering="crispEdges" role="img" aria-label="二维码">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
