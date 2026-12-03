/** 复制按钮：复制后按钮本身显示「已复制」片刻。 */
import { useEffect, useState } from 'preact/hooks';
import { copyText } from './data.jsx';
import { Button } from './ui.jsx';

export function CopyButton({ text, label = '复制', size, variant, ariaLabel }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t); }, [done]);
  return (
    <Button size={size} variant={variant} icon={done ? 'check' : 'copy'} aria-label={ariaLabel} class={done ? 'is-done' : ''}
      onClick={async () => { await copyText(text, true); setDone(true); }}>
      {done ? '已复制' : label}
    </Button>
  );
}
