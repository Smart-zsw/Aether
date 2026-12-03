/** 活动记录：订阅更新、写入 Surge、发布、登录与设置变更，最新的在前。 */
import { useState } from 'preact/hooks';
import { useResource } from '../lib/hooks.js';
import { dateTime } from '../lib/format.js';
import { Drawer } from './overlay.jsx';
import { Button, Empty, Loading, Segmented } from './ui.jsx';

const LEVEL = { info: ['ok', '信息'], warn: ['warn', '警告'], error: ['bad', '错误'] };

export function ActivityDrawer({ onClose }) {
  const res = useResource('events');
  const [level, setLevel] = useState('all');
  return (
    <Drawer title="活动记录" onClose={onClose}>
      <div class="activity-tools">
        <Segmented label="级别" value={level} onChange={setLevel} options={[['all', '全部'], ['warn', '警告与错误'], ['error', '仅错误']]} />
        <Button size="sm" variant="ghost" icon="refresh" onClick={res.reload}>刷新</Button>
      </div>
      <Loading res={res}>{d => {
        const list = d.events.filter(e => level === 'all' || (level === 'warn' ? e.level !== 'info' : e.level === 'error'));
        if (!list.length) return <div class="panel"><Empty title={d.events.length ? '没有符合条件的记录' : '还没有活动记录'}>订阅更新、写入 Surge、发布与登录等事件会记录在这里，保留最近 200 条。</Empty></div>;
        return (
          <ol class="activity panel">
            {list.map((e, i) => (
              <li key={i} class={'activity-item lv-' + e.level}>
                <span class="activity-dot" aria-label={LEVEL[e.level][1]} />
                <div class="activity-body">
                  <div class="activity-text">{e.text}</div>
                  <div class="activity-meta"><span class="tag">{e.source}</span><time>{dateTime(e.t)}</time></div>
                </div>
              </li>
            ))}
          </ol>
        );
      }}</Loading>
    </Drawer>
  );
}
