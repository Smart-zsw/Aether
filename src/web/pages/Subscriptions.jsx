import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago, daysLeft, expireText } from '../lib/format.js';
import { Usage } from '../components/Usage.jsx';
import { href, navigate, replace, useQuery } from '../lib/router.js';
import { Button, Empty, Kpi, LinkButton, Loading, PageHead, Pill, Section, Switch } from '../components/ui.jsx';
import { Menu, MenuItem, confirmDialog } from '../components/overlay.jsx';
import { flagged } from '../lib/flags.js';
import { autoUpdateText, subState } from '../lib/status.js';
import { SubForm } from './SubForm.jsx';

/** 确认后删除订阅；取消时返回 false，否则返回操作结果。 */
export async function removeSub(s) {
  return await confirmDialog({ title: '删除「' + s.name + '」？', text: '该机场写入 Surge 的 ' + s.nodes + ' 个节点会被移除，处理规则一并删除。', confirm: '删除', danger: true })
    && act('sub-remove', { id: s.id });
}

const TYPE_LIMIT = 2;

/**
 * 协议与地区标签：固定一行，按卡片实际宽度放下尽可能多的标签，其余合并为「+N」，悬停可查看。
 * 协议最多显示 2 个，保证地区标签有位置。先在隐藏的测量行里量出每个标签的宽度，再决定显示几个。
 */
function MixTags({ types, regions }) {
  const items = types.map(([k, n], i) => ({ key: 't' + k, type: true, k, n, over: i >= TYPE_LIMIT }))
    .concat(regions.map(([k, n]) => ({ key: 'r' + k, k, n })));
  const ref = useRef(null);
  const [fit, setFit] = useState(items.length);
  const sig = items.map(t => t.key + t.n).join();
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const row = box.querySelector('.tags-measure');
      const widths = [...row.children].map(c => c.offsetWidth);
      const more = widths.pop();
      const gap = parseFloat(getComputedStyle(row).columnGap) || 6;
      const room = box.clientWidth;
      const shown = items.filter(t => !t.over);
      let used = 0, n = 0;
      for (; n < shown.length; n++) {
        const w = used + (n ? gap : 0) + widths[n];
        const rest = items.length - n - 1;
        if (w + (rest ? gap + more : 0) > room) break;
        used = w;
      }
      setFit(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    // 国旗字体等字体加载完成后标签宽度会变，需要重新测量
    document.fonts.addEventListener('loadingdone', measure);
    return () => { ro.disconnect(); document.fonts.removeEventListener('loadingdone', measure); };
  }, [sig]);
  const tag = t => t.type ? <span key={t.key} class="tag-type">{t.k}</span> : <span key={t.key} class="tag-region">{flagged(t.k)} {t.n}</span>;
  const shown = items.filter(t => !t.over);
  const visible = shown.slice(0, fit);
  const rest = items.filter(t => !visible.includes(t));
  return (
    <div class="tags-fit" ref={ref}>
      <div class="tags">
        {visible.map(tag)}
        {rest.length > 0 && <span class="tag-region more" title={rest.map(t => t.k + ' ' + t.n).join('，')}>+{rest.length}</span>}
        {!items.length && <span class="muted small">尚无节点</span>}
      </div>
      <div class="tags tags-measure" aria-hidden="true">
        {shown.map(tag)}
        <span class="tag-region more">+{items.length}</span>
      </div>
    </div>
  );
}

const ratioOf = t => (t && t.total && t.used != null ? Math.min(1, t.used / t.total) : null);

export function WebsiteLink({ s }) {
  return <LinkButton size="sm" icon="external" href={s.website} target="_blank" rel="noopener noreferrer"
    title={s.website} aria-label={'打开「' + s.name + '」官网（新标签页）'}>官网</LinkButton>;
}

/** 订阅卡片：整张可点击进入详情（由名称链接铺满卡片实现），开关与按钮单独响应。 */
function SubCard({ s }) {
  const [level, text] = subState(s);
  const update = autoUpdateText(s);
  return (
    <article class={'card' + (s.enabled ? '' : ' off')}>
      <div>
        <div class="card-head">
          <div style={{ minWidth: 0 }}>
            <div class="card-title">
              <a href={href('subscriptions', s.id)}>{s.name}</a>
              <span class="muted small">{s.downloaded ? s.nodes + ' 个节点' : ''}</span>
              {level === 'warn' || level === 'bad' ? <Pill kind={level}>{text}</Pill> : null}
            </div>
            <div class="card-sub">{s.url}</div>
          </div>
          <Switch ariaLabel={(s.enabled ? '停用' : '启用') + '「' + s.name + '」'} checked={s.enabled} onChange={v => act('sub-enable', { id: s.id, enabled: v })} />
        </div>
        <MixTags types={s.types} regions={s.regions} />
        {s.enabled && s.error && <p class="card-error">{s.error}{s.downloaded ? '，Surge 中保留的是上次成功下载的节点' : ''}</p>}
        <div class="card-traffic"><Usage t={s.traffic} /></div>
      </div>
      <div class="card-foot">
        <span class="card-foot-meta">
          <span>{s.at ? ago(s.at) + '更新' : '尚未成功更新'}</span>
          <span title={update}>{update}</span>
        </span>
        <div class="card-actions">
          {s.website && <WebsiteLink s={s} />}
          <Button size="sm" icon="refresh" disabled={!s.enabled} onClick={() => act('sub-update', { id: s.id })}>更新</Button>
          <Menu button={{ size: 'sm', variant: 'ghost', title: '「' + s.name + '」的更多操作' }}>
            <MenuItem onClick={() => navigate('processing', 's.' + s.id)}>处理规则{s.ops ? '（' + s.ops + ' 条）' : ''}</MenuItem>
            <MenuItem danger onClick={() => removeSub(s)}>删除订阅</MenuItem>
          </Menu>
        </div>
      </div>
    </article>
  );
}

export function Subscriptions() {
  const res = useResource('subs');
  const [adding, setAdding] = useState(false);
  // 地址带 ?add 时打开添加表单，并去掉这个参数（已在本页时从搜索面板选择「添加机场订阅」也会触发）
  const query = useQuery();
  useEffect(() => {
    if ('add' in query) { setAdding(true); replace('subscriptions'); }
  }, [query]);
  const add = <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>添加订阅</Button>;
  return (
    <>
      <PageHead title="机场订阅" sub="节点经过处理规则并加上名称前缀后，写入 Surge 当前配置的 [Proxy] 段"
        actions={<><Button icon="refresh" onClick={() => act('sub-update-all')}>全部更新</Button>{add}</>} />
      <Loading res={res}>{d => {
        const on = d.subs.filter(s => s.enabled);
        const nodes = on.reduce((a, s) => a + s.nodes, 0);
        const tight = on.filter(s => ratioOf(s.traffic) != null).sort((a, b) => ratioOf(b.traffic) - ratioOf(a.traffic))[0];
        const soon = on.filter(s => s.traffic && s.traffic.expire).sort((a, b) => a.traffic.expire - b.traffic.expire)[0];
        const broken = on.filter(s => s.error).length;
        return d.subs.length ? (
          <>
            <div class="kpis">
              <Kpi label="已启用订阅" value={on.length} unit={'/ ' + d.subs.length} icon="subs" kind={broken ? 'bad' : ''}
                note={broken ? broken + ' 个下载失败' : '全部正常'} noteKind={broken ? 'bad' : 'ok'} />
              <Kpi label="节点总数" value={nodes} unit="个" icon="nodes" note="机场返回的原始节点，处理规则执行之前" />
              <Kpi label="流量用得最多" value={tight ? Math.round(ratioOf(tight.traffic) * 100) + '%' : '—'} icon="gauge"
                kind={tight && ratioOf(tight.traffic) >= 0.8 ? 'warn' : ''} note={tight ? '「' + tight.name + '」' : '机场未提供流量信息'} />
              <Kpi label="最近到期" value={soon ? expireText(soon.traffic.expire) : '—'} icon="calendar"
                kind={soon && daysLeft(soon.traffic.expire) <= 7 ? 'warn' : ''} note={soon ? '「' + soon.name + '」' : '机场未提供到期时间'} />
            </div>
            <Section title="订阅列表" note="启用、停用与删除会立即同步到 Surge">
              <div class="cards">{d.subs.map(s => <SubCard key={s.id} s={s} />)}</div>
            </Section>
          </>
        ) : (
          <div class="panel">
            <Empty title="还没有机场订阅" action={add}>{'添加机场提供的订阅地址，Aether 会下载并识别其中的节点，加上前缀写入 Surge' + (d.autoDefault.on ? '，并定时自动更新。' : '。')}</Empty>
          </div>
        );
      }}</Loading>
      {adding && res.data && <SubForm sub={null} autoDefault={res.data.autoDefault} onClose={() => setAdding(false)} />}
    </>
  );
}
