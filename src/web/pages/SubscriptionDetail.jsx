import { useMemo, useState } from 'preact/hooks';
import { AUTO_UA, presetName } from '../../subscriptions/ua.js';
import { act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago, dateTime, daysLeft, expiryOf } from '../lib/format.js';
import { Usage, usageInfo } from '../components/Usage.jsx';
import { href, navigate } from '../lib/router.js';
import { Button, Kpi, LinkButton, Loading, Notice, PageHead, Row, Section, Switch } from '../components/ui.jsx';
import { Menu, confirmDialog } from '../components/overlay.jsx';
import { flagged } from '../lib/flags.js';
import { autoUpdateText } from '../lib/status.js';
import { SubForm } from './SubForm.jsx';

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

function NodeTable({ nodes }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [region, setRegion] = useState('');
  const [onlyBad, setOnlyBad] = useState(false);
  const real = nodes.filter(n => !n.info);
  const types = useMemo(() => tally(real.map(n => n.type)), [nodes]);
  const regions = useMemo(() => tally(real.map(n => n.region)), [nodes]);
  const bad = real.filter(n => n.surgeSkip).length;
  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return nodes.filter(n => (!onlyBad || n.surgeSkip) && (!type || n.type === type) && (!region || n.region === region) && (!k || (n.name + ' ' + n.type + ' ' + n.server).toLowerCase().includes(k)));
  }, [nodes, q, onlyBad, type, region]);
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
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>节点（机场原名）</th><th>协议</th><th class="hide-narrow" title="地区筛选、旗帜与按地区排序依据的识别结果">识别地区</th><th class="hide-narrow">服务器</th><th>Surge</th></tr></thead>
          <tbody>
            {list.slice(0, 500).map((n, i) => (
              <tr key={i}>
                <td>{flagged(n.name)}</td>
                <td><span class="tag">{n.type}</span></td>
                <td class="hide-narrow muted nowrap">{n.region ? flagged(n.region) : '—'}</td>
                <td class="hide-narrow mono muted">{n.server}:{n.port}</td>
                <td>{n.info ? <span class="small muted">信息条目，不写入</span> : n.surgeSkip ? <span class="small" style={{ color: 'var(--warn)' }}>不支持：{n.surgeSkip}</span> : <span class="small muted">支持</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.length > 500 && <p class="muted small" style={{ padding: '0 14px 12px' }}>仅显示前 500 个，请用搜索缩小范围。</p>}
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
      const remove = async () => {
        if (await confirmDialog({ title: '删除「' + s.name + '」？', text: '该机场写入 Surge 的 ' + s.nodes + ' 个节点会被移除，处理规则一并删除。', confirm: '删除', danger: true })) {
          const r = await act('sub-remove', { id: s.id });
          if (r.ok) navigate('subscriptions');
        }
      };
      return (
        <>
          <PageHead back={back} title={s.name} sub={s.url}
            actions={<>
              <Button icon="edit" onClick={() => setEditing(true)}>编辑</Button>
              <Menu align="right" trigger={(open, toggle) => <Button iconOnly icon="more" title="更多操作" aria-haspopup="menu" aria-expanded={open} onClick={toggle} />}>
                {close => (
                  <>
                    <button type="button" role="menuitem" class="menu-item" onClick={() => { close(); act('sub-enable', { id: s.id, enabled: !s.enabled }); }}>{s.enabled ? '停用订阅' : '启用订阅'}</button>
                    <button type="button" role="menuitem" class="menu-item danger" onClick={() => { close(); remove(); }}>删除订阅</button>
                  </>
                )}
              </Menu>
              <Button icon="refresh" variant="primary" disabled={!s.enabled} onClick={() => act('sub-update', { id: s.id })}>立即更新</Button>
            </>} />
          {!s.enabled && (
            <Notice kind="warn">
              <div class="notice-row"><span>这个订阅已停用，它的节点不会写入 Surge。设置与处理规则都已保留。</span>
                <Button size="sm" icon="power" onClick={() => act('sub-enable', { id: s.id, enabled: true })}>启用</Button></div>
            </Notice>
          )}
          {s.enabled && s.error && <Notice kind="bad">最近一次下载失败：{s.error}。Surge 中保留的是上次成功下载的节点。</Notice>}
          <div class="kpis">
            <Kpi label="状态" value={!s.enabled ? '已停用' : s.error ? '下载失败' : s.downloaded ? '正常' : '未下载'} icon={s.enabled && s.error ? 'warn' : 'check'}
              kind={!s.enabled ? '' : s.error ? 'bad' : s.downloaded ? 'ok' : 'warn'} note={autoUpdateText(s)} />
            <Kpi label="节点" value={s.nodes} unit="个" icon="nodes" note={s.parseErrorCount ? s.parseErrorCount + ' 行无法识别' : formatName(s.format)} noteKind={s.parseErrorCount ? 'warn' : ''} />
            <Kpi label="已用流量" value={usageInfo(s.traffic).ratio == null ? '未知' : Math.round(usageInfo(s.traffic).ratio * 100) + '%'} icon="gauge"
              note={usageInfo(s.traffic).text} kind={usageInfo(s.traffic).level} />
            <Kpi label="最近成功更新" value={s.at ? ago(s.at) : '—'} icon="clock"  note={s.traffic && expiryOf(s.traffic) ? expiryOf(s.traffic) + (s.traffic.guessed ? '（未识别到到期时间）' : '') : s.at ? dateTime(s.at) : '尚未成功下载'}
              noteKind={s.traffic && s.traffic.expire && daysLeft(s.traffic.expire) <= 7 ? 'warn' : ''} />
          </div>
          <Section title="订阅设置">
            <div class="panel">
              <Row label="流量与到期" end={<a class="small" href="#" onClick={e => { e.preventDefault(); setEditing(true); }}>修改</a>}><Usage t={s.traffic} /></Row>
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
              <Row label="机场标识" end={<a class="small" href={href('processing')}>格式在全局规则中设置</a>}>{s.tagText ? <b>{s.tagText}</b> : <span class="muted">不加</span>}</Row>
            </div>
          </Section>
          {s.parseErrors.length > 0 && (
            <Section title="无法识别的内容" note={s.parseErrorCount + ' 行'}>
              <div class="panel table-wrap"><table class="table"><tbody>
                {s.parseErrors.map((e, i) => <tr key={i}><td class="mono">{e.text || '—'}</td><td class="muted">{e.reason}</td></tr>)}
              </tbody></table></div>
            </Section>
          )}
          <Section title="处理规则" actions={<LinkButton size="sm" href={href('processing', 's.' + s.id)}>编辑规则</LinkButton>}>
            <div class="panel"><Row title={s.ops ? s.ops + ' 条规则' : '暂无规则'} desc="规则作用于机场原名，在全局规则之前执行。信息条目的筛选在全局规则中设置。" /></div>
          </Section>
          <Section title="节点" note="机场返回的原始节点，处理规则执行之前">
            {s.nodeList.length ? <NodeTable nodes={s.nodeList} /> : <div class="panel"><p class="empty-text" style={{ padding: '24px' }}>尚未成功下载，暂无节点。</p></div>}
          </Section>
          {editing && <SubForm sub={Object.assign({}, s, { sample })} autoDefault={s.autoUpdateDefault} onClose={() => setEditing(false)} />}
        </>
      );
    }}</Loading>
  );
}
