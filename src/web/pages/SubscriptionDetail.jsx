import { useMemo, useState } from 'preact/hooks';
import { AUTO_UA, presetName } from '../../subscriptions/ua.js';
import { act } from '../lib/api.js';
import { useResource, useRows } from '../lib/hooks.js';
import { ago, dateTime } from '../lib/format.js';
import { Usage, usageInfo } from '../components/Usage.jsx';
import { href, navigate } from '../lib/router.js';
import { Button, Empty, Kpi, LinkButton, Loading, Notice, PageHead, Row, Section, ShowMore, Switch } from '../components/ui.jsx';
import { Menu, MenuItem } from '../components/overlay.jsx';
import { flagged } from '../lib/flags.js';
import { autoUpdateText, subState } from '../lib/status.js';
import { SubForm } from './SubForm.jsx';
import { removeSub, WebsiteLink } from './Subscriptions.jsx';

const FORMAT = {
  clash: 'Clash YAML', 'sing-box': 'sing-box JSON', 'surge-profile': 'Surge 写法的完整配置', 'quantumult-x-profile': 'Quantumult X 完整配置',
  lines: '节点链接与单行写法', unknown: '未识别',
};
const formatName = f => (f.startsWith('base64/') ? 'Base64 编码的' + (FORMAT[f.slice(7)] || f.slice(7)) : FORMAT[f] || f || '—');

/** 按出现次数从多到少统计。 */
function tally(list) {
  const m = new Map();
  for (const k of list) if (k) m.set(k, (m.get(k) || 0) + 1);
  return Array.from(m).sort((a, b) => b[1] - a[1]);
}

/** 筛选标签行：有数据就显示（只有一种协议或地区时也显示，各订阅的版式保持一致）。 */
function FilterChips({ label, items, value, onChange }) {
  if (!items.length) return null;
  return (
    <div class="filter-chips" role="group" aria-label={label}>
      <span class="filter-label">{label}</span>
      {items.map(([k, n]) => (
        <button key={k} type="button" class="fchip" aria-pressed={value === k ? 'true' : 'false'} onClick={() => onChange(value === k ? '' : k)}>{flagged(k)}<span>{n}</span></button>
      ))}
    </div>
  );
}

const NODE_LIMIT = 200;

const nodeRow = (n, i) => (
  <tr key={i}>
    <td>{flagged(n.name)}</td>
    <td><span class="tag">{n.type}</span></td>
    <td class="hide-narrow muted nowrap">{n.region ? flagged(n.region) : '—'}</td>
    <td class="hide-narrow mono muted">{n.server}:{n.port}</td>
    <td>{n.info ? <span class="small muted">信息条目，不写入</span> : n.surgeSkip ? <span class="small tone-warn">不支持：{n.surgeSkip}</span> : <span class="small muted">支持</span>}</td>
  </tr>
);

function NodeTable({ nodes }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [region, setRegion] = useState('');
  const [onlyBad, setOnlyBad] = useState(false);
  const { types, regions, bad } = useMemo(() => {
    const real = nodes.filter(n => !n.info);
    return { types: tally(real.map(n => n.type)), regions: tally(real.map(n => n.region)), bad: real.filter(n => n.surgeSkip).length };
  }, [nodes]);
  const clear = () => { setQ(''); setType(''); setRegion(''); setOnlyBad(false); };
  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return nodes.filter(n => (!onlyBad || n.surgeSkip) && (!type || n.type === type) && (!region || n.region === region) && (!k || (n.name + ' ' + n.type + ' ' + n.server).toLowerCase().includes(k)));
  }, [nodes, q, onlyBad, type, region]);
  const { rows, ...more } = useRows(list, NODE_LIMIT, JSON.stringify([q, onlyBad, type, region]), nodeRow);
  return (
    <div class="panel">
      <div class="table-tools">
        <input class="input" type="search" placeholder="搜索名称、协议或服务器" aria-label="搜索节点" value={q} onInput={e => setQ(e.currentTarget.value)} />
        <Switch label={'只看 Surge 不支持的（' + bad + '）'} checked={onlyBad} disabled={!bad} onChange={setOnlyBad} />
        <span class="muted small" style={{ marginLeft: 'auto' }}>{list.length} / {nodes.length}</span>
      </div>
      {(types.length > 0 || regions.length > 0) && (
        <div class="table-filters">
          <FilterChips label="协议" items={types} value={type} onChange={setType} />
          <FilterChips label="地区" items={regions} value={region} onChange={setRegion} />
        </div>
      )}
      {!list.length ? <Empty title="没有符合条件的节点" action={<Button size="sm" onClick={clear}>清除筛选</Button>} /> : <div class="table-wrap">
        <table class="table">
          <thead><tr><th>节点（机场原名）</th><th>协议</th><th class="hide-narrow" title="地区筛选、旗帜与按地区排序依据的识别结果">识别地区</th><th class="hide-narrow">服务器</th><th>Surge</th></tr></thead>
          <tbody>
            {rows}
          </tbody>
        </table>
      </div>}
      <ShowMore {...more} />
    </div>
  );
}

export function SubscriptionDetail({ id }) {
  const res = useResource('subs/' + id);
  const [editing, setEditing] = useState(false);
  const back = { href: href('subscriptions'), label: '机场订阅' };
  return (
    <Loading res={res}>{s => {
      const sample = (s.nodeList.find(n => !n.info) || {}).name;
      const [level, state] = subState(s);
      const usage = usageInfo(s.traffic);
      return (
        <>
          <PageHead back={back} title={s.name} sub={s.url}
            actions={<>
              <Button icon="edit" onClick={() => setEditing(true)}>编辑</Button>
              <Menu button={{ title: '更多操作' }}>
                <MenuItem onClick={() => act('sub-enable', { id: s.id, enabled: !s.enabled })}>{s.enabled ? '停用订阅' : '启用订阅'}</MenuItem>
                <MenuItem danger onClick={async () => { const r = await removeSub(s); if (r && r.ok) navigate('subscriptions'); }}>删除订阅</MenuItem>
              </Menu>
              <Button icon="refresh" variant="primary" disabled={!s.enabled} onClick={() => act('sub-update', { id: s.id })}>立即更新</Button>
            </>} />
          {!s.enabled && (
            <Notice kind="warn">
              <div class="notice-row"><span>这个订阅已停用，它的节点不会写入 Surge。设置与处理规则都已保留。</span>
                <Button size="sm" icon="power" onClick={() => act('sub-enable', { id: s.id, enabled: true })}>启用</Button></div>
            </Notice>
          )}
          {s.enabled && s.error && <Notice kind="bad">最近一次下载失败：{s.error}{s.downloaded ? '。Surge 中保留的是上次成功下载的节点' : ''}</Notice>}
          <div class="kpis">
            <Kpi label="状态" value={state} icon={level === 'bad' ? 'warn' : 'check'} kind={level} note={autoUpdateText(s)} />
            <Kpi label="节点" value={s.nodes} unit="个" icon="nodes" note={s.parseErrorCount ? s.parseErrorCount + ' 行无法识别' : formatName(s.format)} noteKind={s.parseErrorCount ? 'warn' : ''} />
            <Kpi label="已用流量" value={usage.ratio == null ? '未知' : Math.round(usage.ratio * 100) + '%'} icon="gauge" note={usage.text} kind={usage.level} />
            <Kpi label="最近成功更新" value={s.at ? ago(s.at) : '—'} icon="clock" note={s.at ? dateTime(s.at) : '尚未成功下载'} />
          </div>
          <Section title="订阅设置" actions={s.website && <WebsiteLink s={s} />}>
            <div class="panel">
              <Row label="流量与到期" end={<Button size="sm" onClick={() => setEditing(true)}>修改</Button>}><Usage t={s.traffic} /></Row>
              <Row label="识别的格式">{formatName(s.format)}</Row>
              <Row label="下载身份">
                {s.uaPreset === AUTO_UA ? '自动' + (s.uaUsed ? '，最近一次以 ' + presetName(s.uaUsed) + ' 身份成功下载' : '') : presetName(s.uaPreset)}
                <div class="row-desc mono">{s.uaString}</div>
              </Row>
              {s.hosts.count > 0 && (
                <Row label="专用解析" end={<Switch ariaLabel="写入专用解析" checked={s.hosts.on} onChange={v => act('sub-hosts', { id: s.id, enabled: v })} />}>
                  订阅附带 {s.hosts.count} 条，{s.hosts.on ? '写入 Surge 的 [Host] ' + s.hosts.written.length + ' 条' : '已关闭'}
                  <div class="row-desc">只为已写入 Surge 的节点域名添加解析，不更改全局 DNS。关闭后，部分线路可能无法连接。</div>
                  {s.hosts.error && <div class="row-desc tone-bad">写入失败：{s.hosts.error}</div>}
                  {s.hosts.on && s.hosts.written.map(x => <div key={x.host} class="row-desc"><span class="mono">{x.host} = {x.value}</span>（{x.kind}）</div>)}
                  {s.hosts.on && s.hosts.skipped.map(x => <div key={x.host} class="row-desc tone-warn"><span class="mono">{x.host}</span> 未写入：{x.reason}</div>)}
                </Row>
              )}
              <Row label="机场标识" end={<LinkButton size="sm" href={href('processing')}>设置格式</LinkButton>}>{s.tagText ? <b>{s.tagText}</b> : <span class="muted">不加</span>}</Row>
              <Row label="处理规则" end={<LinkButton size="sm" href={href('processing', 's.' + s.id)}>编辑规则</LinkButton>}>
                {s.ops ? s.ops + ' 条' : '暂无'}
                <div class="row-desc">作用于机场原名，在全局规则之前执行。信息条目的筛选在全局规则中设置。</div>
              </Row>
            </div>
          </Section>
          {s.parseErrors.length > 0 && (
            <Section title="无法识别的内容" note={s.parseErrorCount + ' 行'}>
              <div class="panel table-wrap"><table class="table"><tbody>
                {s.parseErrors.map((e, i) => <tr key={i}><td class="mono">{e.text || '—'}</td><td class="muted">{e.reason}</td></tr>)}
              </tbody></table></div>
            </Section>
          )}
          <Section title="节点" note="机场返回的原始节点，处理规则执行之前">
            {s.nodeList.length ? <NodeTable nodes={s.nodeList} /> : <div class="panel"><Empty title="暂无节点">下载成功后，机场返回的节点会列在这里。</Empty></div>}
          </Section>
          {editing && <SubForm sub={Object.assign({}, s, { sample })} autoDefault={s.autoDefault} onClose={() => setEditing(false)} />}
        </>
      );
    }}</Loading>
  );
}
