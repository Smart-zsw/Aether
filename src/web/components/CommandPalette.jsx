/**
 * 全局搜索（⌘K / Ctrl+K）：页面、常用操作、机场订阅与已写入 Surge 的节点。
 * 上下方向键选择，回车执行，Esc 关闭。
 */
import { Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { act, get } from '../lib/api.js';
import { useFocusOnMount } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { copyText } from './data.jsx';
import { flagged } from '../lib/flags.js';
import { Icon } from './icons.jsx';
import { useLayer } from './overlay.jsx';

const PAGES = [['', '总览', 'overview'], ['subscriptions', '机场订阅', 'subs'], ['processing', '节点处理', 'process'], ['clients', '客户端订阅', 'clients'], ['publish', '发布', 'publish'], ['settings', '设置', 'settings']];
const NODE_LIMIT = 40;

export function CommandPalette({ overview, onClose, onActivity }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [nodes, setNodes] = useState([]);
  const list = useRef(null);
  const input = useRef(null);
  useLayer(onClose);
  useFocusOnMount(input);
  useEffect(() => { get('nodes').then(d => setNodes(d.nodes), () => {}); }, []);
  // 节点的搜索串只在节点列表到达时算一次，不必每输入一个字都重新拼接、转小写
  const nodeKeys = useMemo(() => nodes.map(n => [(n.name + ' ' + n.type).toLowerCase(), n]), [nodes]);

  const items = useMemo(() => {
    const run = fn => () => { onClose(); fn(); };
    const all = PAGES.map(([id, label, icon]) => ({ group: '页面', label, icon, keys: id, run: run(() => navigate(id)) }))
      .concat([
        { group: '操作', label: '添加机场订阅', icon: 'plus', run: run(() => navigate('subscriptions', { add: '' })) },
        { group: '操作', label: '更新全部订阅', icon: 'refresh', run: run(() => act('sub-update-all')) },
        { group: '操作', label: '立即生成并发布', icon: 'publish', run: run(() => act('regen')) },
        { group: '操作', label: '查看活动记录', icon: 'activity', run: run(onActivity) },
      ])
      .concat(((overview && overview.targets) || []).filter(t => t.url).map(t => ({ group: '操作', label: '复制 ' + t.title + ' 订阅地址', icon: 'copy', keys: t.file, run: run(() => copyText(t.url)) })))
      .concat(((overview && overview.subs) || []).map(s => ({ group: '机场订阅', label: s.name, hint: s.nodes + ' 个节点', icon: 'subs', keys: s.url, run: run(() => navigate('subscriptions', s.id)) })));
    const k = q.trim().toLowerCase();
    const match = it => !k || (it.label + ' ' + (it.keys || '') + ' ' + (it.hint || '')).toLowerCase().includes(k);
    const found = all.filter(match);
    if (k) {
      const hits = nodeKeys.filter(([key]) => key.includes(k)).slice(0, NODE_LIMIT).map(([, n]) => n);
      for (const n of hits) {
        found.push({ group: '节点', label: n.name, hint: n.type, icon: 'clients', run: run(() => (n.sub ? navigate('subscriptions', n.sub) : navigate('processing'))) });
      }
    }
    return found;
  }, [q, nodeKeys, overview]);

  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => {
    const el = list.current && list.current.querySelector('[aria-selected="true"]');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const onKey = e => {
    // 输入法正在组字时的回车用于上屏（Safari 报 keyCode 229），不执行选中项
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) items[sel].run(); }
  };

  let lastGroup = '';
  return (
    <div class="palette-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="palette" role="dialog" aria-modal="true" aria-label="搜索">
        <div class="palette-input">
          <Icon name="search" />
          <input ref={input} value={q} placeholder="搜索页面、操作、机场或节点" onInput={e => setQ(e.currentTarget.value)} onKeyDown={onKey}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[sel] ? 'pi-' + sel : undefined} />
          <kbd>Esc</kbd>
        </div>
        <ul class="palette-list" id="palette-list" role="listbox" ref={list}>
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? (lastGroup = it.group) : null;
            return (
              <Fragment key={i}>
                {head && <li class="palette-group" role="presentation">{head}</li>}
                <li id={'pi-' + i} role="option" aria-selected={i === sel ? 'true' : 'false'} class="palette-item" onMouseMove={() => setSel(i)} onClick={it.run}>
                  <Icon name={it.icon} /><span class="palette-label">{flagged(it.label)}</span>{it.hint && <span class="palette-hint">{it.hint}</span>}
                </li>
              </Fragment>
            );
          })}
          {!items.length && <li class="palette-empty">没有匹配「{q}」的结果</li>}
        </ul>
      </div>
    </div>
  );
}
